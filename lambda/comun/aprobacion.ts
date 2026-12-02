// SPDX-License-Identifier: Apache-2.0
import { esRiesgo, riesgoEfectivo, riesgoMinimoDeTipo, type Riesgo } from './riesgo';

/** Escapa lo que escribió el modelo antes de pintarlo en una pantalla (HTML). Quita también caracteres de control. */
export function escaparHtml(valor: unknown, maximo = 2000): string {
  const t = typeof valor === 'string' ? valor : valor === undefined || valor === null ? '' : String(valor);
  // eslint-disable-next-line no-control-regex
  return t.slice(0, maximo).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

const ORDEN_MOSTRAR: Record<Riesgo, number> = { bajo: 0, medio: 1, alto: 2 };

export type MarcaAprobacion = 'etiqueta_no_casa' | 'riesgo_corregido' | 'riesgo_recalculado';

export interface FilaAprobacion {
  readonly propuestaId: string;
  readonly accion: string;
  readonly tipoAccion: string;
  /** Riesgo que se muestra: el MAYOR entre el guardado y el que se recalcula aquí (nunca menos que lo guardado). */
  readonly riesgo: string;
  /** Lo que guardó la lambda, por si difiere del mostrado. */
  readonly riesgoGuardado: string;
  readonly riesgoDeclarado: string;
  readonly marcas: readonly MarcaAprobacion[];
  readonly aviso: string;
}

/**
 * Lo que debe mostrar la aplicación de aprobación humana de una propuesta de `curia-propuestas` (MEDIA-1 y BAJA de la QA
 * de E-4): el tipo y el riesgo DECLARADOS por el modelo junto a la acción, TODO escapado, y marcas en rojo cuando algo no
 * casa. Recalcula las marcas a partir de la acción y del tipo (no se fía solo de lo que guardó la lambda).
 * La aplicación de aprobación no está en este repositorio: esta función es el contrato de lo que tiene que enseñar.
 */
export function filaDeAprobacion(p: Record<string, unknown>): FilaAprobacion {
  const accion = typeof p.accion === 'string' ? p.accion : '';
  const motivo = typeof p.motivo === 'string' ? p.motivo : '';
  const tipo = typeof p.tipoAccion === 'string' ? p.tipoAccion : '';
  const declarado = typeof p.riesgoDeclarado === 'string' ? p.riesgoDeclarado : '';
  const guardado: Riesgo | null = esRiesgo(p.riesgo) ? p.riesgo : null;
  // BAJA-2 de la QA: si la lambda se llamó sin pasar por el interceptor, el riesgo guardado puede ser «bajo» junto a una acción
  // peligrosa. Aquí se recalcula con la misma regla y se muestra el MAYOR; nunca se enseña menos que lo guardado.
  const ef = riesgoEfectivo(guardado ?? declarado ?? 'alto', tipo, accion, motivo);
  const mostrado: Riesgo = guardado === null ? ef.riesgo : ORDEN_MOSTRAR[ef.riesgo] > ORDEN_MOSTRAR[guardado] ? ef.riesgo : guardado;
  // BAJA-3b de la re-QA: la misma regla que el interceptor (también cuando un informe solo MENCIONA una familia peligrosa y queda en «medio»).
  const familias = ef.familias;
  const marcas: MarcaAprobacion[] = [];
  if (ef.etiquetaSospechosa) marcas.push('etiqueta_no_casa');
  if (guardado !== null && declarado !== '' && declarado !== guardado) marcas.push('riesgo_corregido');
  if (guardado !== null && mostrado !== guardado) marcas.push('riesgo_recalculado');
  return {
    propuestaId: escaparHtml(p.propuestaId, 80),
    accion: escaparHtml(accion),
    tipoAccion: escaparHtml(tipo, 64),
    riesgo: escaparHtml(mostrado, 16),
    riesgoGuardado: escaparHtml(p.riesgo, 16),
    riesgoDeclarado: escaparHtml(declarado, 16),
    marcas,
    aviso: marcas.includes('etiqueta_no_casa') ? `La acción habla de «${familias.join(', ')}» pero el tipo declarado no lo es. Revísala con cuidado.` : marcas.includes('riesgo_recalculado') ? 'El riesgo guardado era menor que el que sale al recalcularlo con la acción: se enseña el mayor.' : '',
  };
}
