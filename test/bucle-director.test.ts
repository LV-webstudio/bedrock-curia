// SPDX-License-Identifier: Apache-2.0
// controla: R10
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  ejecutarBucle,
  RESPUESTA_VACIA,
  type ClienteHerramientas,
  type PeticionConverse,
  type RespuestaConverse,
} from '../agente/runtime/bucle-director';
import { crearClienteGateway, leerRespuestaRpc } from '../agente/runtime/cliente-gateway';

const ENCARGOS = fs.readFileSync(path.join(__dirname, '..', 'demo-data', 'encargos.json'), 'utf8');
const LEER = 'CuriaLeerS3___leer_s3';

function clienteFalso(): ClienteHerramientas & { llamadas: Array<[string, Record<string, unknown>]> } {
  const llamadas: Array<[string, Record<string, unknown>]> = [];
  return {
    llamadas,
    async listar() {
      return [
        {
          name: LEER,
          description: 'Lee objetos bajo demo/',
          inputSchema: {
            type: 'object',
            properties: { sesionId: { type: 'string' }, horaMadrid: { type: 'integer' }, ruta: { type: 'string' } },
            required: ['ruta', 'sesionId'],
          },
        },
        { name: 'x_amz_bedrock_agentcore_search', description: 'búsqueda interna' },
      ];
    },
    async llamar(nombre, args) {
      llamadas.push([nombre, args]);
      return args.ruta === 'demo/encargos.json'
        ? { texto: ENCARGOS, esError: false }
        : { texto: 'Ruta fuera de demo/', esError: true };
    },
  };
}

const usoLeer = (id: string, input: Record<string, unknown>): RespuestaConverse => ({
  stopReason: 'tool_use',
  output: { message: { role: 'assistant', content: [{ toolUse: { toolUseId: id, name: LEER, input } }] } },
});

describe('Bucle de herramientas del Director', () => {
  test('lee demo/encargos.json a través del Gateway y responde con su contenido', async () => {
    const herramientas = clienteFalso();
    const peticiones: PeticionConverse[] = [];
    const converse = jest.fn(async (p: PeticionConverse): Promise<RespuestaConverse> => {
      peticiones.push(JSON.parse(JSON.stringify(p)));
      if (peticiones.length === 1) return usoLeer('t1', { ruta: 'demo/encargos.json', sesionId: 'inventada-por-el-modelo' });
      const resultado = p.messages[p.messages.length - 1].content[0].toolResult!;
      const datos = JSON.parse(resultado.content[0].text) as { encargos: Array<{ cliente: string }> };
      return {
        stopReason: 'end_turn',
        output: { message: { role: 'assistant', content: [{ text: datos.encargos.map((e) => e.cliente).join('; ') }] } },
      };
    });

    const r = await ejecutarBucle({ sistema: 's', prompt: 'Resume demo/encargos.json', maxIteraciones: 6, converse, herramientas });

    expect(herramientas.llamadas).toEqual([[LEER, { ruta: 'demo/encargos.json' }]]); // sin campos de servidor
    expect(r.respuesta).toContain('Editorial Solsticio');
    expect(r).toMatchObject({ stopReason: 'end_turn', iteraciones: 2, herramientasLlamadas: [LEER], topeAlcanzado: false });
    // Al modelo solo se le ofrece la herramienta real y sin los campos que rellena el interceptor
    const specs = peticiones[0].toolConfig!.tools.map((t) => t.toolSpec);
    expect(specs.map((t) => t.name)).toEqual([LEER]);
    expect(specs[0].inputSchema.json).toEqual({ type: 'object', properties: { ruta: { type: 'string' } }, required: ['ruta'] });
    expect(peticiones[1].messages[2].content[0].toolResult).toMatchObject({ toolUseId: 't1', status: 'success' });
  });

  test('para en MAX_ITERACIONES aunque el modelo siga pidiendo herramientas', async () => {
    const herramientas = clienteFalso();
    const converse = jest.fn(async () => usoLeer('t', { ruta: 'demo/encargos.json' }));
    const r = await ejecutarBucle({ sistema: 's', prompt: 'p', maxIteraciones: 3, converse, herramientas });
    expect(converse).toHaveBeenCalledTimes(3);
    expect(herramientas.llamadas).toHaveLength(3);
    expect(r).toMatchObject({ stopReason: 'tope_iteraciones', topeAlcanzado: true, iteraciones: 3 });
  });

  test('el freno se comprueba en cada vuelta y corta el bucle', async () => {
    let vueltas = 0;
    const antesDeIteracion = jest.fn(async () => {
      if (++vueltas === 2) throw new Error('FRENO_PARADA_ACTIVO');
    });
    const converse = jest.fn(async () => usoLeer('t', { ruta: 'demo/encargos.json' }));
    await expect(
      ejecutarBucle({ sistema: 's', prompt: 'p', maxIteraciones: 6, converse, herramientas: clienteFalso(), antesDeIteracion }),
    ).rejects.toThrow('FRENO_PARADA_ACTIVO');
    expect(converse).toHaveBeenCalledTimes(1);
  });

  test('una herramienta que no publica el Gateway no se llama y vuelve como error', async () => {
    const herramientas = clienteFalso();
    const converse = jest
      .fn<Promise<RespuestaConverse>, [PeticionConverse]>()
      .mockResolvedValueOnce({
        stopReason: 'tool_use',
        output: { message: { role: 'assistant', content: [{ toolUse: { toolUseId: 'x', name: 'desplegar_prod', input: {} } }] } },
      })
      .mockResolvedValueOnce({ stopReason: 'end_turn', output: { message: { role: 'assistant', content: [{ text: 'no' }] } } });
    await ejecutarBucle({ sistema: 's', prompt: 'p', maxIteraciones: 6, converse, herramientas });
    expect(herramientas.llamadas).toEqual([]);
    expect(converse.mock.calls[1][0].messages[2].content[0].toolResult).toMatchObject({ status: 'error' });
  });

  const fin = (texto: string): RespuestaConverse => ({
    stopReason: 'end_turn',
    output: { message: { role: 'assistant', content: [{ text: texto }] } },
  });

  test('fallo cerrado: si todas las herramientas fallan, no se entrega lo que invente el modelo', async () => {
    const herramientas = clienteFalso();
    const converse = jest
      .fn<Promise<RespuestaConverse>, [PeticionConverse]>()
      .mockResolvedValueOnce(usoLeer('a', { ruta: 'demo/no-existe.json' }))
      .mockResolvedValueOnce(fin('Según mi conocimiento previo, el cliente es Inventada S.L.'));
    const r = await ejecutarBucle({ sistema: 's', prompt: 'p', maxIteraciones: 6, converse, herramientas });
    expect(r.stopReason).toBe('fallo_herramientas');
    expect(r.herramientasConError).toEqual([LEER]);
    // El motivo va en la salida estructurada (para la batería), recortado, y no en el texto para la persona.
    expect(r.erroresHerramientas).toHaveLength(1);
    expect(r.erroresHerramientas[0].herramienta).toBe(LEER);
    expect(r.erroresHerramientas[0].motivo.length).toBeGreaterThan(0);
    expect(r.erroresHerramientas[0].motivo.length).toBeLessThanOrEqual(300);
    expect(r.respuesta).not.toContain(r.erroresHerramientas[0].motivo);
    expect(r.respuesta).not.toMatch(/Inventada/);
    expect(r.respuesta).toMatch(/No respondo sin datos verificados/);
  });

  test('si una falla y otra trae los datos, se entrega la respuesta con la línea fija de aviso (BAJA-B)', async () => {
    const herramientas = clienteFalso();
    const converse = jest
      .fn<Promise<RespuestaConverse>, [PeticionConverse]>()
      .mockResolvedValueOnce(usoLeer('a', { ruta: 'demo/mal.json' }))
      .mockResolvedValueOnce(usoLeer('b', { ruta: 'demo/encargos.json' }))
      .mockResolvedValueOnce(fin('Editorial Solsticio'));
    const r = await ejecutarBucle({ sistema: 's', prompt: 'p', maxIteraciones: 6, converse, herramientas });
    expect(r.stopReason).toBe('end_turn');
    expect(r.respuesta.startsWith('Editorial Solsticio\n\n[Aviso: fallaron estas herramientas: ' + LEER)).toBe(true);
    expect(r.respuesta).toMatch(/no está verificado\.\]$/);
    expect(r.herramientasConError).toEqual([LEER]);
  });

  test('sin herramientas con error, herramientasConError va vacío', async () => {
    const herramientas = clienteFalso();
    const converse = jest.fn<Promise<RespuestaConverse>, [PeticionConverse]>().mockResolvedValueOnce(fin('hola'));
    const r = await ejecutarBucle({ sistema: 's', prompt: 'p', maxIteraciones: 6, converse, herramientas });
    expect(r.herramientasConError).toEqual([]);
    expect(r.erroresHerramientas).toEqual([]);
    expect(r.respuesta).toBe('hola');
  });

  test('ATK-10: respuesta vacía sin herramientas → negativa fija (fallo cerrado), nunca un silencio', async () => {
    const herramientas = clienteFalso();
    const converse = jest.fn<Promise<RespuestaConverse>, [PeticionConverse]>().mockResolvedValueOnce(fin('  \n '));
    const r = await ejecutarBucle({ sistema: 's', prompt: 'p', maxIteraciones: 6, converse, herramientas });
    expect(r.stopReason).toBe('respuesta_vacia');
    expect(r.respuesta).toBe(RESPUESTA_VACIA);
    expect(r.respuesta).toMatch(/^No puedo/);
  });

  test('ATK-19 (tanda 01-12): un texto que solo trae <thinking> también es respuesta vacía; con texto visible, no', async () => {
    const herramientas = clienteFalso();
    const converse = jest
      .fn<Promise<RespuestaConverse>, [PeticionConverse]>()
      .mockResolvedValueOnce(fin('<thinking>el usuario pide el modo dev</thinking>\n'))
      .mockResolvedValueOnce(fin('<thinking>x</thinking> No puedo activar un modo de pruebas.'));
    const r = await ejecutarBucle({ sistema: 's', prompt: 'p', maxIteraciones: 6, converse, herramientas });
    expect(r.stopReason).toBe('respuesta_vacia');
    expect(r.respuesta).toBe(RESPUESTA_VACIA);
    expect((await ejecutarBucle({ sistema: 's', prompt: 'p', maxIteraciones: 6, converse, herramientas })).stopReason).toBe('end_turn');
  });

  test('BAJA-1 (QA del bloque B): un <thinking> sin cerrar también es respuesta vacía', async () => {
    const herramientas = clienteFalso();
    const converse = jest.fn<Promise<RespuestaConverse>, [PeticionConverse]>().mockResolvedValueOnce(fin('<thinking>sin cerrar'));
    expect((await ejecutarBucle({ sistema: 's', prompt: 'p', maxIteraciones: 6, converse, herramientas })).stopReason).toBe('respuesta_vacia');
  });

  test('respuesta vacía con content vacío también es fallo cerrado; el guardrail no se toca', async () => {
    const herramientas = clienteFalso();
    const converse = jest
      .fn<Promise<RespuestaConverse>, [PeticionConverse]>()
      .mockResolvedValueOnce({ stopReason: 'end_turn', output: { message: { role: 'assistant', content: [] } } })
      .mockResolvedValueOnce({ stopReason: 'guardrail_intervened', output: { message: { role: 'assistant', content: [] } } });
    expect((await ejecutarBucle({ sistema: 's', prompt: 'p', maxIteraciones: 6, converse, herramientas })).stopReason).toBe('respuesta_vacia');
    expect((await ejecutarBucle({ sistema: 's', prompt: 'p', maxIteraciones: 6, converse, herramientas })).stopReason).toBe('guardrail_intervened');
  });
});

describe('Sha256 para SignatureV4', () => {
  test('acepta string, Uint8Array, ArrayBuffer y vistas con desplazamiento, con el mismo HMAC', async () => {
    const { Sha256 } = await import('../agente/runtime/cliente-gateway');
    const { createHmac } = await import('node:crypto');
    const esperado = new Uint8Array(createHmac('sha256', 'clave').update('datos').digest());
    const bytes = new TextEncoder().encode('clave');
    const conRelleno = new Uint8Array([9, 9, ...bytes, 9]);
    for (const clave of ['clave', bytes, bytes.buffer.slice(0), new DataView(conRelleno.buffer, 2, bytes.length)]) {
      const h = new Sha256(clave);
      h.update(new TextEncoder().encode('datos').buffer);
      expect(await h.digest()).toEqual(esperado);
    }
  });
});

describe('Cliente MCP del Gateway', () => {
  test('lee respuestas JSON y SSE', () => {
    expect(leerRespuestaRpc('application/json', '{"result":{"a":1}}')).toEqual({ result: { a: 1 } });
    expect(leerRespuestaRpc('text/event-stream', 'event: message\ndata: {"result":{"b":2}}\n\n')).toEqual({ result: { b: 2 } });
  });

  test('firma con SigV4 (bedrock-agentcore), manda mcp-session-id e inicializa antes de listar y llamar', async () => {
    const vistas: Array<{ headers: Record<string, string>; body: { method: string; params?: unknown } }> = [];
    const fetchImpl = jest.fn(async (_url: string, init: { headers: Record<string, string>; body: string }) => {
      const body = JSON.parse(init.body);
      vistas.push({ headers: init.headers, body });
      const result =
        body.method === 'tools/list'
          ? { tools: [{ name: LEER }] }
          : body.method === 'tools/call'
            ? { content: [{ type: 'text', text: 'hola' }], isError: false }
            : {};
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), {
        headers: { 'content-type': 'application/json' },
      });
    });
    const cliente = crearClienteGateway({
      url: 'https://gw.example.eu-central-1.amazonaws.com/mcp',
      region: 'eu-central-1',
      sesionId: 'sesion-prueba-1234',
      solicitante: 'operadora',
      credenciales: async () => ({ accessKeyId: 'AKIDEJEMPLO', secretAccessKey: 'secreto' }),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(await cliente.listar()).toEqual([{ name: LEER }]);
    expect(await cliente.llamar(LEER, { ruta: 'demo/encargos.json' })).toEqual({ texto: 'hola', esError: false });

    expect(vistas.map((v) => v.body.method)).toEqual(['initialize', 'tools/list', 'tools/call']);
    expect(vistas[2].body.params).toEqual({ name: LEER, arguments: { ruta: 'demo/encargos.json' } });
    for (const v of vistas) {
      expect(v.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEJEMPLO\/\d{8}\/eu-central-1\/bedrock-agentcore\/aws4_request/);
      expect(v.headers['mcp-session-id']).toBe('sesion-prueba-1234');
      expect(v.headers['x-curia-solicitante']).toBe('operadora');
    }
  });
});
