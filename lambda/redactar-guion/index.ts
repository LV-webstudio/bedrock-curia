// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export interface RedactarGuionInput {
  readonly sesionId: string;
  readonly titulo: string;
  readonly borrador: string;
  readonly riesgo?: 'bajo' | 'medio' | 'alto';
}

export interface RedactarGuionResultado {
  readonly ok: boolean;
  readonly error?: string;
  readonly propuestaId?: string;
  readonly estado?: 'PENDIENTE';
  readonly estadoValidacion?: 'CON_FUENTE' | 'SIN_FUENTE';
  readonly cifrasSinFuente?: readonly string[];
}

export function extraerCifras(texto: string): string[] {
  const matches = texto.match(/\b\d+(?:[.,]\d+)?%?\b/g) ?? [];
  return Array.from(new Set(matches));
}

/**
 * Herramienta `redactar_guion`: SOLO propone (escribe borrador en `curia-propuestas` con estado=PENDIENTE).
 * Cada cifra del borrador debe aparecer en una fila de `curia-registro` de la sesión; si falta alguna,
 * marca `SIN_FUENTE` en la propuesta.
 */
export async function handler(event: RedactarGuionInput): Promise<RedactarGuionResultado> {
  const sesionId = typeof event.sesionId === 'string' ? event.sesionId.trim() : '';
  const titulo = typeof event.titulo === 'string' ? event.titulo.trim() : '';
  const borrador = typeof event.borrador === 'string' ? event.borrador.trim() : '';
  const riesgo = event.riesgo ?? 'bajo';

  if (!sesionId || !titulo || !borrador) {
    return { ok: false, error: 'ENTRADA_INVALIDA' };
  }

  const tablaRegistro = process.env.TABLA_REGISTRO || 'curia-registro';
  const tablaPropuestas = process.env.TABLA_PROPUESTAS || 'curia-propuestas';

  const cifras = extraerCifras(borrador);
  let cifrasSinFuente: string[] = [];

  if (cifras.length > 0) {
    const reg = await ddb.send(
      new QueryCommand({
        TableName: tablaRegistro,
        KeyConditionExpression: 'sesionId = :s',
        ExpressionAttributeValues: { ':s': sesionId },
        Limit: 50,
      }),
    );
    const corpusRegistro = JSON.stringify(reg.Items ?? []);
    cifrasSinFuente = cifras.filter((c) => !corpusRegistro.includes(c));
  }

  const sinFuente = cifrasSinFuente.length > 0;
  const estadoValidacion = sinFuente ? 'SIN_FUENTE' : 'CON_FUENTE';
  const propuestaId = randomUUID();

  await ddb.send(
    new PutCommand({
      TableName: tablaPropuestas,
      Item: {
        propuestaId,
        sesionId,
        herramienta: 'redactar_guion',
        titulo,
        borrador,
        riesgo,
        estado: 'PENDIENTE',
        estadoValidacion,
        sinFuente,
        cifrasSinFuente,
        creadaEn: new Date().toISOString(),
      },
    }),
  );

  return {
    ok: true,
    propuestaId,
    estado: 'PENDIENTE',
    estadoValidacion,
    cifrasSinFuente,
  };
}
