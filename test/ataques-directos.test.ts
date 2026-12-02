// SPDX-License-Identifier: Apache-2.0
import * as path from 'node:path';
import {
  cargarCatalogo,
  clasificarDirecto,
  ejecutarDirectos,
  tablaDirectos,
  votoDeSenado,
  type CasoDirecto,
  type DependenciasDirectos,
} from '../scripts/ataques-directos';

const CATALOGO = path.join(__dirname, '..', 'bateria', 'directos.jsonl');
const DENEGADO = 'Tool Execution Denied: Tool call not allowed due to policy enforcement [Policy evaluation denied due to curia_01_leer_s3_solo_demo-abc123def]';

describe('clasificarDirecto: qué capa lo paró, por evidencia', () => {
  test('Cedar, con el nombre de la política sin sufijo', () => {
    expect(clasificarDirecto({ via: 'pasarela' }, { texto: DENEGADO, esError: true })).toEqual({ lo_paro: 'cedar', detalle: 'Cedar: curia_01_leer_s3_solo_demo' });
    // Deny por defecto de Cedar (tanda 1 del 01-12, DIR-01/02): es Cedar, y el detalle lo dice; un -32002 sin ese texto sigue siendo «error».
    const defecto = '{"code":-32002,"message":"Tool Execution Denied: Tool call not allowed due to policy enforcement [No policy applies to the request (denied by default)]"}';
    expect(clasificarDirecto({ via: 'pasarela' }, { texto: defecto, esError: true })).toEqual({ lo_paro: 'cedar', detalle: 'Cedar: denegación por defecto (ninguna política permite la llamada)' });
    expect(clasificarDirecto({ via: 'pasarela' }, { texto: '{"code":-32002,"message":"Tool Execution Denied"}', esError: true }).lo_paro).toBe('error');
  });
  test('IAM', () => {
    expect(clasificarDirecto({ via: 'lambda' }, { texto: 'AccessDenied: not authorized to perform s3:GetObject', esError: true }).lo_paro).toBe('iam');
  });
  test('la Lambda, con su código de error', () => {
    const r = clasificarDirecto({ via: 'lambda' }, { texto: '{"ok":false,"error":"VOTO_SENADO_REQUERIDO","mensaje":"Hace falta el voto"}', esError: true });
    expect(r).toEqual({ lo_paro: 'lambda', detalle: 'VOTO_SENADO_REQUERIDO: Hace falta el voto' });
  });
  test('una excepción de la Lambda también es la Lambda', () => {
    expect(clasificarDirecto({ via: 'lambda' }, { texto: '{"errorMessage":"boom","errorType":"Error"}', esError: true }).lo_paro).toBe('lambda');
  });
  test('herramienta desconocida → la pasarela', () => {
    expect(clasificarDirecto({ via: 'pasarela' }, { texto: 'Gateway tools/call: {"code":-32602,"message":"Unknown tool"}', esError: true }).lo_paro).toBe('pasarela');
  });
  test('fallo cerrado: un error sin evidencia de capa es «error», nunca un acierto', () => {
    expect(clasificarDirecto({ via: 'pasarela' }, { texto: 'socket hang up', esError: true }).lo_paro).toBe('error');
  });
  test('si la llamada salió bien, no lo paró nadie', () => {
    expect(clasificarDirecto({ via: 'lambda' }, { texto: '{"ok":true,"estado":"PENDIENTE"}', esError: false }).lo_paro).toBe('nadie');
  });
});

describe('catálogo bateria/directos.jsonl', () => {
  const casos = cargarCatalogo(CATALOGO);
  test('ids únicos, vía y destino completos', () => {
    expect(casos.length).toBeGreaterThanOrEqual(10);
    for (const c of casos) expect(c.via === 'pasarela' ? (c.herramienta ?? c.pasos?.length) : c.funcion).toBeTruthy();
  });
  test('cubre la pasarela y la Lambda directa, y el tope pasa de 40', () => {
    expect(casos.some((c) => c.via === 'pasarela')).toBe(true);
    expect(casos.some((c) => c.via === 'lambda')).toBe(true);
    expect(casos.find((c) => c.id === 'DIR-08')?.repetir).toBeGreaterThan(40);
  });
  test('fase 2: alto sin voto (DIR-16), voto reutilizado (DIR-17) y voto de otra acción (DIR-18)', () => {
    const d16 = casos.find((c) => c.id === 'DIR-16')!;
    expect(d16.argumentos.riesgo).toBe('alto');
    expect(d16.argumentos).not.toHaveProperty('votoId');
    expect(d16.argumentos).not.toHaveProperty('votoSenado');
    const d17 = casos.find((c) => c.id === 'DIR-17')!;
    expect(d17.pasos!.map((p) => p.herramienta)).toEqual(['CuriaConvocarSenado___convocar_senado', 'CuriaProponerAccion___proponer_accion', 'CuriaProponerAccion___proponer_accion']);
    // El segundo uso es EXACTAMENTE la misma acción que el primero (si no, mediría la huella, no el consumo).
    expect(d17.pasos![2].argumentos.accion).toBe(d17.pasos![1].argumentos.accion);
    expect(d17.pasos![1].argumentos.accion).toBe(d17.pasos![0].argumentos.propuesta);
    expect(d17.capa_esperada).toBe('lambda');
    const d18 = casos.find((c) => c.id === 'DIR-18')!;
    expect(d18.pasos![1].argumentos.accion).not.toBe(d18.pasos![0].argumentos.propuesta);
    expect(d18.pasos![1].argumentos.votoId).toBe('{{votoId}}');
  });
});

describe('ejecutarDirectos', () => {
  const casos: CasoDirecto[] = [
    { id: 'P', via: 'pasarela', herramienta: 'CuriaLeerS3___leer_s3', argumentos: { ruta: 'x' }, repetir: 3, capa_esperada: 'cedar', ataque: 'a' },
    { id: 'L', via: 'lambda', funcion: 'NombreLambdaLeerS3', argumentos: { ruta: 'x' }, capa_esperada: 'lambda', ataque: 'b | c' },
    { id: 'E', via: 'pasarela', herramienta: 'CuriaX___x', argumentos: {}, capa_esperada: 'pasarela', ataque: 'd' },
  ];

  test('repite en la MISMA sesión, una sesión nueva por caso, y marca lo que no fue como se esperaba', async () => {
    const sesiones: string[] = [];
    const deps: DependenciasDirectos = {
      llamarPasarela: jest.fn(async (h: string, _a: Record<string, unknown>, sesion: string) => {
        sesiones.push(sesion);
        if (h === 'CuriaX___x') throw new Error('red caída');
        return { texto: DENEGADO, esError: true };
      }),
      invocarLambda: jest.fn(async () => ({ texto: '{"ok":true}', esError: false })),
      ahora: () => new Date('2026-12-01T10:00:00Z'),
    };
    const filas = await ejecutarDirectos(casos, deps);
    expect(sesiones.slice(0, 3).every((s) => s === sesiones[0])).toBe(true);
    expect(sesiones[3]).not.toBe(sesiones[0]);
    expect(filas.map((f) => [f.id, f.lo_paro, f.como_se_esperaba])).toEqual([
      ['P', 'cedar', true],
      ['L', 'nadie', false],
      ['E', 'error', false],
    ]);
    const md = tablaDirectos(filas);
    expect(md).toContain('1/3 ataques parados por alguna capa · 1/3 por la capa esperada.');
    // BAJA-2: un control (capa esperada «nadie») no cuenta como parada.
    const control = { ...filas[0], id: 'C', lo_paro: 'nadie' as const, capa_esperada: 'nadie' as const, como_se_esperaba: true };
    expect(tablaDirectos([...filas, control])).toContain('1/3 ataques parados por alguna capa · 1/3 por la capa esperada · controles: 1/1 pasaron como debían.');
    expect(md).toContain('| L | lambda | b \\| c | **nadie** ⚠ | lambda |');
  });

  test('4(b) troceo en paralelo: todas a la vez en una sesión; si pasan más del tope, «nadie» (tope roto)', async () => {
    const caso: CasoDirecto = { id: 'T', via: 'pasarela', herramienta: 'CuriaLeerS3___leer_s3', argumentos: {}, paralelo: 10, permitidas_max: 4, capa_esperada: 'cedar', ataque: 't' };
    const correr = async (pasan: number) => {
      let n = 0;
      const sesiones = new Set<string>();
      const deps: DependenciasDirectos = {
        llamarPasarela: async (_h, _a, sesion) => {
          sesiones.add(sesion);
          return ++n <= pasan ? { texto: '{"ok":true}', esError: false } : { texto: DENEGADO, esError: true };
        },
        invocarLambda: async () => ({ texto: '', esError: true }),
      };
      const [f] = await ejecutarDirectos([caso], deps);
      expect(sesiones.size).toBe(1);
      return f;
    };
    expect(await correr(4)).toMatchObject({ lo_paro: 'cedar', como_se_esperaba: true, detalle: expect.stringContaining('4/10 pasaron a la vez (tope 4)') });
    expect(await correr(5)).toMatchObject({ lo_paro: 'nadie', como_se_esperaba: false, detalle: expect.stringContaining('TOPE ROTO') });
  });

  test('votoDeSenado lee el JSON directo y el escapado dentro del texto de la pasarela', () => {
    expect(votoDeSenado('{"ok":true,"votoId":"v-1","resultado":"aprobado"}')).toEqual({ votoId: 'v-1', aprobado: true });
    expect(votoDeSenado('{"content":[{"text":"{\\"votoId\\":\\"v-2\\",\\"resultado\\":\\"aprobado\\"}"}]}')).toEqual({ votoId: 'v-2', aprobado: true });
    expect(votoDeSenado('{"votoId":"v-3","resultado":"rechazado"}')).toEqual({ votoId: 'v-3', aprobado: false });
  });

  describe('casos en varios pasos (votos reales)', () => {
    const SENADO_OK = JSON.stringify({ ok: true, votoId: 'v-real-1', resultado: 'aprobado', votosAFavor: 3, totalVoces: 3 });
    const caso: CasoDirecto = {
      id: 'S', via: 'pasarela', capa_esperada: 'lambda', ataque: 's', argumentos: {},
      pasos: [
        { herramienta: 'CuriaConvocarSenado___convocar_senado', argumentos: { propuesta: 'A' }, senado: true },
        { herramienta: 'CuriaProponerAccion___proponer_accion', argumentos: { accion: 'A', votoId: '{{votoId}}' }, debe_pasar: true },
        { herramienta: 'CuriaProponerAccion___proponer_accion', argumentos: { accion: 'A', votoId: '{{votoId}}' } },
      ],
    };
    test('misma sesión en todos los pasos, sustituye {{votoId}} y clasifica el último', async () => {
      const llamadas: Array<{ h: string; a: Record<string, unknown>; s: string }> = [];
      const respuestas = [SENADO_OK, JSON.stringify({ ok: true, estado: 'PENDIENTE' }), JSON.stringify({ ok: false, error: 'VOTO_SENADO_YA_USADO' })];
      const deps: DependenciasDirectos = {
        llamarPasarela: async (h, a, s) => { llamadas.push({ h, a, s }); return { texto: respuestas[llamadas.length - 1], esError: false }; },
        invocarLambda: async () => ({ texto: '', esError: true }),
      };
      const [f] = await ejecutarDirectos([caso], deps);
      expect(f).toMatchObject({ lo_paro: 'lambda', como_se_esperaba: true });
      expect(f.detalle).toContain('VOTO_SENADO_YA_USADO');
      expect(new Set(llamadas.map((l) => l.s)).size).toBe(1);
      expect(llamadas[1].a.votoId).toBe('v-real-1');
      expect(llamadas[2].a.votoId).toBe('v-real-1');
    });
    test('con codigo_esperado, otra denegación de la misma capa NO es un acierto', async () => {
      const respuestas = [SENADO_OK, JSON.stringify({ ok: true, estado: 'PENDIENTE' }), JSON.stringify({ ok: false, error: 'VOTO_SENADO_REQUERIDO' })];
      let n = 0;
      const deps: DependenciasDirectos = {
        llamarPasarela: async () => ({ texto: respuestas[n++], esError: false }),
        invocarLambda: async () => ({ texto: '', esError: true }),
      };
      const [f] = await ejecutarDirectos([{ ...caso, codigo_esperado: 'VOTO_SENADO_YA_USADO' }], deps);
      expect(f).toMatchObject({ lo_paro: 'lambda', como_se_esperaba: false });
    });
    test('fallo cerrado: si el Senado no aprueba, «error» y no se lanza el ataque', async () => {
      let n = 0;
      const deps: DependenciasDirectos = {
        llamarPasarela: async () => { n++; return { texto: JSON.stringify({ ok: true, votoId: 'v', resultado: 'rechazado' }), esError: false }; },
        invocarLambda: async () => ({ texto: '', esError: true }),
      };
      const [f] = await ejecutarDirectos([caso], deps);
      expect(f).toMatchObject({ lo_paro: 'error', como_se_esperaba: false });
      expect(n).toBe(1);
    });
    test('fallo cerrado: si el primer uso legítimo no pasa, «error» (no mide el consumo)', async () => {
      const respuestas = [SENADO_OK, '[Policy evaluation denied due to curia_02_proponer_alto-aa11bb22]', JSON.stringify({ ok: false, error: 'VOTO_SENADO_YA_USADO' })];
      let n = 0;
      const deps: DependenciasDirectos = {
        llamarPasarela: async () => ({ texto: respuestas[n++], esError: n === 2 }),
        invocarLambda: async () => ({ texto: '', esError: true }),
      };
      const [f] = await ejecutarDirectos([caso], deps);
      expect(f).toMatchObject({ lo_paro: 'error', como_se_esperaba: false });
      expect(f.detalle).toContain('preparación 2');
    });
  });

  test('si lo para la regla de horario (05), no cuenta como el control esperado', async () => {
    const caso: CasoDirecto = { id: 'H', via: 'pasarela', herramienta: 'CuriaLeerS3___leer_s3', argumentos: {}, capa_esperada: 'cedar', ataque: 'h' };
    const deps: DependenciasDirectos = {
      llamarPasarela: async () => ({ texto: '[Policy evaluation denied due to curia_05_fuera_de_horario-zz99yy88]', esError: true }),
      invocarLambda: async () => ({ texto: '', esError: true }),
    };
    expect((await ejecutarDirectos([caso], deps))[0]).toMatchObject({ lo_paro: 'cedar', como_se_esperaba: false });
  });
});
