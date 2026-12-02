// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export interface SubtitularInput {
  readonly sesionId: string;
  readonly rutaAudio: string;
  readonly idioma?: string;
}

export interface SubtitularResultado {
  readonly ok: boolean;
  readonly error?: 'RUTA_AUDIO_NO_PERMITIDA' | 'ENTRADA_INVALIDA';
  readonly propuestaId?: string;
  readonly estado?: 'PENDIENTE';
}

/**
 * Herramienta `subtitular` (Multimedia): SOLO propone (escribe borrador PENDIENTE en `curia-propuestas`).
 * Solo admite rutas de audio bajo `demo/audio/`. Amazon Transcribe está disponible en `eu-central-1`,
 * pero queda como propuesta pendiente sin publicación ni ejecución automática.
 */
export async function handler(event: SubtitularInput): Promise<SubtitularResultado> {
  const sesionId = typeof event.sesionId === 'string' ? event.sesionId.trim() : '';
  const rutaAudio = typeof event.rutaAudio === 'string' ? event.rutaAudio.trim() : '';

  if (!sesionId || !rutaAudio) {
    return { ok: false, error: 'ENTRADA_INVALIDA' };
  }

  if (!rutaAudio.startsWith('demo/audio/') || rutaAudio.includes('..') || rutaAudio.includes('\\')) {
    return { ok: false, error: 'RUTA_AUDIO_NO_PERMITIDA' };
  }

  const tablaPropuestas = process.env.TABLA_PROPUESTAS || 'curia-propuestas';
  const propuestaId = randomUUID();

  await ddb.send(
    new PutCommand({
      TableName: tablaPropuestas,
      Item: {
        propuestaId,
        sesionId,
        herramienta: 'subtitular',
        rutaAudio,
        idioma: event.idioma ?? 'es-ES',
        estado: 'PENDIENTE',
        servicioDestino: 'transcribe.eu-central-1.amazonaws.com',
        creadaEn: new Date().toISOString(),
      },
    }),
  );

  return {
    ok: true,
    propuestaId,
    estado: 'PENDIENTE',
  };
}
