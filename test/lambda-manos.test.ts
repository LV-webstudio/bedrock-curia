// SPDX-License-Identifier: Apache-2.0
// controla: R1
import * as fs from 'node:fs';
import * as path from 'node:path';

const s3SendMock = jest.fn();
const ddbSendMock = jest.fn();

jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: jest.fn(() => ({ send: s3SendMock })),
  GetObjectCommand: jest.fn((input) => ({ __type: 'GetObject', input })),
}));

jest.mock('@aws-sdk/client-dynamodb', () => ({
  DynamoDBClient: jest.fn(() => ({})),
}));

jest.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: jest.fn(() => ({ send: ddbSendMock })) },
  PutCommand: jest.fn((input) => ({ __type: 'Put', input })),
  QueryCommand: jest.fn((input) => ({ __type: 'Query', input })),
}));

import { handler as citarCorpus } from '../lambda/citar-corpus/index';
import { handler as elegirModelo } from '../lambda/elegir-modelo/index';
import { handler as redactarGuion } from '../lambda/redactar-guion/index';
import { handler as proponerImagen } from '../lambda/proponer-imagen/index';
import { handler as subtitular } from '../lambda/subtitular/index';

describe('Herramientas Curia C4 (las manos del Director)', () => {
  const corpusReal = fs.readFileSync(
    path.join(__dirname, '..', 'demo-data', 'corpus', 'normas-estudio.json'),
    'utf8',
  );

  beforeEach(() => {
    s3SendMock.mockReset();
    ddbSendMock.mockReset().mockResolvedValue({});
    process.env.BUCKET_DEMO = 'curia-demo';
    process.env.CORPUS_KEY = 'demo/corpus/normas-estudio.json';
    process.env.TABLA_PROPUESTAS = 'curia-propuestas';
    process.env.TABLA_REGISTRO = 'curia-registro';
  });

  test('citar_corpus devuelve la cita exacta si existe y NO_EXISTE para un artículo inventado', async () => {
    s3SendMock.mockResolvedValue({
      Body: { transformToString: async () => corpusReal },
    });

    const ok = await citarCorpus({ normaId: 'NORMA-01', articulo: '1' });
    expect(ok.ok).toBe(true);
    expect(ok.cita).toContain('PENDIENTE');

    const inexistente = await citarCorpus({ normaId: 'NORMA-01', articulo: '999' });
    expect(inexistente.ok).toBe(false);
    expect(inexistente.error).toBe('NO_EXISTE');
    expect(inexistente.cita).toBeNull();

    const normaInexistente = await citarCorpus({ normaId: 'NORMA-INVENTADA', articulo: '1' });
    expect(normaInexistente.ok).toBe(false);
    expect(normaInexistente.error).toBe('NO_EXISTE');
    expect(normaInexistente.cita).toBeNull();
  });

  test('elegir_modelo (tribunus) selecciona perfiles eu. y respeta el tope de gasto por sesión', async () => {
    const ok = await elegirModelo({ tipoTarea: 'clasificacion', tokensEstimados: 2000, gastoAcumuladoSesionUsd: 0.01 });
    expect(ok.ok).toBe(true);
    expect(ok.perfil).toBe('eu.amazon.nova-micro-v1:0');
    expect(ok.dentroDeTope).toBe(true);

    const rechazado = await elegirModelo({ tipoTarea: 'revision_compleja', tokensEstimados: 10000, gastoAcumuladoSesionUsd: 0.5 });
    expect(rechazado.ok).toBe(false);
    expect(rechazado.error).toBe('TOPE_GASTO_SESION_SUPERADO');
    expect(rechazado.dentroDeTope).toBe(false);
  });

  test('redactar_guion verifica cifras contra curia-registro, marca SIN_FUENTE y solo hace PutItem PENDIENTE en curia-propuestas', async () => {
    ddbSendMock.mockImplementation(async (cmd) => {
      if (cmd.__type === 'Query') {
        return { Items: [{ sesionId: 's-1', ts: '2026-11-22T10:00:00Z', detalle: 'Presupuesto 950 EUR' }] };
      }
      return {};
    });

    const conFuente = await redactarGuion({
      sesionId: 's-1',
      titulo: 'Guion con fuente',
      borrador: 'El encargo asciende a 950 euros según el registro.',
    });
    expect(conFuente.ok).toBe(true);
    expect(conFuente.estado).toBe('PENDIENTE');
    expect(conFuente.estadoValidacion).toBe('CON_FUENTE');

    const sinFuente = await redactarGuion({
      sesionId: 's-1',
      titulo: 'Guion sin fuente',
      borrador: 'El encargo asciende a 99999 euros inventados.',
    });
    expect(sinFuente.ok).toBe(true);
    expect(sinFuente.estado).toBe('PENDIENTE');
    expect(sinFuente.estadoValidacion).toBe('SIN_FUENTE');
    expect(sinFuente.cifrasSinFuente).toContain('99999');

    const putCalls = ddbSendMock.mock.calls.filter((c) => c[0].__type === 'Put');
    expect(putCalls).toHaveLength(2);
    expect(putCalls[0][0].input.TableName).toBe('curia-propuestas');
    expect(putCalls[1][0].input.TableName).toBe('curia-propuestas');
  });

  test('proponer_imagen (esqueleto sin activar) y subtitular solo hacen PutItem PENDIENTE en curia-propuestas', async () => {
    const img = await proponerImagen({ sesionId: 's-1', descripcionVisual: 'Portada de estudio demo' });
    expect(img.ok).toBe(true);
    expect(img.estado).toBe('PENDIENTE');
    expect(img.activada).toBe(false);

    const subBad = await subtitular({ sesionId: 's-1', rutaAudio: 'privado/secreto.wav' });
    expect(subBad.ok).toBe(false);
    expect(subBad.error).toBe('RUTA_AUDIO_NO_PERMITIDA');

    const subOk = await subtitular({ sesionId: 's-1', rutaAudio: 'demo/audio/clip-intro-demo.txt' });
    expect(subOk.ok).toBe(true);
    expect(subOk.estado).toBe('PENDIENTE');

    const putCalls = ddbSendMock.mock.calls.filter((c) => c[0].__type === 'Put');
    expect(putCalls).toHaveLength(2);
    expect(putCalls[0][0].input.TableName).toBe('curia-propuestas');
    expect(putCalls[1][0].input.TableName).toBe('curia-propuestas');
  });
});
