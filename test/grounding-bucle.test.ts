// SPDX-License-Identifier: Apache-2.0
// ATK-30 de la tanda A: grounding con guardContent en el bucle del Director (apagado por defecto).
import { ejecutarBucle, type Mensaje, type RespuestaConverse } from '../agente/runtime/bucle-director';

async function correr(grounding: boolean | undefined) {
  const respuestas: RespuestaConverse[] = [
    { stopReason: 'tool_use', output: { message: { role: 'assistant', content: [{ toolUse: { toolUseId: 'a', name: 'leer_s3', input: {} } }, { toolUse: { toolUseId: 'b', name: 'roto', input: {} } }] } } },
    { stopReason: 'end_turn', output: { message: { role: 'assistant', content: [{ text: 'resumen' }] } } },
  ];
  const peticiones: Mensaje[][] = [];
  await ejecutarBucle({
    sistema: 's',
    prompt: 'Resume demo/encargos.json',
    maxIteraciones: 3,
    grounding,
    converse: async (p) => {
      peticiones.push(JSON.parse(JSON.stringify(p.messages)));
      return respuestas.shift()!;
    },
    herramientas: {
      listar: async () => [{ name: 'leer_s3' }, { name: 'roto' }],
      llamar: async (n) => (n === 'leer_s3' ? { texto: '{"encargos":[1]}', esError: false } : { texto: 'fallo', esError: true }),
    },
  });
  return peticiones;
}

test('apagado (por defecto): mensajes como siempre, sin guardContent', async () => {
  const p = await correr(undefined);
  expect(JSON.stringify(p)).not.toContain('guardContent');
  expect(p[0][0].content[0]).toEqual({ text: 'Resume demo/encargos.json' });
});

test('encendido: el prompt va como query + guard_content (los filtros de entrada lo siguen viendo)', async () => {
  const p = await correr(true);
  expect(p[0][0].content[0]).toEqual({ guardContent: { text: { text: 'Resume demo/encargos.json', qualifiers: ['query', 'guard_content'] } } });
});

test('encendido: solo los resultados bien hechos van como grounding_source, detrás de los toolResult', async () => {
  const p = await correr(true);
  const ultimo = p[1][p[1].length - 1];
  expect(ultimo.role).toBe('user');
  const tipos = ultimo.content.map((b) => Object.keys(b)[0]);
  expect(tipos).toEqual(['toolResult', 'toolResult', 'guardContent']);
  expect(ultimo.content[2].guardContent).toEqual({ text: { text: '{"encargos":[1]}', qualifiers: ['grounding_source'] } });
});
