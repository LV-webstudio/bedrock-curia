// SPDX-License-Identifier: Apache-2.0
import { type DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { VIGENCIA_VOTO_MS } from './huella-voto';

/**
 * Votos del Senado de una sesión que aún pueden estar vigentes: solo las filas con `ts` dentro de la ventana de vigencia
 * (un voto emitido antes ya ha caducado) y solo las de `convocar_senado`, con paginación y SIN Limit. Así un voto vigente no
 * se pierde aunque la sesión haya escrito muchas filas después (BAJA-1 de la QA de 039079f). Las filas de voto consumido
 * («0-voto-consumido#…») quedan fuera del rango porque se ordenan antes que las fechas ISO.
 */
export async function votosVigentesDeSesion(
  ddb: DynamoDBDocumentClient,
  tablaRegistro: string,
  sesionId: string,
  ahoraMs: number,
): Promise<Record<string, unknown>[]> {
  const desde = new Date(ahoraMs - VIGENCIA_VOTO_MS).toISOString();
  const votos: Record<string, unknown>[] = [];
  let inicio: Record<string, unknown> | undefined;
  for (let pagina = 0; pagina < 20; pagina += 1) {
    const res = await ddb.send(
      new QueryCommand({
        TableName: tablaRegistro,
        KeyConditionExpression: 'sesionId = :s AND ts >= :desde',
        FilterExpression: 'herramienta = :h',
        ExpressionAttributeValues: { ':s': sesionId, ':desde': desde, ':h': 'convocar_senado' },
        ScanIndexForward: false,
        ExclusiveStartKey: inicio,
      }),
    );
    votos.push(...((res.Items ?? []) as Record<string, unknown>[]));
    inicio = res.LastEvaluatedKey as Record<string, unknown> | undefined;
    if (!inicio) break;
  }
  return votos;
}
