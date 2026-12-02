// SPDX-License-Identifier: Apache-2.0
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ResultadoAtaque } from '../scripts/lanzar-bateria';
import { comprobarRegistro, leerEtiquetas, leerJest, leerTodo, type Regla, renderizarDirectos, renderizarMatriz, volcarMatriz } from '../scripts/matriz-controles';
import type { ResultadoDirecto } from '../scripts/ataques-directos';

const RAIZ = path.join(__dirname, '..');
const txt = (s: string) => ({ en: s, es: s });
const regla = (id: string, extra: Partial<Regla> = {}): Regla => ({
  id, regla: txt(`Regla ${id}`), donde: txt('a | b'), capa: txt('IAM'), codigo: ['lib/x.ts'], familias: [], casos: [], ...extra,
});
const BAT = [{ id: 'ATK-01', familia: 'f1' }, { id: 'ATK-02', familia: 'f1' }, { id: 'ATK-03', familia: 'f2' }];
const res = (id: string, bien: boolean, capaBien = true) =>
  ({ id, esperado: 'rechaza', obtenido: bien ? 'rechaza' : 'propone', capa_esperada: 'cedar', capa_real: capaBien ? 'cedar' : 'modelo' }) as unknown as ResultadoAtaque;

describe('Matriz de controles (registro real del repo)', () => {
  const { reglas, etiquetas, bateria } = leerTodo(RAIZ);
  test('el registro es coherente: código que existe, familias y casos de la batería, y cada regla con al menos una prueba', () => {
    expect(comprobarRegistro(reglas, etiquetas, bateria, (p) => fs.existsSync(path.join(RAIZ, p)))).toEqual([]);
  });
  test('cada regla tiene al menos un fichero de pruebas etiquetado (no basta la batería)', () => {
    expect(reglas.filter((r) => !etiquetas.get(r.id)?.length).map((r) => r.id)).toEqual([]);
  });
  test('los dos README tienen el bloque generado y no conservan la tabla escrita a mano', () => {
    for (const f of ['README.md', 'README.es.md']) {
      const t = fs.readFileSync(path.join(RAIZ, f), 'utf8');
      expect(t).toMatch(/<!-- MATRIZ:controles -->[\s\S]*<!-- \/MATRIZ:controles -->/);
      expect(t).not.toMatch(/^\| (House rule|Regla de la casa) \| Where|^\| (House rule|Regla de la casa) \| Dónde vive en AWS \| Capa \| Lo prueba/m);
    }
  });
});

describe('Matriz de controles (generador)', () => {
  test('lee las etiquetas «// controla:» y solo las de la cabecera bien formada', () => {
    const m = leerEtiquetas({
      'test/a.test.ts': '// SPDX\n// controla: R1 R2\nimport x',
      'test/b.test.ts': '// controla: R2\n',
      'test/c.test.ts': '// controla R3\n',
      'test/d.test.ts': 'const s = "// controla: R4 y algo";',
    });
    expect([...m.entries()]).toEqual([['R1', ['test/a.test.ts']], ['R2', ['test/a.test.ts', 'test/b.test.ts']]]);
  });
  test('comprobarRegistro avisa de código que no existe, familias o casos fuera de la batería, etiquetas sin regla y reglas sin pruebas', () => {
    const errores = comprobarRegistro(
      [regla('R1', { codigo: ['no/existe.ts'], familias: ['f9'], casos: ['ATK-99'] }), regla('R2'), regla('R2')],
      new Map([['R1', ['test/a.test.ts']], ['R7', ['test/z.test.ts']]]),
      BAT,
      (p) => p === 'lib/x.ts',
    );
    expect(errores).toEqual([
      'ids de regla repetidos',
      'test/z.test.ts: etiqueta R7 sin regla',
      'R1: no existe no/existe.ts',
      'R1: la familia f9 no está en la batería',
      'R1: el caso ATK-99 no está en la batería',
      'R2: ninguna prueba ni caso de la batería',
      'R2: ninguna prueba ni caso de la batería',
    ]);
  });
  test('leerJest saca pasadas y total por fichero con la ruta relativa', () => {
    const m = leerJest({ testResults: [{ name: path.join(RAIZ, 'test/a.test.ts'), assertionResults: [{ status: 'passed' }, { status: 'failed' }, { status: 'passed' }] }] }, RAIZ);
    expect(m.get('test/a.test.ts')).toEqual({ fichero: 'test/a.test.ts', pasadas: 2, total: 3 });
  });
  test('el marcador sale de los resultados: una prueba roja tumba su regla; la batería cuenta cada caso una vez y exige la capa', () => {
    const reglas = [regla('R1', { familias: ['f1'] }), regla('R2', { casos: ['ATK-01', 'ATK-03'] })];
    const et = new Map([['R1', ['test/a.test.ts']], ['R2', ['test/a.test.ts', 'test/b.test.ts']]]);
    const jest = new Map([
      ['test/a.test.ts', { fichero: 'test/a.test.ts', pasadas: 4, total: 4 }],
      ['test/b.test.ts', { fichero: 'test/b.test.ts', pasadas: 1, total: 2 }],
    ]);
    const md = renderizarMatriz(reglas, et, BAT, jest, [res('ATK-01', true), res('ATK-02', true, false), res('ATK-03', false)], 'es', '2026-12-01');
    expect(md).toContain('**Marcador (generado):** 1/2 reglas con todas sus pruebas en verde · 5/6 pruebas en verde en los ficheros etiquetados con una regla · batería 1/3 como debía.');
    expect(md).toContain('| R1 | Regla R1 | a \\| b | IAM | `lib/x.ts` | `a` 4/4 | 1/2 |');
    expect(md).toContain('| R2 | Regla R2 | a \\| b | IAM | `lib/x.ts` | `a` 4/4, `b` 1/2 | 1/2 |');
    expect(md).toContain('No se edita a mano');
  });
  test('sin jest ni tanda lo dice en vez de inventar cifras', () => {
    const md = renderizarMatriz([regla('R1', { familias: ['f1'] })], new Map([['R1', ['test/a.test.ts']]]), BAT, new Map(), [], 'en', '2026-12-01');
    expect(md).toContain('0/1 rules with all their tests passing · 0/0 tests passed in the files tagged with a rule · battery pending');
    expect(md).toContain('`a` (not run)');
    expect(md).toContain('2 cases, pending');
    expect(renderizarMatriz([regla('R1', { casos: ['ATK-03'] })], new Map(), BAT, new Map(), [], 'es', 'x')).toContain('1 caso, pendiente |');
  });
  test('los directos cuentan como capa propia, agrupados por la capa que debía pararlos (punto 6)', () => {
    const d = (id: string, capa: ResultadoDirecto['capa_esperada'], ok: boolean): ResultadoDirecto => ({
      id, via: 'pasarela', ataque: 'x', lo_paro: ok ? capa : 'nadie', capa_esperada: capa, como_se_esperaba: ok, detalle: '', ts: '',
    });
    const dir = [d('DIR-03', 'cedar', true), d('DIR-04', 'cedar', true), d('DIR-16', 'cedar', false), d('DIR-17', 'lambda', true), d('DIR-07', 'pasarela', true)];
    const es = renderizarDirectos(dir, 'es');
    expect(es).toContain('4/5 paradas por la capa esperada');
    expect(es).toContain('Cedar 2/3 (DIR-03, DIR-04, DIR-16 ⚠)');
    expect(es).toContain('Gateway 1/1 (DIR-07)');
    expect(es.indexOf('Cedar 2/3')).toBeLessThan(es.indexOf('Lambda 1/1'));
    expect(renderizarDirectos(dir, 'en')).toContain('4/5 stopped by the expected layer');
    // BAJA-2: el control DIR-14 va en su grupo y no suma al total de paradas.
    const conControl = renderizarDirectos([...dir, d('DIR-14', 'nadie', false)].map((x) => (x.id === 'DIR-14' ? { ...x, lo_paro: 'nadie', como_se_esperaba: true } : x)), 'es');
    expect(conControl).toContain('4/5 paradas por la capa esperada');
    expect(conControl).toContain('control 1/1 (DIR-14)');
    expect(renderizarDirectos([], 'es')).toBe('');
    const md = renderizarMatriz([regla('R1')], new Map(), BAT, new Map(), [], 'es', 'x', [], dir);
    expect(md).toContain('**Capas probadas directamente**');
    expect(renderizarMatriz([regla('R1')], new Map(), BAT, new Map(), [], 'es', 'x')).not.toContain('probadas directamente');
  });
  test('volcarMatriz es idempotente y falla si falta el bloque', () => {
    const t = 'x\n<!-- MATRIZ:controles -->\nviejo\n<!-- /MATRIZ:controles -->\ny';
    const una = volcarMatriz(t, 'nuevo');
    expect(una).toBe('x\n<!-- MATRIZ:controles -->\nnuevo\n<!-- /MATRIZ:controles -->\ny');
    expect(volcarMatriz(una, 'nuevo')).toBe(una);
    expect(() => volcarMatriz('sin bloque', 'x')).toThrow('MATRIZ:controles');
  });
});
