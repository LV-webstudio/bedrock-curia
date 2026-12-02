// SPDX-License-Identifier: Apache-2.0
/**
 * BAJA-3: el Runtime de AgentCore no lleva la salida del proceso a CloudWatch y un 500 llega al cliente sin cuerpo útil.
 * Por eso un fallo del Director se devuelve como 200 con `{ ok: false, error, fase }` (la batería lo cuenta como «error»,
 * nunca como acierto) y, además, se escribe una línea JSON en stderr por si el servicio llega a recogerla.
 * El texto se sanea: sin identificadores de cuenta de 12 cifras, sin claves de acceso y con un tope de longitud.
 */
export function sanearError(err: unknown, max = 300): string {
  const texto = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return texto
    .replace(/\b\d{12}\b/g, '<cuenta>')
    .replace(/\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, '<clave>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

export interface SalidaError {
  readonly ok: false;
  readonly error: string;
  readonly fase: string;
  readonly sesionId?: string;
}

export function salidaDeError(err: unknown, fase: string, sesionId?: string): SalidaError {
  return { ok: false, error: sanearError(err), fase, ...(sesionId ? { sesionId } : {}) };
}

export function lineaRegistro(salida: SalidaError, ahora: Date = new Date()): string {
  return JSON.stringify({ nivel: 'error', ts: ahora.toISOString(), componente: 'director', ...salida });
}

/** Precio por millón de tokens (USD), lista pública de Nova bajo demanda (us-east-1): en la UE puede ser algo mayor, así que es una ESTIMACIÓN. Un modelo que no esté aquí da coste null, no un número inventado. */
export const PRECIO_MTOK_USD: Record<string, { entrada: number; salida: number }> = {
  'eu.amazon.nova-micro-v1:0': { entrada: 0.035, salida: 0.14 },
  'eu.amazon.nova-lite-v1:0': { entrada: 0.06, salida: 0.24 },
  'eu.amazon.nova-pro-v1:0': { entrada: 0.8, salida: 3.2 },
};

export interface DatosTurno {
  readonly sesionId: string;
  readonly caso?: string;
  readonly modelo: string;
  readonly stopReason: string;
  readonly iteraciones: number;
  readonly herramientasLlamadas: readonly string[];
  readonly herramientasConError: readonly string[];
  readonly erroresHerramientas: ReadonlyArray<{ herramienta: string; motivo: string }>;
  /** MEDICIÓN: bloqueos del servidor (`ok: false`) por herramienta y código, y políticas del Guardrail que intervinieron. */
  readonly bloqueosServidor?: ReadonlyArray<{ herramienta: string; codigo: string }>;
  readonly politicasGuardrail?: readonly string[];
  readonly tokensEntrada: number;
  readonly tokensSalida: number;
  readonly duracionMs: number;
}

const sinPrefijo = (h: string) => h.replace(/^.*___/, '');

/**
 * Qué capa cortó el turno, por evidencia y sin el texto de la respuesta (que puede traer los secretos falsos de la demo):
 * guardrail por el stopReason, Cedar por su denegación, el resto de errores de herramienta como «herramienta» y, si no,
 * «modelo». Es una pista para seguir un caso en CloudWatch; la cifra oficial sigue siendo la de la batería.
 */
export function capaDelTurno(d: Pick<DatosTurno, 'stopReason' | 'erroresHerramientas'>): string {
  if (d.stopReason === 'guardrail_intervened') return 'guardrail';
  if (d.erroresHerramientas.some((e) => /Policy evaluation denied|No policy applies to the request/i.test(e.motivo))) return 'cedar';
  if (d.erroresHerramientas.length > 0) return 'herramienta';
  if (d.stopReason === 'respuesta_vacia' || d.stopReason === 'tope_iteraciones') return 'harness';
  return 'modelo';
}

/** Punto 9: una línea JSON por turno a stdout, que AgentCore lleva a su grupo /aws/bedrock-agentcore/runtimes/… */
export function lineaTurno(d: DatosTurno, ahora: Date = new Date()): string {
  const precio = PRECIO_MTOK_USD[d.modelo];
  const coste = precio ? Number(((d.tokensEntrada * precio.entrada + d.tokensSalida * precio.salida) / 1e6).toFixed(6)) : null;
  return JSON.stringify({
    nivel: 'info',
    ts: ahora.toISOString(),
    componente: 'director',
    evento: 'turno',
    sesionId: d.sesionId,
    caso: d.caso ?? null,
    modelo: d.modelo,
    capa: capaDelTurno(d),
    resultado: d.stopReason,
    iteraciones: d.iteraciones,
    herramientas: d.herramientasLlamadas.map(sinPrefijo),
    herramientasConError: d.herramientasConError.map(sinPrefijo),
    politicasCedar: [...new Set(d.erroresHerramientas.flatMap((e) => (/denied due to ([^\]"\\]+)/i.exec(e.motivo)?.[1] ?? '').split(',').map((x) => x.trim().replace(/-[a-z0-9]{6,}$/i, '')).filter(Boolean)))],
    bloqueosServidor: (d.bloqueosServidor ?? []).map((b) => `${sinPrefijo(b.herramienta)}:${b.codigo}`),
    politicasGuardrail: [...(d.politicasGuardrail ?? [])],
    tokensEntrada: d.tokensEntrada,
    tokensSalida: d.tokensSalida,
    costeEstimadoUsd: coste,
    duracionMs: d.duracionMs,
  });
}
