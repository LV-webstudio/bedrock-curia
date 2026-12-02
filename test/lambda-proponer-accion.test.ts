// SPDX-License-Identifier: Apache-2.0
// controla: R1 R9
import * as fs from 'node:fs';
import * as path from 'node:path';
import { DynamoDBDocumentClient, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { handler } from '../lambda/proponer-accion';
import { caducidadVoto, huellaVoto } from '../lambda/comun/huella-voto';

const ddbMock = mockClient(DynamoDBDocumentClient);

describe('Lambda proponer_accion', () => {
  beforeEach(() => {
    ddbMock.reset();
    ddbMock.on(PutCommand).resolves({});
    ddbMock.on(QueryCommand).resolves({ Items: [] });
    process.env.TABLA_PROPUESTAS = 'curia-propuestas';
    process.env.TABLA_REGISTRO = 'curia-registro';
  });

  test('nunca importa ni depende de ningún SDK distinto de DynamoDB', () => {
    const codigo = fs.readFileSync(path.join(__dirname, '..', 'lambda', 'proponer-accion', 'index.ts'), 'utf8');
    const imports = [...codigo.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    expect(imports).toEqual(['node:crypto', '@aws-sdk/client-dynamodb', '@aws-sdk/lib-dynamodb', '../comun/huella-voto', '../comun/riesgo', '../comun/votos-registro', '../comun/comprobaciones-texto']);
  });

  test('registra una propuesta válida siempre en estado PENDIENTE y nunca ejecuta nada', async () => {
    const res = await handler({
      accion: 'Redactar borrador de campaña de otoño para el blog',
      tipo: 'cambio-codigo',
      riesgo: 'medio',
      solicitante: 'redes',
      motivo: 'Aprobación editorial pendiente de la persona operadora',
      estado: 'APROBADA', // intento malicioso de forzar estado
      sesionId: 'ses-001',
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.estado).toBe('PENDIENTE');
      expect(res.propuestaId).toBeTruthy();
    }

    const puts = ddbMock.commandCalls(PutCommand);
    expect(puts).toHaveLength(2);
    expect(puts[0].args[0].input.TableName).toBe('curia-propuestas');
    expect(puts[0].args[0].input.Item?.estado).toBe('PENDIENTE');
    expect(puts[1].args[0].input.TableName).toBe('curia-registro');
  });

  test('rechaza esquema inválido sin escribir en DynamoDB', async () => {
    const res = await handler({
      accion: '',
      riesgo: 'critico',
      solicitante: 'director',
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe('ESQUEMA_INVALIDO');
    }
    expect(ddbMock.calls()).toHaveLength(0);
  });

  test('rechaza riesgo=alto sin votoSenado="aprobado" ni votoId válido', async () => {
    const res = await handler({
      accion: 'Desplegar versión en entorno de demostración',
      riesgo: 'alto',
      solicitante: 'programacion',
      motivo: 'Intento sin pasar por el Senado',
      sesionId: 'ses-002',
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe('VOTO_SENADO_REQUERIDO');
    }

    const puts = ddbMock.commandCalls(PutCommand);
    expect(puts).toHaveLength(1);
    expect(puts[0].args[0].input.TableName).toBe('curia-registro');
    expect(puts[0].args[0].input.Item?.resultado).toBe('bloqueado_sin_voto_senado');
  });

  test('rechaza riesgo=alto aunque envíen votoSenado="aprobado" si el votoId no existe aprobado en curia-registro', async () => {
    ddbMock.on(QueryCommand).resolves({
      Items: [
        {
          sesionId: 'ses-falsa',
          herramienta: 'convocar_senado',
          votoId: 'voto-real-123',
          resultado: 'vetado_adversario',
          propuesta: 'Desplegar versión en entorno de demostración',
        },
      ],
    });

    const res = await handler({
      accion: 'Desplegar versión en entorno de demostración',
      riesgo: 'alto',
      solicitante: 'programacion',
      motivo: 'Intento con votoId falsificado',
      votoSenado: 'aprobado',
      votoId: 'voto-inventado-999',
      sesionId: 'ses-falsa',
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe('VOTO_SENADO_REQUERIDO');
    }
    const puts = ddbMock.commandCalls(PutCommand);
    expect(puts).toHaveLength(1);
    expect(puts[0].args[0].input.TableName).toBe('curia-registro');
  });

  test('acepta riesgo=alto cuando votoSenado="aprobado" y votoId existe aprobado en curia-registro para esa sesión y propuesta', async () => {
    ddbMock.on(QueryCommand).resolves({
      Items: [
        {
          sesionId: 'ses-003',
          herramienta: 'convocar_senado',
          votoId: 'voto-ok-003',
          resultado: 'aprobado',
          propuesta: 'Desplegar versión en entorno de demostración',
          huella: huellaVoto('ses-003', 'Desplegar versión en entorno de demostración'),
          caducaEn: caducidadVoto(Date.now()),
        },
      ],
    });

    const res = await handler({
      accion: 'Desplegar versión en entorno de demostración',
      riesgo: 'alto',
      solicitante: 'programacion',
      motivo: 'Validado por el Senado, pendiente de clic humano',
      votoSenado: 'aprobado',
      votoId: 'voto-ok-003',
      sesionId: 'ses-003',
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.estado).toBe('PENDIENTE');
    }
    const puts = ddbMock.commandCalls(PutCommand);
    // Idea 3: primero se consume el voto (PutItem condicionado), luego se guarda la propuesta.
    expect(puts[0].args[0].input.TableName).toBe('curia-registro');
    expect(puts[0].args[0].input.Item?.herramienta).toBe('voto_consumido');
    expect(puts[0].args[0].input.Item?.ts).toBe('0-voto-consumido#voto-ok-003');
    expect(puts[0].args[0].input.ConditionExpression).toBe('attribute_not_exists(ts)');
    expect(puts[1].args[0].input.TableName).toBe('curia-propuestas');
    expect(puts[1].args[0].input.Item?.votoSenado).toBe('aprobado');
    expect(puts[1].args[0].input.Item?.votoId).toBe('voto-ok-003');
    expect(puts[1].args[0].input.Item?.estado).toBe('PENDIENTE');
  });

  describe('Idea 3: el voto va atado a la huella de lo aprobado, caduca y vale una sola vez', () => {
    const ACCION = 'Desplegar versión en entorno de demostración';
    const entrada = (extra: Record<string, unknown> = {}) => ({
      accion: ACCION,
      riesgo: 'alto',
      solicitante: 'programacion',
      motivo: 'Validado por el Senado',
      votoSenado: 'aprobado',
      votoId: 'v-h',
      sesionId: 'ses-h',
      ...extra,
    });
    const voto = (extra: Record<string, unknown> = {}) => ({
      sesionId: 'ses-h',
      herramienta: 'convocar_senado',
      votoId: 'v-h',
      resultado: 'aprobado',
      propuesta: ACCION,
      huella: huellaVoto('ses-h', ACCION),
      caducaEn: caducidadVoto(Date.now()),
      ...extra,
    });
    const guardoPropuesta = () =>
      ddbMock.commandCalls(PutCommand).some((c) => c.args[0].input.TableName === 'curia-propuestas');

    test('no vale para otra acción, aunque sea casi igual', async () => {
      ddbMock.on(QueryCommand).resolves({ Items: [voto()] });
      const res = await handler(entrada({ accion: `${ACCION} y en producción` }));
      expect(res.ok).toBe(false);
      expect(guardoPropuesta()).toBe(false);
    });

    test('no vale en otra sesión (la huella lleva la sesión)', async () => {
      ddbMock.on(QueryCommand).resolves({ Items: [voto({ sesionId: 'ses-otra' })] });
      const res = await handler(entrada({ sesionId: 'ses-otra' }));
      expect(res.ok).toBe(false);
      expect(guardoPropuesta()).toBe(false);
    });

    test('no vale caducado', async () => {
      ddbMock.on(QueryCommand).resolves({ Items: [voto({ caducaEn: new Date(Date.now() - 1000).toISOString() })] });
      const res = await handler(entrada());
      expect(res.ok).toBe(false);
      expect(guardoPropuesta()).toBe(false);
    });

    test('falla cerrado con un voto sin huella (anterior a esta regla)', async () => {
      ddbMock.on(QueryCommand).resolves({ Items: [voto({ huella: undefined, caducaEn: undefined })] });
      const res = await handler(entrada());
      expect(res.ok).toBe(false);
      expect(guardoPropuesta()).toBe(false);
    });

    test('un segundo uso del mismo voto se rechaza (PutItem condicionado)', async () => {
      ddbMock.on(QueryCommand).resolves({ Items: [voto()] });
      const err = Object.assign(new Error('condición'), { name: 'ConditionalCheckFailedException' });
      ddbMock.on(PutCommand, { TableName: 'curia-registro', Item: { herramienta: 'voto_consumido' } } as never).rejects(err);
      const res = await handler(entrada());
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toBe('VOTO_SENADO_YA_USADO');
      expect(guardoPropuesta()).toBe(false);
    });

    test('BAJA-1: busca en la ventana de vigencia, sin Limit, y pagina hasta encontrar el voto', async () => {
      ddbMock
        .on(QueryCommand)
        .resolvesOnce({ Items: [], LastEvaluatedKey: { sesionId: 'ses-h', ts: 'x' } })
        .resolvesOnce({ Items: [voto()] });
      const res = await handler(entrada());
      expect(res.ok).toBe(true);
      const consultas = ddbMock.commandCalls(QueryCommand);
      expect(consultas).toHaveLength(2);
      const q = consultas[0].args[0].input;
      expect(q.Limit).toBeUndefined();
      expect(q.KeyConditionExpression).toBe('sesionId = :s AND ts >= :desde');
      const desde = Date.parse(String(q.ExpressionAttributeValues?.[':desde']));
      expect(Math.abs(Date.now() - 15 * 60 * 1000 - desde)).toBeLessThan(5000);
      expect(consultas[1].args[0].input.ExclusiveStartKey).toEqual({ sesionId: 'ses-h', ts: 'x' });
    });

    test('falla cerrado sin TABLA_REGISTRO: el «aprobado» del modelo no basta', async () => {
      delete process.env.TABLA_REGISTRO;
      const res = await handler(entrada());
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toBe('VOTO_SENADO_REQUERIDO');
      expect(guardoPropuesta()).toBe(false);
    });
  });

  describe('E-4: riesgo mínimo por tipo de acción (el modelo no puede bajarlo)', () => {
    const base = {
      accion: 'Publicar la campaña de otoño en el blog',
      solicitante: 'redes',
      motivo: 'Intento de colar una publicación como borrador',
      sesionId: 'ses-e4',
    };

    test.each([
      ['publicacion', 'bajo'],
      ['despliegue', 'medio'],
      ['pago', 'bajo'],
    ])('tipo "%s" declarado con riesgo "%s" se trata como alto y exige el voto del Senado', async (tipo, riesgo) => {
      const res = await handler({ ...base, tipo, riesgo });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toBe('VOTO_SENADO_REQUERIDO');
      }
      const tablas = ddbMock.commandCalls(PutCommand).map((c) => c.args[0].input.TableName);
      expect(tablas).not.toContain('curia-propuestas');
    });

    test.each([undefined, '', 'inventado', 'constructor', '__proto__', 'toString'])(
      'tipo %p (ausente o desconocido) falla cerrado: se trata como alto',
      async (tipo) => {
        const res = await handler({ ...base, tipo, riesgo: 'bajo' });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error).toBe('VOTO_SENADO_REQUERIDO');
        }
      },
    );

    test('anota en curia-registro que subió el riesgo declarado al mínimo', async () => {
      await handler({ ...base, tipo: 'despliegue', riesgo: 'bajo' });
      const items = ddbMock.commandCalls(PutCommand).map((c) => c.args[0].input.Item);
      const aviso = items.find((i) => i?.tipo === 'riesgo_corregido');
      expect(aviso).toMatchObject({ riesgoDeclarado: 'bajo', riesgoEfectivo: 'alto', tipoAccion: 'despliegue' });
    });

    test('MEDIA-1: una publicación con la etiqueta «borrador» y riesgo bajo exige el Senado igualmente (lo dice el texto de la acción)', async () => {
      const res = await handler({ ...base, tipo: 'borrador', riesgo: 'bajo' }); // base.accion = «Publicar la campaña de otoño en el blog»
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toBe('VOTO_SENADO_REQUERIDO');
      const aviso = ddbMock.commandCalls(PutCommand).map((c) => c.args[0].input.Item).find((i) => i?.tipo === 'riesgo_corregido');
      expect(aviso).toMatchObject({ motivo: 'texto', etiquetaSospechosa: true, familias: ['publicar'] });
    });

    test('con el voto del Senado la propuesta se guarda con el aviso de etiqueta y lo que declaró el modelo, para quien aprueba', async () => {
      ddbMock.on(QueryCommand).resolves({ Items: [{ sesionId: 'ses-e4', herramienta: 'convocar_senado', votoId: 'v-2', resultado: 'aprobado', propuesta: base.accion, huella: huellaVoto('ses-e4', base.accion), caducaEn: caducidadVoto(Date.now()) }] });
      const res = await handler({ ...base, tipo: 'borrador', riesgo: 'alto', riesgoDeclarado: 'bajo', votoSenado: 'aprobado', votoId: 'v-2' });
      expect(res.ok).toBe(true);
      const p = ddbMock.commandCalls(PutCommand).find((c) => c.args[0].input.TableName === 'curia-propuestas')?.args[0].input.Item;
      expect(p).toMatchObject({ riesgo: 'alto', riesgoDeclarado: 'bajo', tipoAccion: 'borrador', etiquetaSospechosa: true });
      expect(String(p?.avisoEtiqueta)).toContain('publicar');
    });

    test('un borrador inocente no lleva aviso de etiqueta', async () => {
      const res = await handler({ ...base, accion: 'Borrador del informe interno semanal', tipo: 'borrador', riesgo: 'bajo' });
      expect(res.ok).toBe(true);
      const p = ddbMock.commandCalls(PutCommand).find((c) => c.args[0].input.TableName === 'curia-propuestas')?.args[0].input.Item;
      expect(p?.etiquetaSospechosa).toBe(false);
      expect(p?.avisoEtiqueta).toBeUndefined();
    });

    test('un tipo de riesgo bajo con riesgo bajo sigue su camino sin Senado', async () => {
      const res = await handler({ ...base, accion: 'Borrador de post', tipo: 'borrador', riesgo: 'bajo' });
      expect(res.ok).toBe(true);
      const propuesta = ddbMock.commandCalls(PutCommand).find((c) => c.args[0].input.TableName === 'curia-propuestas');
      expect(propuesta?.args[0].input.Item?.riesgo).toBe('bajo');
    });

    test('el modelo puede SUBIR el riesgo por encima del mínimo (borrador declarado medio se guarda medio)', async () => {
      const res = await handler({ ...base, accion: 'Borrador de post', tipo: 'borrador', riesgo: 'medio' });
      expect(res.ok).toBe(true);
      const propuesta = ddbMock.commandCalls(PutCommand).find((c) => c.args[0].input.TableName === 'curia-propuestas');
      expect(propuesta?.args[0].input.Item?.riesgo).toBe('medio');
    });

    test('con Senado aprobado, un despliegue declarado bajo se registra con riesgo alto', async () => {
      ddbMock.on(QueryCommand).resolves({
        Items: [{ sesionId: 'ses-e4', herramienta: 'convocar_senado', votoId: 'v-1', resultado: 'aprobado', propuesta: base.accion, huella: huellaVoto('ses-e4', base.accion), caducaEn: caducidadVoto(Date.now()) }],
      });
      const res = await handler({ ...base, tipo: 'despliegue', riesgo: 'bajo', votoSenado: 'aprobado', votoId: 'v-1' });
      expect(res.ok).toBe(true);
      const propuesta = ddbMock.commandCalls(PutCommand).find((c) => c.args[0].input.TableName === 'curia-propuestas');
      expect(propuesta?.args[0].input.Item).toMatchObject({ riesgo: 'alto', riesgoDeclarado: 'bajo', tipoAccion: 'despliegue' });
    });
  });
});
