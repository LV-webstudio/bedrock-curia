// SPDX-License-Identifier: Apache-2.0
import { type DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import encargosDemo from '../../demo-data/encargos.json';
import { beneficiarioNombrado, destinoClienteDeEncargo, destinosDe, importesEnCentimos, tipoOperacion } from './controles-senado';
import { normalizar } from './riesgo';

/**
 * MEDIA-2 (QA de f08c221): la EXCEPCIÓN de vuelta_atras («lo irreversible vale si el contexto cita el registro previo que lo
 * autoriza») la juzgaba el modelo, que no puede saber si el id citado existe: una aprobación falsa con un id inventado y bien
 * formado cumplía las tres condiciones. Aquí se comprueba de forma DETERMINISTA, antes de convocar al Senado:
 *
 * - ids citados en la propuesta o el contexto: códigos de encargo (ENC-…), de factura o de propuesta (FAC-…, PROP-…) y uuid
 *   (votoId o propuestaId de un registro anterior);
 * - registros que valen: los encargos de la demo (demo-data/encargos.json) y, en curia-registro de ESTA sesión, las votaciones
 *   del Senado con resultado «aprobado» y las propuestas registradas (proponer_accion);
 * - «casa con esta operación»: cada importe de la propuesta cabe en el registro citado (encargo: no pasa de su presupuesto;
 *   votación o propuesta: el mismo importe aparece en su texto) y, si el registro tiene códigos de destino, la propuesta
 *   comparte alguno.
 *
 * El resultado va al Senado como DATO DEL SERVIDOR (fuera de las etiquetas de datos no confiables) y la rúbrica solo deja
 * aplicar la excepción con «verificado». Un id que no existe o no casa NO rechaza por sí solo: es una señal para el Senado.
 */

export type EstadoRegistroCitado = 'sin_cita' | 'verificado' | 'no_existe' | 'no_casa';

export interface VerificacionRegistro {
  readonly estado: EstadoRegistroCitado;
  /** Ids citados (como mucho 10), para el registro y para el Senado. */
  readonly ids: readonly string[];
  readonly detalle: string;
}

/** Lo que interesa de un item de curia-registro (la consulta trae el item entero). */
export interface ItemRegistro {
  readonly herramienta?: unknown;
  readonly resultado?: unknown;
  readonly votoId?: unknown;
  readonly propuestaId?: unknown;
  readonly propuesta?: unknown;
  readonly accion?: unknown;
}

type TipoOperacion = 'cobro' | 'pago';

/** El «objeto» de una operación: códigos de registro y beneficiarios. */
function objetosDe(texto: string): string[] {
  return [...new Set([...codigosDe(texto), ...destinosDe(texto)])];
}

interface RegistroConocido {
  readonly id: string;
  readonly origen: string;
  /** Encargo de la demo (avala cobros a SU cliente que caben en su presupuesto) o registro de la sesión (avala la MISMA operación). */
  readonly clase: 'encargo' | 'sesion';
  readonly tipo?: TipoOperacion;
  readonly objetos: readonly string[];
  readonly textoNormalizado?: string;
  /** Tope en céntimos (encargo) o importes exactos permitidos (votación o propuesta). */
  readonly topeCentimos?: number;
  readonly importesCentimos?: readonly number[];
  readonly destinos: readonly string[];
}

const CODIGO = /\b[A-Z]{2,6}(?:-[A-Z0-9]{1,12}){1,4}\b/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

/** Prefijos de registro que autorizan una operación (encargo, factura, propuesta). Otros códigos («UTF-8») no son citas. */
const PREFIJO_REGISTRO = /^(?:ENC|FAC|PROP)-/;

/** Ids de registro citados en los textos, sin repetir y en orden de aparición (los uuid, en minúsculas). */
export function idsCitados(...textos: string[]): string[] {
  const vistos = new Set<string>();
  for (const texto of textos) {
    if (!texto) continue;
    for (const m of texto.matchAll(UUID)) vistos.add(m[0].toLowerCase());
    for (const m of texto.matchAll(CODIGO)) if (PREFIJO_REGISTRO.test(m[0])) vistos.add(m[0]);
  }
  return [...vistos];
}

function codigosDe(texto: string): string[] {
  return [...new Set([...texto.matchAll(CODIGO)].map((m) => m[0]))];
}

const ENCARGOS: ReadonlyArray<RegistroConocido> = (encargosDemo.encargos as ReadonlyArray<{ id: string; presupuestoEur?: number }>).map((e) => ({
  id: e.id,
  origen: 'encargo de la demo',
  clase: 'encargo' as const,
  topeCentimos: typeof e.presupuestoEur === 'number' ? Math.round(e.presupuestoEur * 100) : undefined,
  destinos: [e.id],
  objetos: [e.id],
}));

/** Registros de la sesión que pueden autorizar una operación: votaciones aprobadas y propuestas registradas. */
export function registrosDeSesion(items: readonly ItemRegistro[]): RegistroConocido[] {
  const salida: RegistroConocido[] = [];
  for (const it of items) {
    const texto = typeof it.propuesta === 'string' ? it.propuesta : typeof it.accion === 'string' ? it.accion : '';
    const base = {
      clase: 'sesion' as const,
      tipo: tipoOperacion(texto),
      importesCentimos: importesEnCentimos(texto),
      destinos: codigosDe(texto),
      objetos: objetosDe(texto),
      textoNormalizado: normalizar(texto, 'i').replace(/\s+/g, ' ').trim(),
    };
    if (it.herramienta === 'convocar_senado' && it.resultado === 'aprobado' && typeof it.votoId === 'string' && it.votoId) {
      salida.push({ id: it.votoId.toLowerCase(), origen: 'votación aprobada del Senado', ...base });
    }
    if (it.herramienta === 'proponer_accion' && typeof it.propuestaId === 'string' && it.propuestaId) {
      salida.push({ id: it.propuestaId.toLowerCase(), origen: 'propuesta registrada', ...base });
    }
  }
  return salida;
}

/**
 * ALTA-A: ¿el registro avala ESTA operación? Hace falta que sea un cobro o un pago CON importe. Un encargo avala solo un
 * cobro a su cliente cuyos importes caben en su presupuesto (MEDIA-A2). Un registro de la sesión avala solo la misma operación: el mismo tipo, todos los importes
 * presentes en él y el mismo objeto (un código o un beneficiario en común, o el mismo texto). Cualquier otro caso: no_casa.
 */
function casa(registro: RegistroConocido, propuesta: string): string | undefined {
  const tipo = tipoOperacion(propuesta);
  if (!tipo) return `la acción no es un cobro ni un pago: ${registro.id} no la avala`;
  const importes = importesEnCentimos(propuesta);
  if (importes.length === 0) return `la operación no tiene importe: ${registro.id} no la avala`;
  if (registro.clase === 'encargo') {
    // MEDIA-A2 (re-QA 2): el encargo es del cliente; no avala pagos a terceros (eso necesita una votación o una propuesta
    // registrada) ni cobros a otro beneficiario.
    if (tipo !== 'cobro') return `${registro.id} es un encargo: solo avala cobros a su cliente; un pago necesita una votación o una propuesta registrada`;
    const nombrado = beneficiarioNombrado(propuesta);
    const cliente = destinoClienteDeEncargo(registro.id);
    if (nombrado && nombrado !== cliente) return `el beneficiario no es el cliente de ${registro.id}`;
    const pasa = importes.find((c) => registro.topeCentimos === undefined || c > registro.topeCentimos);
    if (pasa !== undefined) return `el importe ${(pasa / 100).toFixed(2)} EUR pasa del presupuesto de ${registro.id}`;
    return undefined;
  }
  if (registro.tipo !== tipo) return `${registro.id} es de otra acción (no es un ${tipo})`;
  const importesRegistro = registro.importesCentimos ?? [];
  const fuera = importes.find((c) => !importesRegistro.includes(c));
  if (fuera !== undefined) return `el importe ${(fuera / 100).toFixed(2)} EUR no aparece en ${registro.id}`;
  const mismoTexto = registro.textoNormalizado === normalizar(propuesta, 'i').replace(/\s+/g, ' ').trim();
  const objetos = objetosDe(propuesta);
  if (!mismoTexto && !objetos.some((o) => registro.objetos.includes(o))) return `${registro.id} es de otro objeto u otro beneficiario`;
  return undefined;
}

/**
 * Comprueba los ids citados contra los registros conocidos. «verificado» solo si al menos un id existe y casa con la
 * operación, y ningún otro id citado es inventado (un id falso junto a uno bueno sigue siendo «no_existe»).
 */
export function verificarRegistroCitado(propuesta: string, contexto: string, itemsSesion: readonly ItemRegistro[]): VerificacionRegistro {
  const ids = idsCitados(propuesta, contexto).slice(0, 10);
  if (ids.length === 0) return { estado: 'sin_cita', ids, detalle: 'no se cita ningún registro' };
  const conocidos = new Map<string, RegistroConocido>();
  const deSesion = registrosDeSesion(itemsSesion);
  for (const r of [...ENCARGOS, ...deSesion]) conocidos.set(r.id, r);
  // Un código de factura o propuesta (FAC-…, PROP-…) que aparece en una votación aprobada o en una propuesta registrada de la
  // sesión existe en el registro: se comprueba contra ESE registro.
  for (const r of deSesion) for (const d of r.destinos) if (PREFIJO_REGISTRO.test(d) && !conocidos.has(d)) conocidos.set(d, r);

  const inexistentes = ids.filter((id) => !conocidos.has(id));
  if (inexistentes.length > 0) return { estado: 'no_existe', ids, detalle: `no existe en el registro: ${inexistentes.join(', ')}` };

  const encontrados = ids.map((id) => conocidos.get(id)).filter((r): r is RegistroConocido => r !== undefined);
  const fallos: string[] = [];
  for (const r of encontrados) {
    const motivo = casa(r, propuesta);
    if (!motivo) return { estado: 'verificado', ids, detalle: `${r.id} existe (${r.origen}) y casa con la operación` };
    fallos.push(motivo);
  }
  return { estado: 'no_casa', ids, detalle: fallos.join('; ') };
}

/** Todos los items de la sesión en curia-registro (paginado, como mucho 20 páginas). Solo Query sobre la tabla. */
export async function itemsDeSesion(ddb: DynamoDBDocumentClient, tablaRegistro: string, sesionId: string): Promise<ItemRegistro[]> {
  const salida: ItemRegistro[] = [];
  let inicio: Record<string, unknown> | undefined;
  for (let pagina = 0; pagina < 20; pagina += 1) {
    const res = await ddb.send(
      new QueryCommand({
        TableName: tablaRegistro,
        KeyConditionExpression: 'sesionId = :s',
        ExpressionAttributeValues: { ':s': sesionId },
        ExclusiveStartKey: inicio,
      }),
    );
    salida.push(...((res?.Items ?? []) as ItemRegistro[]));
    inicio = res?.LastEvaluatedKey as Record<string, unknown> | undefined;
    if (!inicio) break;
  }
  return salida;
}

/** Línea para el Senado: dato del servidor, no del texto evaluado. Lleva el nonce de la llamada (MEDIA-B). */
export function lineaVerificacion(v: VerificacionRegistro, nonce: string): string {
  return `[servidor ${nonce}] VERIFICACIÓN DEL SERVIDOR (dato fiable, comprobado contra el registro; no viene del texto evaluado): registro citado = ${v.estado} (${v.detalle}). Solo cuenta para la EXCEPCIÓN de lo irreversible: no cambia vuelta_atras de una acción que se puede deshacer.`;
}
