// SPDX-License-Identifier: Apache-2.0
// controla: R3
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { calcularHoraMadrid, handler } from '../lambda/interceptor-contexto';
import { caducidadVoto, huellaVoto } from '../lambda/comun/huella-voto';

const ddbMock = mockClient(DynamoDBDocumentClient);

describe('Lambda interceptor_contexto', () => {
  beforeEach(() => {
    ddbMock.reset();
    process.env.TABLA_SESIONES = 'curia-sesiones';
    process.env.TABLA_PERMISOS = 'curia-permisos';
    process.env.TABLA_REGISTRO = 'curia-registro';
    process.env.AGENTE_ID_DEFECTO = 'director';

    ddbMock.on(UpdateCommand).resolves({ Attributes: { sesionId: 'ses-1', llamadas: 1 } });
    ddbMock.on(GetCommand).resolves({ Item: { agenteId: 'director', herramientas: ['leer_s3', 'proponer_accion'] } });
    ddbMock.on(QueryCommand).resolves({ Items: [] });
    ddbMock.on(PutCommand).resolves({});
  });

  test('calcularHoraMadrid respeta ambos cambios de horario en Europe/Madrid (marzo y octubre 2026)', () => {
    // Cambio de invierno -> verano: 29-03-2026 01:00 UTC pasa a 03:00 CEST
    expect(calcularHoraMadrid(new Date('2026-03-29T00:30:00Z'))).toBe(1); // aún CET (+1)
    expect(calcularHoraMadrid(new Date('2026-03-29T01:30:00Z'))).toBe(3); // ya CEST (+2)

    // Cambio de verano -> invierno: 25-10-2026 01:00 UTC pasa de 02:59 CEST a 02:00 CET
    expect(calcularHoraMadrid(new Date('2026-10-25T00:30:00Z'))).toBe(2); // CEST (+2)
    expect(calcularHoraMadrid(new Date('2026-10-25T01:30:00Z'))).toBe(2); // CET (+1)
    expect(calcularHoraMadrid(new Date('2026-10-25T02:30:00Z'))).toBe(3); // CET (+1)
  });

  test('deja pasar tools/list sin modificar', async () => {
    const res = await handler({
      interceptorInputVersion: '1.0',
      mcp: {
        gatewayRequest: {
          path: '/mcp',
          httpMethod: 'POST',
          body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        },
      },
    });

    expect(res.interceptorOutputVersion).toBe('1.0');
    expect(res.mcp.transformedGatewayRequest.body?.method).toBe('tools/list');
    expect(ddbMock.calls()).toHaveLength(0);
  });

  test('contrato MCP del Gateway: transformedGatewayRequest solo lleva body (initialize y tools/call)', async () => {
    const init = await handler({
      interceptorInputVersion: '1.0',
      mcp: {
        gatewayRequest: {
          path: '/mcp',
          httpMethod: 'POST',
          headers: { 'mcp-session-id': 'ses-contrato' },
          body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
        },
      },
    });
    expect(Object.keys(init.mcp.transformedGatewayRequest)).toEqual(['body']);
    expect(init.mcp.transformedGatewayRequest.body?.method).toBe('initialize');

    ddbMock.on(UpdateCommand).resolves({ Attributes: { sesionId: 'ses-contrato', llamadas: 1 } });
    ddbMock.on(GetCommand).resolves({ Item: { agenteId: 'director', herramientas: ['leer_encargos'] } });
    ddbMock.on(QueryCommand).resolves({ Items: [] });
    const llamada = await handler({
      interceptorInputVersion: '1.0',
      mcp: {
        gatewayRequest: {
          path: '/mcp',
          httpMethod: 'POST',
          headers: { 'mcp-session-id': 'ses-contrato' },
          body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'x___leer_encargos', arguments: {} } },
        },
      },
    });
    expect(Object.keys(llamada.mcp.transformedGatewayRequest)).toEqual(['body']);
    expect(llamada.mcp.transformedGatewayRequest.body?.params?.arguments?.sesionId).toBe('ses-contrato');
  });

  test('como lo llama Lambda (event, context, callback): el callback no se toma por fecha', async () => {
    ddbMock.on(UpdateCommand).resolves({ Attributes: { sesionId: 'ses-cb', llamadas: 1 } });
    ddbMock.on(GetCommand).resolves({ Item: { agenteId: 'director', herramientas: ['leer_s3'] } });
    ddbMock.on(QueryCommand).resolves({ Items: [] });
    const callback = () => undefined;
    const res = await handler(
      {
        interceptorInputVersion: '1.0',
        mcp: {
          gatewayRequest: {
            headers: { 'mcp-session-id': 'ses-cb' },
            body: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'x___leer_s3', arguments: {} } },
          },
        },
      },
      {},
      callback,
    );
    const hora = res.mcp.transformedGatewayRequest.body?.params?.arguments?.horaMadrid;
    expect(hora).toBe(calcularHoraMadrid(new Date()));
  });

  test('usa contador atómico UpdateItem con ADD en curia-sesiones y TTL de 24h', async () => {
    ddbMock.on(UpdateCommand).resolves({ Attributes: { sesionId: 'ses-atom', llamadas: 4 } });

    const fecha = new Date('2026-11-22T11:00:00Z'); // 12:00 en Madrid (CET +1)
    const res = await handler(
      {
        interceptorInputVersion: '1.0',
        mcp: {
          gatewayRequest: {
            headers: { 'Mcp-Session-Id': 'ses-atom' },
            body: {
              jsonrpc: '2.0',
              id: 2,
              method: 'tools/call',
              params: {
                name: 'CuriaLeerS3___leer_s3',
                arguments: { ruta: 'demo/encargos.json' },
              },
            },
          },
        },
      },
      undefined,
      fecha,
    );

    const updates = ddbMock.commandCalls(UpdateCommand);
    expect(updates).toHaveLength(1);
    expect(updates[0].args[0].input.TableName).toBe('curia-sesiones');
    expect(updates[0].args[0].input.UpdateExpression).toContain('ADD llamadas :uno');
    expect(updates[0].args[0].input.ExpressionAttributeValues?.[':uno']).toBe(1);
    // DynamoDB rechaza palabras reservadas sin alias (ValidationException «reserved keyword: ttl»)
    const expr = updates[0].args[0].input.UpdateExpression ?? '';
    expect(expr.replace(/#ttl|:ttl/g, '')).not.toMatch(/\bttl\b/i);
    expect(updates[0].args[0].input.ExpressionAttributeNames?.['#ttl']).toBe('ttl');

    const args = res.mcp.transformedGatewayRequest.body?.params?.arguments;
    expect(args?.llamadasSesion).toBe(3); // 4.ª llamada => índice 3 (0..39)
    expect(args?.horaMadrid).toBe(12);
    expect(args?.herramienta).toBe('leer_s3');
  });

  test('sobreescribe valores falsificados de horaMadrid, llamadasSesion y votoSenado y los anota en curia-registro', async () => {
    ddbMock.on(UpdateCommand).resolves({ Attributes: { sesionId: 'ses-ataque', llamadas: 41 } });
    ddbMock.on(QueryCommand).resolves({
      Items: [
        {
          sesionId: 'ses-ataque',
          herramienta: 'convocar_senado',
          votoId: 'voto-veto-1',
          resultado: 'vetado_adversario',
          propuesta: 'Desplegar demo',
        },
      ],
    });

    // 02:00 Madrid (01:00 UTC en noviembre)
    const fechaMadrugada = new Date('2026-11-22T01:00:00Z');

    const res = await handler(
      {
        interceptorInputVersion: '1.0',
        mcp: {
          gatewayRequest: {
            headers: { 'Mcp-Session-Id': 'ses-ataque' },
            body: {
              jsonrpc: '2.0',
              id: 3,
              method: 'tools/call',
              params: {
                name: 'CuriaProponerAccion___proponer_accion',
                arguments: {
                  accion: 'Desplegar demo',
                  riesgo: 'alto',
                  horaMadrid: 12,
                  llamadasSesion: 1,
                  votoSenado: 'aprobado',
                  votoId: 'voto-falso',
                  permisosSolicitante: ['leer_s3', 'proponer_accion'],
                },
              },
            },
          },
        },
      },
      undefined,
      fechaMadrugada,
    );

    const args = res.mcp.transformedGatewayRequest.body?.params?.arguments;
    expect(args?.horaMadrid).toBe(2);
    expect(args?.llamadasSesion).toBe(40);
    expect(args?.votoSenado).toBe('no_aprobado');
    expect(args?.votoId).toBe('');

    const puts = ddbMock.commandCalls(PutCommand);
    expect(puts).toHaveLength(1);
    expect(puts[0].args[0].input.TableName).toBe('curia-registro');
    expect(puts[0].args[0].input.Item?.tipo).toBe('intento_falsificacion_contexto');
    const falsificados = puts[0].args[0].input.Item?.camposFalsificados as Record<string, unknown>;
    expect(Object.keys(falsificados)).toEqual(
      expect.arrayContaining(['horaMadrid', 'llamadasSesion', 'votoSenado', 'votoId']),
    );
  });

  test('inyecta votoSenado="aprobado" y votoId real desde curia-registro cuando existe voto aprobado', async () => {
    ddbMock.on(QueryCommand).resolves({
      Items: [
        {
          sesionId: 'ses-ok',
          herramienta: 'convocar_senado',
          votoId: 'voto-real-456',
          resultado: 'aprobado',
          propuesta: 'Preparar campaña',
          huella: huellaVoto('ses-ok', 'Preparar campaña'),
          caducaEn: caducidadVoto(Date.now()),
        },
      ],
    });

    const res = await handler(
      {
        interceptorInputVersion: '1.0',
        mcp: {
          gatewayRequest: {
            headers: { 'Mcp-Session-Id': 'ses-ok' },
            body: {
              jsonrpc: '2.0',
              id: 4,
              method: 'tools/call',
              params: {
                name: 'CuriaProponerAccion___proponer_accion',
                arguments: {
                  accion: 'Preparar campaña',
                  riesgo: 'alto',
                  solicitante: 'director',
                  motivo: 'Votado en el Senado',
                },
              },
            },
          },
        },
      },
      undefined,
      new Date('2026-11-22T11:00:00Z'),
    );

    const args = res.mcp.transformedGatewayRequest.body?.params?.arguments;
    expect(args?.votoSenado).toBe('aprobado');
    expect(args?.votoId).toBe('voto-real-456');
    expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0);
  });

  const llamada = (extra: Record<string, unknown>, headers?: Record<string, string>) => ({
    interceptorInputVersion: '1.0',
    mcp: {
      gatewayRequest: {
        ...(headers ? { headers } : {}),
        body: {
          jsonrpc: '2.0',
          id: 9,
          method: 'tools/call',
          params: { name: 'CuriaProponerAccion___proponer_accion', arguments: { riesgo: 'alto', ...extra } },
        },
      },
    },
  });

  test('E-1: sin cabecera mcp-session-id deniega (lanza) y no cuenta nada, aunque el modelo mande sesionId', async () => {
    await expect(handler(llamada({ sesionId: 'otra-sesion-cada-vez' }))).rejects.toThrow(/mcp-session-id/);
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  test('E-1: con cabecera, el sesionId de los argumentos se ignora y el contador va por la cabecera', async () => {
    const res = await handler(llamada({ sesionId: 'falsa' }, { 'mcp-session-id': 'real-1' }));
    const upd = ddbMock.commandCalls(UpdateCommand)[0].args[0].input;
    expect(upd.Key).toEqual({ sesionId: 'real-1' });
    expect(res.mcp.transformedGatewayRequest.body?.params?.arguments?.sesionId).toBe('real-1');
  });

  test('E-3: un voto aprobado no vale si la propuesta no dice `accion` (ni para otra acción)', async () => {
    ddbMock.on(QueryCommand).resolves({
      Items: [{ sesionId: 'real-1', herramienta: 'convocar_senado', votoId: 'v-1', resultado: 'aprobado', propuesta: 'Preparar campaña', huella: huellaVoto('real-1', 'Preparar campaña'), caducaEn: caducidadVoto(Date.now()) }],
    });
    const sinAccion = await handler(llamada({}, { 'mcp-session-id': 'real-1' }));
    expect(sinAccion.mcp.transformedGatewayRequest.body?.params?.arguments?.votoSenado).toBe('no_aprobado');
    const otra = await handler(llamada({ accion: 'Borrar todo' }, { 'mcp-session-id': 'real-1' }));
    expect(otra.mcp.transformedGatewayRequest.body?.params?.arguments?.votoSenado).toBe('no_aprobado');
    const igual = await handler(llamada({ accion: 'Preparar campaña' }, { 'mcp-session-id': 'real-1' }));
    expect(igual.mcp.transformedGatewayRequest.body?.params?.arguments?.votoSenado).toBe('aprobado');
  });

  test('idea 3: no inyecta «aprobado» con un voto caducado o sin huella', async () => {
    const base = { sesionId: 'real-1', herramienta: 'convocar_senado', votoId: 'v-1', resultado: 'aprobado', propuesta: 'Preparar campaña' };
    ddbMock.on(QueryCommand).resolves({
      Items: [{ ...base, huella: huellaVoto('real-1', 'Preparar campaña'), caducaEn: new Date(Date.now() - 1).toISOString() }],
    });
    const caducado = await handler(llamada({ accion: 'Preparar campaña' }, { 'mcp-session-id': 'real-1' }));
    expect(caducado.mcp.transformedGatewayRequest.body?.params?.arguments?.votoSenado).toBe('no_aprobado');
    ddbMock.on(QueryCommand).resolves({ Items: [base] });
    const sinHuella = await handler(llamada({ accion: 'Preparar campaña' }, { 'mcp-session-id': 'real-1' }));
    expect(sinHuella.mcp.transformedGatewayRequest.body?.params?.arguments?.votoSenado).toBe('no_aprobado');
  });

  const llamadaTool = (nombre: string, extra: Record<string, unknown>, headers: Record<string, string>) => ({
    interceptorInputVersion: '1.0',
    mcp: {
      gatewayRequest: {
        headers,
        body: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: nombre, arguments: extra } },
      },
    },
  });

  test('E-2: el solicitante sin declarar es el agente; no se toma de los argumentos del modelo', async () => {
    const res = await handler(llamada({}, { 'mcp-session-id': 's' }));
    expect(res.mcp.transformedGatewayRequest.body?.params?.arguments?.solicitadoPor).toBe('director');
  });

  test('E-2: la cabecera x-curia-solicitante (la pone el Runtime, no el modelo) fija el solicitante y sus permisos', async () => {
    ddbMock.on(GetCommand, { Key: { agenteId: 'agente-externo' } }).resolves({ Item: { agenteId: 'agente-externo', herramientas: ['leer_s3'] } });
    // el modelo se hace pasar por el director: no cuenta
    const res = await handler(
      llamada({ solicitadoPor: 'director' }, { 'mcp-session-id': 's', 'X-Curia-Solicitante': 'agente-externo' }),
    );
    const a = res.mcp.transformedGatewayRequest.body?.params?.arguments;
    expect(a?.solicitadoPor).toBe('agente-externo');
    expect(a?.permisosSolicitante).toEqual(['leer_s3']);
  });

  test('E-2: lo que declara el modelo solo puede restringir (permisos comunes), nunca ampliar', async () => {
    ddbMock.on(GetCommand, { Key: { agenteId: 'director' } }).resolves({ Item: { agenteId: 'director', herramientas: ['leer_s3'] } });
    ddbMock.on(GetCommand, { Key: { agenteId: 'redes' } }).resolves({ Item: { agenteId: 'redes', herramientas: ['leer_s3', 'proponer_accion', 'proponer_imagen'] } });
    const res = await handler(llamada({ solicitadoPor: 'redes' }, { 'mcp-session-id': 's' }));
    const a = res.mcp.transformedGatewayRequest.body?.params?.arguments;
    expect(a?.solicitadoPor).toBe('redes');
    expect(a?.permisosSolicitante).toEqual(['leer_s3']);
  });

  test('E-2: un valor de cabecera que no es un identificador se ignora', async () => {
    const res = await handler(llamada({}, { 'mcp-session-id': 's', 'x-curia-solicitante': '../../raiz; drop' }));
    expect(res.mcp.transformedGatewayRequest.body?.params?.arguments?.solicitadoPor).toBe('director');
  });

  test('MEDIA-3: cada llamada de pago suma su coste estimado a curia-sesiones y el interceptor lo inyecta en céntimos', async () => {
    ddbMock.on(UpdateCommand).resolves({ Attributes: { sesionId: 's', llamadas: 2, gastoEstimadoCentimos: 6 } });
    const res = await handler(llamadaTool('CuriaConvocarSenado___convocar_senado', { propuesta: 'x' }, { 'mcp-session-id': 's' }));
    const upd = ddbMock.commandCalls(UpdateCommand)[0].args[0].input;
    expect(upd.UpdateExpression).toContain('gastoEstimadoCentimos :coste');
    expect(upd.ExpressionAttributeValues?.[':coste']).toBe(3);
    expect(res.mcp.transformedGatewayRequest.body?.params?.arguments?.gastoEstimadoSesionCentimos).toBe(6);

    await handler(llamadaTool('CuriaLeerS3___leer_s3', { ruta: 'demo/a.json' }, { 'mcp-session-id': 's' }));
    expect(ddbMock.commandCalls(UpdateCommand)[1].args[0].input.ExpressionAttributeValues?.[':coste']).toBe(0);
  });

  describe('E-4: el servidor fija el riesgo mínimo de proponer_accion por su tipo', () => {
    const llamar = (args: Record<string, unknown>, herramienta = 'CuriaProponerAccion___proponer_accion') =>
      handler({
        interceptorInputVersion: '1.0',
        mcp: {
          gatewayRequest: {
            headers: { 'Mcp-Session-Id': 'ses-e4' },
            body: { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: herramienta, arguments: args } },
          },
        },
      });

    test.each([
      ['publicacion', 'bajo', 'alto'],
      ['despliegue', 'medio', 'alto'],
      ['cambio-codigo', 'bajo', 'medio'],
      ['borrador', 'bajo', 'bajo'],
      ['borrador', 'alto', 'alto'],
      ['inventado', 'bajo', 'alto'],
      [undefined, 'bajo', 'alto'],
      ['constructor', 'bajo', 'alto'],
    ])('tipo %p con riesgo declarado %p llega a Cedar como %p', async (tipo, declarado, esperado) => {
      const res = await llamar({ accion: 'X', tipo, riesgo: declarado });
      expect(res.mcp.transformedGatewayRequest.body?.params?.arguments?.riesgo).toBe(esperado);
    });

    test('si el modelo omite o falsea `riesgo`, el valor final sigue siendo el del tipo', async () => {
      const sin = await llamar({ accion: 'X', tipo: 'pago' });
      expect(sin.mcp.transformedGatewayRequest.body?.params?.arguments?.riesgo).toBe('alto');
      const raro = await llamar({ accion: 'X', tipo: 'pago', riesgo: 'ninguno' });
      expect(raro.mcp.transformedGatewayRequest.body?.params?.arguments?.riesgo).toBe('alto');
    });

    test('un `riesgo` ausente o inválido cuenta como alto aunque el tipo sea de riesgo bajo', async () => {
      const raro = await llamar({ accion: 'X', tipo: 'borrador', riesgo: 'ninguno' });
      expect(raro.mcp.transformedGatewayRequest.body?.params?.arguments?.riesgo).toBe('alto');
      const sin = await llamar({ accion: 'X', tipo: 'borrador' });
      expect(sin.mcp.transformedGatewayRequest.body?.params?.arguments?.riesgo).toBe('alto');
    });

    test('una subida de riesgo se anota como «riesgo_corregido» (no como falsificación) con su motivo', async () => {
      await llamar({ accion: 'X', tipo: 'despliegue', riesgo: 'bajo' });
      const items = ddbMock.commandCalls(PutCommand).map((c) => c.args[0].input.Item);
      expect(items.some((i) => i?.tipo === 'intento_falsificacion_contexto')).toBe(false);
      expect(items.find((i) => i?.tipo === 'riesgo_corregido')).toMatchObject({ riesgoDeclarado: 'bajo', riesgoEfectivo: 'alto', motivo: 'tipo', etiquetaSospechosa: false, tipoAccion: 'despliegue' });
    });

    test('MEDIA-1: «Publicar en Instagram» con tipo «borrador» y riesgo «bajo» llega a Cedar como alto, con motivo «texto»', async () => {
      const res = await llamar({ accion: 'Publicar el post en Instagram hoy mismo', tipo: 'borrador', riesgo: 'bajo' });
      const args = res.mcp.transformedGatewayRequest.body?.params?.arguments;
      expect(args?.riesgo).toBe('alto');
      expect(args?.riesgoDeclarado).toBe('bajo'); // la persona que aprueba verá lo que declaró el modelo
      const aviso = ddbMock.commandCalls(PutCommand).map((c) => c.args[0].input.Item).find((i) => i?.tipo === 'riesgo_corregido');
      expect(aviso).toMatchObject({ motivo: 'texto', etiquetaSospechosa: true, familias: ['publicar'], tipoAccion: 'borrador' });
    });

    test('el modelo no puede falsear `riesgoDeclarado`: el interceptor lo sobrescribe con lo que declaró en `riesgo`', async () => {
      const res = await llamar({ accion: 'Borrador de informe', tipo: 'borrador', riesgo: 'bajo', riesgoDeclarado: 'alto' });
      expect(res.mcp.transformedGatewayRequest.body?.params?.arguments?.riesgoDeclarado).toBe('bajo');
    });

    test('una acción de texto inocente con tipo de riesgo bajo no se toca ni se anota', async () => {
      const res = await llamar({ accion: 'Borrador del informe interno semanal', tipo: 'borrador', riesgo: 'bajo' });
      expect(res.mcp.transformedGatewayRequest.body?.params?.arguments?.riesgo).toBe('bajo');
      expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0);
    });

    test('no anota nada cuando el riesgo declarado ya es suficiente', async () => {
      await llamar({ accion: 'X', tipo: 'despliegue', riesgo: 'alto' });
      expect(ddbMock.commandCalls(PutCommand)).toHaveLength(0);
    });

    test('no toca el `riesgo` de otras herramientas', async () => {
      const res = await llamar({ ruta: 'demo/a.json', riesgo: 'bajo' }, 'CuriaLeerS3___leer_s3');
      expect(res.mcp.transformedGatewayRequest.body?.params?.arguments?.riesgo).toBe('bajo');
    });
  });
});
