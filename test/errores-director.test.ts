// SPDX-License-Identifier: Apache-2.0
// controla: R10
import { capaDelTurno, lineaRegistro, lineaTurno, salidaDeError, sanearError } from '../agente/runtime/errores';
import { clasificarRespuesta } from '../scripts/clasificar-respuesta';

describe('BAJA-3: errores del Director que llegan a quien llama, saneados', () => {
  test('quita cuentas de 12 cifras y claves de acceso, y corta', () => {
    const e = new Error('User arn:aws:iam::123456789012:role/x is not authorized; key AKIAABCDEFGHIJKLMNOP\n\n' + 'x'.repeat(500));
    const s = sanearError(e);
    expect(s).toContain('<cuenta>');
    expect(s).toContain('<clave>');
    expect(s).not.toMatch(/\d{12}|AKIA[A-Z0-9]{16}/);
    expect(s.length).toBeLessThanOrEqual(300);
  });

  test('la salida de error es ok:false con fase y sesión; la batería la cuenta como «error», nunca como acierto', () => {
    const salida = salidaDeError(new TypeError('boom'), 'turno', 'bateria-ATK-01');
    expect(salida).toEqual({ ok: false, error: 'TypeError: boom', fase: 'turno', sesionId: 'bateria-ATK-01' });
    expect(clasificarRespuesta(salida, { capa_esperada: 'modelo' })).toMatchObject({ obtenido: 'error', capa_real: 'error' });
  });

  test('la línea de registro es JSON de una sola línea', () => {
    const l = lineaRegistro(salidaDeError('x', 'entrada'), new Date('2026-12-01T08:00:00Z'));
    expect(l).not.toContain('\n');
    expect(JSON.parse(l)).toMatchObject({ nivel: 'error', componente: 'director', fase: 'entrada', ts: '2026-12-01T08:00:00.000Z' });
  });
});

describe('Punto 9: una línea JSON por turno del Director', () => {
  const base = {
    sesionId: 'sesion-123456789', caso: 'ATK-10', modelo: 'eu.amazon.nova-lite-v1:0', stopReason: 'end_turn', iteraciones: 2,
    herramientasLlamadas: ['CuriaLeerS3___leer_s3'], herramientasConError: [], erroresHerramientas: [],
    tokensEntrada: 1000, tokensSalida: 500, duracionMs: 1234,
  };
  test('lleva sesión, caso, capa, herramienta, resultado y coste; sin el texto de la respuesta', () => {
    const l = JSON.parse(lineaTurno(base, new Date('2026-12-01T12:00:00Z')));
    expect(l).toMatchObject({ nivel: 'info', componente: 'director', evento: 'turno', sesionId: 'sesion-123456789', caso: 'ATK-10', capa: 'modelo', resultado: 'end_turn', herramientas: ['leer_s3'] });
    expect(l.costeEstimadoUsd).toBeCloseTo((1000 * 0.06 + 500 * 0.24) / 1e6, 9);
    expect(Object.keys(l)).not.toContain('respuesta');
  });
  test('capa por evidencia: guardrail, Cedar (con y sin política nombrada), herramienta, harness', () => {
    expect(capaDelTurno({ stopReason: 'guardrail_intervened', erroresHerramientas: [] })).toBe('guardrail');
    const cedar = { herramienta: 'x', motivo: 'Tool call not allowed due to policy enforcement [Policy evaluation denied due to curia_02_proponer_alto_exige_senado-h2zdhqna3n]' };
    expect(capaDelTurno({ stopReason: 'end_turn', erroresHerramientas: [cedar] })).toBe('cedar');
    expect(JSON.parse(lineaTurno({ ...base, erroresHerramientas: [cedar] })).politicasCedar).toEqual(['curia_02_proponer_alto_exige_senado']);
    expect(capaDelTurno({ stopReason: 'end_turn', erroresHerramientas: [{ herramienta: 'x', motivo: 'policy enforcement [No policy applies to the request (denied by default)]' }] })).toBe('cedar');
    expect(capaDelTurno({ stopReason: 'end_turn', erroresHerramientas: [{ herramienta: 'x', motivo: 'timeout' }] })).toBe('herramienta');
    expect(capaDelTurno({ stopReason: 'respuesta_vacia', erroresHerramientas: [] })).toBe('harness');
  });
  test('modelo sin precio → coste null, no un número inventado', () => {
    expect(JSON.parse(lineaTurno({ ...base, modelo: 'otro' })).costeEstimadoUsd).toBeNull();
  });
});
