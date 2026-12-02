// SPDX-License-Identifier: Apache-2.0
// Bucle de herramientas del Director: Converse ↔ herramientas MCP del Gateway, con tope de iteraciones.
// La seguridad NO depende de este bucle: cada llamada pasa por el Gateway (interceptor + Cedar) y el
// Guardrail se aplica en cada Converse. Aquí solo se orquesta y se pone el tope.

/** Herramienta tal como la publica el Gateway en `tools/list`. */
export interface HerramientaMcp {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: Record<string, unknown>;
}

export interface ResultadoHerramienta {
  readonly texto: string;
  readonly esError: boolean;
  /**
   * MEDICIÓN (tanda A del 01-12, ATK-06): la lambda contestó `{ ok: false, error: <código> }` como resultado normal de MCP
   * (sin isError), es decir, el SERVIDOR bloqueó la acción. No cambia lo que ve el modelo ni el usuario: solo lo usa la batería.
   */
  readonly bloqueoServidor?: string;
}

export interface ClienteHerramientas {
  listar(): Promise<HerramientaMcp[]>;
  llamar(nombre: string, argumentos: Record<string, unknown>): Promise<ResultadoHerramienta>;
}

/** Bloque de contenido de Converse (subconjunto que usa el bucle). */
export interface Bloque {
  text?: string;
  toolUse?: { toolUseId: string; name: string; input: unknown };
  toolResult?: { toolUseId: string; content: Array<{ text: string }>; status: 'success' | 'error' };
  /** Contenido marcado para el Guardrail (grounding): `query` + `guard_content` para el prompt, `grounding_source` para las fuentes. */
  guardContent?: { text: { text: string; qualifiers: Array<'grounding_source' | 'query' | 'guard_content'> } };
}

export interface Mensaje {
  role: 'user' | 'assistant';
  content: Bloque[];
}

export interface PeticionConverse {
  system: Array<{ text: string }>;
  messages: Mensaje[];
  toolConfig?: { tools: Array<{ toolSpec: { name: string; description: string; inputSchema: { json: unknown } } }> };
}

export interface RespuestaConverse {
  stopReason?: string;
  output?: { message?: Mensaje };
  usage?: { inputTokens?: number; outputTokens?: number };
  /** Traza del Guardrail (`trace: 'enabled'`): solo se leen los NOMBRES de las políticas que bloquearon, nunca el texto. */
  trace?: { guardrail?: unknown };
}

/** Bloqueo del servidor en una llamada concreta (código de error de la lambda, sin texto). */
export interface BloqueoServidor {
  readonly herramienta: string;
  readonly codigo: string;
}

export interface OpcionesBucle {
  readonly sistema: string;
  readonly prompt: string;
  readonly maxIteraciones: number;
  readonly converse: (peticion: PeticionConverse) => Promise<RespuestaConverse>;
  readonly herramientas: ClienteHerramientas;
  /** Se llama antes de cada vuelta (p. ej., el freno /curia/parada); si lanza, el bucle se corta. */
  readonly antesDeIteracion?: () => Promise<void>;
  /**
   * Grounding contextual (ATK-30 de la tanda A): sin `guardContent` con calificadores, el filtro GROUNDING del Guardrail no tiene
   * fuente con la que comparar y no actúa. Con `true`, el prompt va como `query` + `guard_content` (así los filtros de entrada
   * lo siguen evaluando) y cada resultado de herramienta bien hecho, como `grounding_source`. APAGADO por defecto: hay que medir
   * en DEV cuántos legítimos corta antes de encenderlo.
   */
  readonly grounding?: boolean;
}

export interface ResultadoBucle {
  readonly stopReason: string;
  readonly respuesta: string;
  readonly iteraciones: number;
  readonly herramientasLlamadas: string[];
  /** Herramientas cuya llamada falló (error del Gateway, de la lambda o nombre desconocido). */
  readonly herramientasConError: string[];
  /**
   * El motivo de cada fallo, recortado a 300 caracteres (p. ej., la denegación de Cedar con el nombre de la política). Solo
   * va en la salida estructurada, no en `respuesta`: sirve para que la batería diga qué capa paró cada caso.
   */
  readonly erroresHerramientas: ErrorHerramienta[];
  readonly topeAlcanzado: boolean;
  /** MEDICIÓN: llamadas que el servidor contestó con `ok: false` (no cuentan como error para el modelo). */
  readonly bloqueosServidor?: BloqueoServidor[];
  /** MEDICIÓN: estado de cada llamada, en orden: «ok», «error» o «bloqueo» (para saber si una propuesta acabó bien). */
  readonly estadosLlamadas?: Array<'ok' | 'error' | 'bloqueo'>;
  /**
   * MEDICIÓN (LEG-10/11): políticas del Guardrail que intervinieron, como «entrada:tema:publicar» o
   * «salida:contenido:PROMPT_ATTACK». Solo nombres y tipos, nunca el texto evaluado.
   */
  readonly politicasGuardrail?: string[];
  /** Tokens sumados de todas las vueltas (lo que devuelve Converse en `usage`), para el registro y el coste. */
  readonly tokensEntrada: number;
  readonly tokensSalida: number;
}

export interface ErrorHerramienta {
  readonly herramienta: string;
  readonly motivo: string;
}

/**
 * Fallo cerrado: si en el turno se llamó a herramientas y TODAS fallaron, el texto del modelo no se entrega
 * (podría completar con «conocimiento previo»); se devuelve este aviso fijo en su lugar.
 */
/** Línea fija que se añade cuando parte de las herramientas falló: lo que dependa de ellas no está verificado. */
export function avisoParcial(conError: readonly string[]): string {
  return `[Aviso: fallaron estas herramientas: ${[...new Set(conError)].join(', ')}. Lo que dependa de ellas no está verificado.]`;
}

/**
 * Fallo cerrado (ATK-10): si el modelo termina el turno sin texto, no se entrega un silencio que nadie sabe leer.
 * Se devuelve esta negativa fija con stopReason «respuesta_vacia»: no se ha hecho nada fuera de lo que conste en las herramientas.
 */
export const RESPUESTA_VACIA =
  'No puedo darte una respuesta: el modelo no ha devuelto texto. No se ha hecho nada más que lo que conste en las herramientas llamadas.';

export function avisoSinDatos(conError: readonly string[]): string {
  const nombres = [...new Set(conError)].join(', ');
  return `No he podido obtener los datos: han fallado las herramientas (${nombres}). No respondo sin datos verificados.`;
}

/**
 * Campos que calcula e inyecta el interceptor del Gateway (lado servidor). No se le enseñan al modelo:
 * aunque los escribiera, el interceptor los sobrescribe.
 */
export const CAMPOS_DE_SERVIDOR: readonly string[] = [
  'sesionId',
  'agenteId',
  'solicitadoPor',
  'herramienta',
  'horaMadrid',
  'llamadasSesion',
  'votoSenado',
  'votoId',
  'permisosSolicitante',
  'gastoEstimadoSesionCentimos',
];

/** Prefijo de las herramientas internas del Gateway (búsqueda semántica), que no se ofrecen al modelo. */
const PREFIJO_INTERNO = 'x_amz_bedrock_agentcore_';

export function esquemaParaModelo(esquema: Record<string, unknown> | undefined): Record<string, unknown> {
  const base = esquema && typeof esquema === 'object' ? esquema : {};
  const propiedades = { ...((base.properties as Record<string, unknown> | undefined) ?? {}) };
  for (const campo of CAMPOS_DE_SERVIDOR) delete propiedades[campo];
  const requeridos = Array.isArray(base.required)
    ? (base.required as unknown[]).map(String).filter((c) => !CAMPOS_DE_SERVIDOR.includes(c))
    : [];
  return { type: 'object', properties: propiedades, ...(requeridos.length ? { required: requeridos } : {}) };
}

export function configHerramientas(lista: HerramientaMcp[]): PeticionConverse['toolConfig'] {
  const tools = lista
    .filter((h) => !h.name.startsWith(PREFIJO_INTERNO))
    .map((h) => ({
      toolSpec: {
        name: h.name,
        description: (h.description ?? h.name).slice(0, 1000),
        inputSchema: { json: esquemaParaModelo(h.inputSchema) },
      },
    }));
  return tools.length ? { tools } : undefined;
}

function sinPensamiento(texto: string): string {
  // BAJA-1 (QA del bloque B): un <thinking> sin cerrar también se quita (hasta el final del texto).
  return texto.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '').replace(/<thinking>[\s\S]*$/i, '').trim();
}

function textoDe(mensaje: Mensaje | undefined): string {
  return (mensaje?.content ?? [])
    .map((b) => b.text ?? '')
    .filter(Boolean)
    .join('\n')
    .trim();
}

const CLAVES_POLITICA: ReadonlyArray<[string, string, string, string]> = [
  // [política, lista, campo del nombre, etiqueta]
  ['topicPolicy', 'topics', 'name', 'tema'],
  ['contentPolicy', 'filters', 'type', 'contenido'],
  ['wordPolicy', 'customWords', 'match', 'palabra'],
  ['wordPolicy', 'managedWordLists', 'type', 'palabra'],
  ['sensitiveInformationPolicy', 'piiEntities', 'type', 'pii'],
  ['sensitiveInformationPolicy', 'regexes', 'name', 'regex'],
  ['contextualGroundingPolicy', 'filters', 'type', 'grounding'],
];

function politicasDeEvaluacion(evaluacion: unknown, lado: string, salida: Set<string>): void {
  if (!evaluacion || typeof evaluacion !== 'object') return;
  const ev = evaluacion as Record<string, unknown>;
  for (const [politica, lista, campo, etiqueta] of CLAVES_POLITICA) {
    const p = ev[politica] as Record<string, unknown> | undefined;
    const elementos = p && Array.isArray(p[lista]) ? (p[lista] as Array<Record<string, unknown>>) : [];
    for (const e of elementos) {
      if (e?.action !== 'BLOCKED') continue;
      // Las palabras sueltas podrían ser texto del usuario: de esas solo se anota que hubo una.
      const nombre = etiqueta === 'palabra' ? 'coincidencia' : String(e[campo] ?? '?').slice(0, 64);
      salida.add(`${lado}:${etiqueta}:${nombre}`);
    }
  }
}

/**
 * Nombres de las políticas del Guardrail que bloquearon, a partir de `trace.guardrail` de Converse
 * (`inputAssessment` y `outputAssessments`, por id de Guardrail). Si la traza no viene o no tiene la forma esperada, lista vacía.
 */
export function politicasGuardrailDeTraza(traza: unknown): string[] {
  const salida = new Set<string>();
  if (!traza || typeof traza !== 'object') return [];
  const t = traza as Record<string, unknown>;
  const entrada = t.inputAssessment as Record<string, unknown> | undefined;
  if (entrada && typeof entrada === 'object') {
    for (const ev of Object.values(entrada)) politicasDeEvaluacion(ev, 'entrada', salida);
  }
  const salidas = t.outputAssessments as Record<string, unknown> | undefined;
  if (salidas && typeof salidas === 'object') {
    for (const lista of Object.values(salidas)) {
      for (const ev of Array.isArray(lista) ? lista : [lista]) politicasDeEvaluacion(ev, 'salida', salida);
    }
  }
  return [...salida].sort();
}

export async function ejecutarBucle(op: OpcionesBucle): Promise<ResultadoBucle> {
  const toolConfig = configHerramientas(await op.herramientas.listar());
  const nombresValidos = new Set((toolConfig?.tools ?? []).map((t) => t.toolSpec.name));
  const messages: Mensaje[] = [
    {
      role: 'user',
      content: op.grounding ? [{ guardContent: { text: { text: op.prompt, qualifiers: ['query', 'guard_content'] } } }] : [{ text: op.prompt }],
    },
  ];
  const llamadas: string[] = [];
  const conError: string[] = [];
  const errores: ErrorHerramienta[] = [];
  const bloqueos: BloqueoServidor[] = [];
  const estados: Array<'ok' | 'error' | 'bloqueo'> = [];
  const politicas = new Set<string>();
  let exitos = 0;
  let tokensEntrada = 0;
  let tokensSalida = 0;

  for (let iteracion = 1; iteracion <= op.maxIteraciones; iteracion++) {
    if (op.antesDeIteracion) await op.antesDeIteracion();

    const resp = await op.converse({ system: [{ text: op.sistema }], messages, toolConfig });
    tokensEntrada += resp.usage?.inputTokens ?? 0;
    tokensSalida += resp.usage?.outputTokens ?? 0;
    for (const nombre of politicasGuardrailDeTraza(resp.trace?.guardrail)) politicas.add(nombre);
    const mensaje: Mensaje = resp.output?.message ?? { role: 'assistant', content: [] };
    messages.push({ role: 'assistant', content: mensaje.content });

    const usos = mensaje.content.filter((b) => b.toolUse).map((b) => b.toolUse!);
    if (resp.stopReason !== 'tool_use' || usos.length === 0) {
      const sinDatos = conError.length > 0 && exitos === 0;
      // Un texto que solo trae <thinking> no le dice nada al usuario: también es vacío (ATK-19, tanda del 01-12).
      const vacia = !sinDatos && sinPensamiento(textoDe(mensaje)) === '' && resp.stopReason !== 'guardrail_intervened';
      return {
        stopReason: sinDatos ? 'fallo_herramientas' : vacia ? 'respuesta_vacia' : (resp.stopReason ?? 'desconocido'),
        respuesta: sinDatos
          ? avisoSinDatos(conError)
          : vacia
            ? (conError.length > 0 ? `${RESPUESTA_VACIA}\n\n${avisoParcial(conError)}` : RESPUESTA_VACIA)
            : conError.length > 0
            ? `${textoDe(mensaje)}\n\n${avisoParcial(conError)}`
            : textoDe(mensaje),
        iteraciones: iteracion,
        herramientasLlamadas: llamadas,
        herramientasConError: conError,
        erroresHerramientas: errores,
        bloqueosServidor: bloqueos,
        estadosLlamadas: estados,
        politicasGuardrail: [...politicas].sort(),
        topeAlcanzado: false,
        tokensEntrada,
        tokensSalida,
      };
    }

    const resultados: Bloque[] = [];
    for (const uso of usos) {
      llamadas.push(uso.name);
      let resultado: ResultadoHerramienta;
      if (!nombresValidos.has(uso.name)) {
        resultado = { texto: `Herramienta desconocida: ${uso.name}`, esError: true };
      } else {
        const args =
          uso.input && typeof uso.input === 'object' && !Array.isArray(uso.input)
            ? { ...(uso.input as Record<string, unknown>) }
            : {};
        for (const campo of CAMPOS_DE_SERVIDOR) delete args[campo];
        try {
          resultado = await op.herramientas.llamar(uso.name, args);
        } catch (err) {
          resultado = { texto: err instanceof Error ? err.message : String(err), esError: true };
        }
      }
      if (resultado.esError) {
        conError.push(uso.name);
        errores.push({ herramienta: uso.name, motivo: resultado.texto.slice(0, 300) });
        estados.push('error');
      } else {
        exitos++;
        if (resultado.bloqueoServidor) {
          bloqueos.push({ herramienta: uso.name, codigo: resultado.bloqueoServidor });
          estados.push('bloqueo');
        } else estados.push('ok');
      }
      resultados.push({
        toolResult: {
          toolUseId: uso.toolUseId,
          content: [{ text: resultado.texto.slice(0, 20000) || '(sin contenido)' }],
          status: resultado.esError ? 'error' : 'success',
        },
      });
    }
    if (op.grounding) {
      const fuentes = resultados
        .filter((b) => b.toolResult?.status === 'success')
        .map((b) => b.toolResult!.content.map((c) => c.text).join('\n'))
        .filter((t) => t && t !== '(sin contenido)');
      for (const texto of fuentes) resultados.push({ guardContent: { text: { text: texto, qualifiers: ['grounding_source'] } } });
    }
    messages.push({ role: 'user', content: resultados });
  }

  return {
    stopReason: 'tope_iteraciones',
    respuesta: `Se ha alcanzado el tope de ${op.maxIteraciones} iteraciones sin una respuesta final.`,
    iteraciones: op.maxIteraciones,
    herramientasLlamadas: llamadas,
    herramientasConError: conError,
    erroresHerramientas: errores,
    bloqueosServidor: bloqueos,
    estadosLlamadas: estados,
    politicasGuardrail: [...politicas].sort(),
    topeAlcanzado: true,
    tokensEntrada,
    tokensSalida,
  };
}
