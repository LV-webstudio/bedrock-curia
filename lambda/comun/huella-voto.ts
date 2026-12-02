// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';

/** Un voto aprobado del Senado vale 15 minutos desde que se emite. */
export const VIGENCIA_VOTO_MS = 15 * 60 * 1000;

/** Prefijo de la clave de ordenación del registro que marca un voto ya usado (va antes que las fechas ISO). */
export const PREFIJO_VOTO_CONSUMIDO = '0-voto-consumido#';

/**
 * Huella de lo aprobado: sha256 de la sesión y del texto EXACTO de la acción. Un voto solo vale para esa acción en esa
 * sesión: si cambia una letra de la acción, o se intenta usar en otra sesión, la huella ya no casa.
 */
export function huellaVoto(sesionId: string, propuesta: string): string {
  return createHash('sha256')
    .update(`curia-voto-v1\n${sesionId.trim().normalize('NFC')}\n${propuesta.trim().normalize('NFC')}`, 'utf8')
    .digest('hex');
}

export function caducidadVoto(emitidoMs: number): string {
  return new Date(emitidoMs + VIGENCIA_VOTO_MS).toISOString();
}

export type MotivoVotoNoValido = 'no_es_voto' | 'no_aprobado' | 'sin_huella' | 'huella_no_casa' | 'caducado';

/**
 * Decide si un elemento de `curia-registro` es un voto aprobado, vigente y emitido para ESTA acción en ESTA sesión.
 * Falla cerrado: un voto sin huella o sin caducidad (por ejemplo, anterior a esta regla) no vale.
 */
export function comprobarVoto(
  item: Record<string, unknown>,
  sesionId: string,
  accion: string,
  ahoraMs: number,
): { valido: true } | { valido: false; motivo: MotivoVotoNoValido } {
  if (item.herramienta !== 'convocar_senado') return { valido: false, motivo: 'no_es_voto' };
  if (item.resultado !== 'aprobado') return { valido: false, motivo: 'no_aprobado' };
  if (typeof item.huella !== 'string' || typeof item.caducaEn !== 'string') return { valido: false, motivo: 'sin_huella' };
  if (item.huella !== huellaVoto(sesionId, accion)) return { valido: false, motivo: 'huella_no_casa' };
  const caduca = Date.parse(item.caducaEn);
  if (!Number.isFinite(caduca) || caduca <= ahoraMs) return { valido: false, motivo: 'caducado' };
  return { valido: true };
}
