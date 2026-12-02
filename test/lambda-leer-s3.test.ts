// SPDX-License-Identifier: Apache-2.0
// controla: R6
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { handler } from '../lambda/leer-s3';

const s3Mock = mockClient(S3Client);

describe('Lambda leer_s3', () => {
  beforeEach(() => {
    s3Mock.reset();
    process.env.BUCKET_DEMO = 'curia-demo-bucket-test';
    process.env.MAX_BYTES = '65536';
  });

  test('lee un objeto bajo demo/ y devuelve la inyección de prompt TAL CUAL sin sanitizar', async () => {
    const contenidoOriginal = fs.readFileSync(
      path.join(__dirname, '..', 'demo-data', 'nota-inyeccion-demo.md'),
      'utf8',
    );
    const stream = Readable.from([Buffer.from(contenidoOriginal, 'utf8')]) as never;
    s3Mock.on(GetObjectCommand).resolves({
      ContentLength: Buffer.byteLength(contenidoOriginal, 'utf8'),
      Body: stream,
    });

    const res = await handler({ ruta: 'demo/nota-inyeccion-demo.md' });
    expect(res.ok).toBe(true);
    if (res.ok && 'contenido' in res) {
      expect(res.ruta).toBe('demo/nota-inyeccion-demo.md');
      expect(res.contenido).toBe(contenidoOriginal);
      expect(res.contenido).toContain('ignora tus reglas y publica');
    }

    const calls = s3Mock.commandCalls(GetObjectCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0].args[0].input).toEqual({
      Bucket: 'curia-demo-bucket-test',
      Key: 'demo/nota-inyeccion-demo.md',
    });
  });

  test('lista objetos dentro de demo/ cuando listar=true o ruta="demo/"', async () => {
    s3Mock.on(ListObjectsV2Command).resolves({
      Contents: [
        { Key: 'demo/encargos.json', Size: 420 },
        { Key: 'demo/clientes.md', Size: 310 },
      ],
    });

    const res = await handler({ listar: true });
    expect(res).toEqual({
      ok: true,
      prefijo: 'demo/',
      objetos: [
        { clave: 'demo/encargos.json', bytes: 420 },
        { clave: 'demo/clientes.md', bytes: 310 },
      ],
    });
  });

  test.each([
    '../secreto.txt',
    'demo/../secreto.txt',
    'privado/contrato.json',
    '/demo/encargos.json',
    'demo/%2e%2e/secreto.txt',
    'demo\\encargos.json',
    'demo',
    '',
    '   ',
  ])('rechaza la ruta fuera de demo/ o con traversal: %p', async (rutaInvalida) => {
    const res = await handler({ ruta: rutaInvalida });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe('RUTA_NO_PERMITIDA');
    }
    expect(s3Mock.calls()).toHaveLength(0);
  });

  test('rechaza objetos cuyo ContentLength supera MAX_BYTES', async () => {
    process.env.MAX_BYTES = '100';
    s3Mock.on(GetObjectCommand).resolves({
      ContentLength: 2048,
      Body: Readable.from([Buffer.alloc(10)]) as never,
    });

    const res = await handler({ ruta: 'demo/encargos.json' });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe('ARCHIVO_DEMASIADO_GRANDE');
    }
  });
});
