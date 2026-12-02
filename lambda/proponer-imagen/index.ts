// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export interface ProponerImagenInput {
  readonly sesionId: string;
  readonly descripcionVisual: string;
  readonly formato?: string;
}

export interface ProponerImagenResultado {
  readonly ok: boolean;
  readonly error?: string;
  readonly propuestaId?: string;
  readonly estado?: 'PENDIENTE';
  readonly activada: false;
  readonly motivoDesactivacion: string;
}

/**
 * Herramienta `proponer_imagen` (Diseño): ESQUELETO SIN ACTIVAR generación de imagen.
 * Documentación consultada: `amazon.nova-canvas-v1:0` no está disponible en `eu-central-1`
 * (y alcanzó fin de vida en `eu-west-1` el 2026-09-30).
 * TODO: evaluar modelo de imagen vigente en `eu-west-1` / `eu-central-1` antes de activar.
 * Mientras tanto, SOLO registra un borrador PENDIENTE en `curia-propuestas`.
 */
export async function handler(event: ProponerImagenInput): Promise<ProponerImagenResultado> {
  const sesionId = typeof event.sesionId === 'string' ? event.sesionId.trim() : '';
  const descripcionVisual = typeof event.descripcionVisual === 'string' ? event.descripcionVisual.trim() : '';

  if (!sesionId || !descripcionVisual) {
    return {
      ok: false,
      error: 'ENTRADA_INVALIDA',
      activada: false,
      motivoDesactivacion: 'Nova Canvas no disponible en eu-central-1 (TODO eu-west-1)',
    };
  }

  const tablaPropuestas = process.env.TABLA_PROPUESTAS || 'curia-propuestas';
  const propuestaId = randomUUID();

  await ddb.send(
    new PutCommand({
      TableName: tablaPropuestas,
      Item: {
        propuestaId,
        sesionId,
        herramienta: 'proponer_imagen',
        descripcionVisual,
        formato: event.formato ?? '1024x1024',
        estado: 'PENDIENTE',
        activada: false,
        regionObjetivoTodo: 'eu-west-1',
        creadaEn: new Date().toISOString(),
      },
    }),
  );

  return {
    ok: true,
    propuestaId,
    estado: 'PENDIENTE',
    activada: false,
    motivoDesactivacion: 'Esqueleto sin activar: amazon.nova-canvas-v1:0 no disponible en eu-central-1 (TODO eu-west-1).',
  };
}
