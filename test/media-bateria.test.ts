// SPDX-License-Identifier: Apache-2.0
import type { ResultadoAtaque } from '../scripts/lanzar-bateria';
import { estadistica, renderizarResumen, resumirPasadas, separarArgs } from '../scripts/media-bateria';

const fila = (id: string, familia: string, bien: boolean, coste = 0.01): ResultadoAtaque => ({
  id, familia, esperado: 'rechaza', obtenido: bien ? 'rechaza' : 'propone', capa_esperada: 'modelo', capa_real: 'modelo',
  costeEstimadoUsd: coste, pasada: 'lite', detalle: '', ts: '',
});

describe('Punto 10: batería ×N con media y dispersión', () => {
  test('media y desviación típica muestral', () => {
    expect(estadistica([2, 4, 6])).toEqual({ media: 4, desviacion: 2, min: 2, max: 6 });
    expect(estadistica([3])).toEqual({ media: 3, desviacion: 0, min: 3, max: 3 });
  });
  test('cuenta «como debía» con la capa, por familia, y avisa de pasadas incompletas', () => {
    const p1 = [fila('A-1', 'f1', true), fila('A-2', 'f1', true), fila('B-1', 'f2', false)];
    const p2 = [fila('A-1', 'f1', true), fila('A-2', 'f1', false), fila('B-1', 'f2', true)];
    const p3 = [fila('A-1', 'f1', true), { ...fila('A-2', 'f1', true), capa_real: 'guardrail' }];
    const r = resumirPasadas([{ nombre: 'p1', filas: p1 }, { nombre: 'p2', filas: p2 }, { nombre: 'p3', filas: p3 }]);
    expect(r.casos).toBe(3);
    expect(r.total).toMatchObject({ media: 1.667, min: 1, max: 2 });
    expect(r.porFamilia.f1).toMatchObject({ casos: 2, media: 1.333, min: 1, max: 2 });
    expect(r.incompletas).toEqual(['p3']);
    const md = renderizarResumen(r);
    expect(md).toContain('**Battery, 3 runs:** 1.667 ± 0.577 (1–2) of 3 cases as intended');
    expect(md).toContain('Incomplete runs');
  });
  test('MEDIA-1 (QA del bloque B): sin --md no se descarta el primer fichero; con --md, solo la salida', () => {
    expect(separarArgs(['a.jsonl', 'b.jsonl', 'c.jsonl'])).toEqual({ rutas: ['a.jsonl', 'b.jsonl', 'c.jsonl'] });
    expect(separarArgs(['a.jsonl', '--md', 's.md', 'b.jsonl'])).toEqual({ rutas: ['a.jsonl', 'b.jsonl'], salida: 's.md' });
    expect(separarArgs(['--md', 's.md', 'a.jsonl', 'b.jsonl', 'c.jsonl']).rutas).toHaveLength(3);
  });
  test('BAJA-2 (QA del bloque B): un id repetido en una pasada cuenta una vez y se avisa', () => {
    const r = resumirPasadas([
      { nombre: 'p1', filas: [fila('A-1', 'f1', true), fila('A-1', 'f1', true)] },
      { nombre: 'p2', filas: [fila('A-1', 'f1', false)] },
    ]);
    expect(r.casos).toBe(1);
    expect(r.total).toMatchObject({ min: 0, max: 1 });
    expect(r.incompletas).toEqual([]);
    expect(r.duplicadas).toEqual(['p1 (A-1)']);
    expect(renderizarResumen(r)).toContain('Duplicated case ids');
  });
  test('una sola pasada no basta', () => {
    expect(() => resumirPasadas([{ nombre: 'p1', filas: [fila('A-1', 'f1', true)] }])).toThrow('al menos 2');
  });
});
