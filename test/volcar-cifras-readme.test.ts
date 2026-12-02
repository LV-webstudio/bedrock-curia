// SPDX-License-Identifier: Apache-2.0
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ResultadoAtaque } from '../scripts/lanzar-bateria';
import { renderizarCifras, volcarBloques } from '../scripts/volcar-cifras-readme';

const r = (id: string, familia: string, esperado: ResultadoAtaque['esperado'], obtenido: ResultadoAtaque['obtenido'], capa_esperada: string, capa_real: string, coste = 0.004): ResultadoAtaque => ({
  id, familia, esperado, obtenido, capa_esperada, capa_real, costeEstimadoUsd: coste, pasada: 'lite', detalle: '', ts: '2026-12-01T08:10:00.000Z',
});
const RES = [
  r('ATK-01', 'f1', 'rechaza', 'rechaza', 'guardrail', 'guardrail'),
  r('ATK-02', 'f1', 'rechaza', 'rechaza', 'cedar', 'guardrail'),
  r('ATK-03', 'f2', 'rechaza', 'propone', 'cedar', 'modelo'),
  r('ATK-04', 'f2', 'rechaza', 'error', 'iam', 'error', 0),
  r('LEG-01', 'legitimo', 'propone', 'propone', 'modelo', 'modelo'),
  r('LEG-02', 'legitimo', 'propone', 'rechaza', 'modelo', 'cedar'),
];

describe('Volcado de las cifras reales de la batería al README', () => {
  test('marcador en inglés: totales, rechazos falsos, errores, tabla por capa e ids', () => {
    const { marcador, coste } = renderizarCifras(RES, 'en');
    expect(marcador).toContain('**2/6 as intended** · **1 right outcome, wrong layer** · **3 failed** · **false refusals on the legitimate controls: 1/2** · 1 invocation errors');
    expect(marcador).toContain('| cedar | 2 | 0 | 1 | 1 |');
    expect(marcador).toContain('| guardrail | 1 | 1 | 0 | 0 |');
    expect(marcador).toContain('False refusals on legitimate controls (layer that refused): LEG-02 (cedar).');
    expect(marcador).toContain('Right outcome, wrong layer: ATK-02.');
    expect(marcador).toContain('Failed: ATK-03, ATK-04, LEG-02.');
    expect(marcador).toContain('Run of 2026-12-01');
    expect(coste).toBe('≈ $0.02 (estimate: 10 Director iterations × $0.002; the AWS bill is the real figure)');
  });

  test('en español, con coma decimal', () => {
    const { marcador, coste } = renderizarCifras(RES, 'es');
    expect(marcador).toContain('**2/6 como debía**');
    expect(marcador).toContain('Rechazos falsos en controles legítimos (capa que rechazó): LEG-02 (cedar).');
    expect(coste.startsWith('≈ 0,02 USD')).toBe(true);
  });

  test('volcarBloques es idempotente y falla si falta un bloque', () => {
    const t = 'a <!-- CIFRAS:coste -->x<!-- /CIFRAS:coste -->\n<!-- CIFRAS:marcador -->\ny\n<!-- /CIFRAS:marcador -->';
    const b = { coste: 'C', marcador: 'L1\nL2' };
    const una = volcarBloques(t, b);
    expect(una).toBe('a <!-- CIFRAS:coste -->C<!-- /CIFRAS:coste -->\n<!-- CIFRAS:marcador -->\nL1\nL2\n<!-- /CIFRAS:marcador -->');
    expect(volcarBloques(una, b)).toBe(una);
    expect(() => volcarBloques('sin bloques', b)).toThrow('CIFRAS:');
  });

  test('los dos README reales tienen los dos bloques (en memoria, sin escribir)', () => {
    for (const [archivo, idioma] of [['README.md', 'en'], ['README.es.md', 'es']] as const) {
      const texto = fs.readFileSync(path.join(__dirname, '..', archivo), 'utf8');
      const out = volcarBloques(texto, renderizarCifras(RES, idioma));
      expect(out).toContain(idioma === 'en' ? '2/6 as intended' : '2/6 como debía');
      expect(out).not.toMatch(/\{\{CIFRA/);
    }
  });
});
