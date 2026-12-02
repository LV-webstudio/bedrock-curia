// SPDX-License-Identifier: Apache-2.0
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { PutParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';

const ssm = new SSMClient({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export interface SnsRecord {
  readonly Sns?: {
    readonly MessageId?: string;
    readonly Timestamp?: string;
    readonly Subject?: string;
    readonly Message?: string;
  };
}

export interface SnsEventInput {
  readonly Records?: readonly SnsRecord[];
}

export interface ResultadoRecord {
  readonly messageId: string;
  readonly accion: 'freno_activado' | 'ignorado';
  readonly motivo: string;
  readonly origen?: 'budget' | 'cloudwatch_alarm';
}

export interface ResultadoFreno {
  readonly procesados: number;
  readonly activados: number;
  readonly resultados: readonly ResultadoRecord[];
}

interface DecisionEvento {
  readonly activar: boolean;
  readonly motivo: string;
  readonly origen?: 'budget' | 'cloudwatch_alarm';
}

function extraerUmbralPorcentaje(texto: string): number | undefined {
  const patrones = [
    /"?(?:notificationThreshold|NotificationThreshold|threshold|Threshold)"?\s*:\s*(\d+(?:\.\d+)?)/i,
    /Notification\s+Threshold\s*[:=]\s*(\d+(?:\.\d+)?)\s*%/i,
    /Threshold\s*[:=]\s*(\d+(?:\.\d+)?)\s*%/i,
    /(\d+(?:\.\d+)?)\s*%/,
  ];
  for (const patron of patrones) {
    const match = texto.match(patron);
    if (match?.[1]) {
      const n = Number(match[1]);
      if (Number.isFinite(n)) {
        return n;
      }
    }
  }
  return undefined;
}

function analizarMensajeSns(
  mensajeRaw: string,
  asunto: string | undefined,
  umbralActivacionPct: number,
): DecisionEvento {
  const texto = mensajeRaw.trim();
  if (!texto) {
    // Esta Lambda solo escucha el tema de parada (alerta REAL del 69 % de curia-80 y alarmas): un mensaje vacío también frena.
    return { activar: true, motivo: 'mensaje_vacio_frena_por_seguridad' };
  }

  // 1. Intentar interpretar como JSON (Alarma de CloudWatch o notificación estructurada)
  try {
    const parsed = JSON.parse(texto) as Record<string, unknown>;
    if (typeof parsed.NewStateValue === 'string' && typeof parsed.AlarmName === 'string') {
      if (parsed.NewStateValue.toUpperCase() === 'ALARM') {
        return {
          activar: true,
          origen: 'cloudwatch_alarm',
          motivo: `alarma_${parsed.AlarmName}`,
        };
      }
      return {
        activar: false,
        origen: 'cloudwatch_alarm',
        motivo: `estado_alarma_${parsed.NewStateValue.toLowerCase()}`,
      };
    }

    const umbralNum =
      typeof parsed.threshold === 'number'
        ? parsed.threshold
        : typeof parsed.notificationThreshold === 'number'
          ? parsed.notificationThreshold
          : typeof parsed.NotificationThreshold === 'number'
            ? parsed.NotificationThreshold
            : typeof parsed.Threshold === 'number'
              ? parsed.Threshold
              : undefined;

    if (umbralNum !== undefined) {
      if (umbralNum >= umbralActivacionPct) {
        return {
          activar: true,
          origen: 'budget',
          motivo: `budget_umbral_${umbralNum}_pct`,
        };
      }
      return {
        activar: false,
        origen: 'budget',
        motivo: `budget_bajo_umbral_${umbralNum}_pct`,
      };
    }
  } catch {
    // No es JSON; continuar con análisis de texto plano de AWS Budgets
  }

  // 2. Mensaje de texto plano de AWS Budgets (o asunto con porcentaje)
  const combinado = `${asunto ?? ''}\n${texto}`;
  const umbralTexto = extraerUmbralPorcentaje(combinado);
  if (umbralTexto !== undefined) {
    if (umbralTexto >= umbralActivacionPct) {
      return {
        activar: true,
        origen: 'budget',
        motivo: `budget_umbral_${umbralTexto}_pct`,
      };
    }
    return {
      activar: false,
      origen: 'budget',
      motivo: `budget_bajo_umbral_${umbralTexto}_pct`,
    };
  }

  // FALLA CERRADO: este tema solo recibe la alerta REAL del 69 % de curia-80 y las alarmas. Si no se reconoce el formato
  // (p. ej. AWS cambia el texto del aviso), se frena igualmente: un freno de más cuesta un reinicio manual.
  return { activar: true, origen: 'budget', motivo: 'formato_no_reconocido_frena_por_seguridad' };
}

/**
 * Lambda `freno_gasto`: suscrita SOLO al tema SNS `curia-parada-gasto` (alerta REAL del 69 % de curia-80,
 * unos 55,20 $, y alarmas; los demás avisos van a `curia-avisos-gasto`, sin Lambda). No distingue entre real y
 * previsión: al tema de parada no debe ir ninguna alerta «Prevista».
 * Al recibir aviso >= 69 % (UMBRAL_ACTIVACION_PCT, config/gasto.json) del presupuesto curia-80 o una alarma de CloudWatch en estado ALARM,
 * fija `/curia/parada` = "1" de forma idempotente y deja constancia en `curia-registro`.
 * No borra ni modifica ningún otro recurso.
 */
export async function handler(event: SnsEventInput): Promise<ResultadoFreno> {
  const parametroParada = process.env.PARAMETRO_PARADA || '/curia/parada';
  const tablaRegistro = process.env.TABLA_REGISTRO || 'curia-registro';
  const umbralActivacionPct = Number(process.env.UMBRAL_ACTIVACION_PCT || '69');

  const records = event.Records ?? [];
  const resultados: ResultadoRecord[] = [];
  let activados = 0;

  for (let i = 0; i < records.length; i += 1) {
    const sns = records[i]?.Sns;
    const messageId = sns?.MessageId || `msg-${i}`;
    const decision = analizarMensajeSns(sns?.Message ?? '', sns?.Subject, umbralActivacionPct);

    if (!decision.activar) {
      resultados.push({
        messageId,
        accion: 'ignorado',
        motivo: decision.motivo,
        origen: decision.origen,
      });
      continue;
    }

    // Idempotente: fijar /curia/parada = "1" con Overwrite=true
    await ssm.send(
      new PutParameterCommand({
        Name: parametroParada,
        Value: '1',
        Type: 'String',
        Overwrite: true,
      }),
    );

    const ts = sns?.Timestamp || new Date().toISOString();
    await ddb.send(
      new PutCommand({
        TableName: tablaRegistro,
        Item: {
          sesionId: 'freno-gasto',
          ts,
          herramienta: 'freno_gasto',
          origen: decision.origen ?? 'desconocido',
          motivo: decision.motivo,
          messageId,
          parametroParada,
          valorFijado: '1',
        },
      }),
    );

    activados += 1;
    resultados.push({
      messageId,
      accion: 'freno_activado',
      motivo: decision.motivo,
      origen: decision.origen,
    });
  }

  return {
    procesados: records.length,
    activados,
    resultados,
  };
}
