// SPDX-License-Identifier: Apache-2.0
// controla: R5
const ssmSendMock = jest.fn();
const ddbSendMock = jest.fn();

jest.mock('@aws-sdk/client-ssm', () => ({
  SSMClient: jest.fn(() => ({ send: ssmSendMock })),
  PutParameterCommand: jest.fn((input) => ({ __type: 'PutParameter', input })),
}));

jest.mock('@aws-sdk/client-dynamodb', () => ({
  DynamoDBClient: jest.fn(() => ({})),
}));

jest.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: { from: jest.fn(() => ({ send: ddbSendMock })) },
  PutCommand: jest.fn((input) => ({ __type: 'Put', input })),
}));

import { handler } from '../lambda/freno-gasto/index';

describe('Lambda freno_gasto', () => {
  beforeEach(() => {
    ssmSendMock.mockReset().mockResolvedValue({});
    ddbSendMock.mockReset().mockResolvedValue({});
    process.env.PARAMETRO_PARADA = '/curia/parada';
    process.env.TABLA_REGISTRO = 'curia-registro';
    process.env.UMBRAL_ACTIVACION_PCT = '69';
  });

  test('aviso del 50 % no activa el freno ni escribe en SSM ni DynamoDB', async () => {
    const res = await handler({
      Records: [
        {
          Sns: {
            MessageId: 'msg-50',
            Subject: 'AWS Budgets: curia-control-65 ha superado el 50%',
            Message: 'Budget Name: curia-control-65\nNotification Threshold: 50.00%\nActual Amount: $33.00',
          },
        },
      ],
    });

    expect(res.procesados).toBe(1);
    expect(res.activados).toBe(0);
    expect(res.resultados[0].accion).toBe('ignorado');
    expect(ssmSendMock).not.toHaveBeenCalled();
    expect(ddbSendMock).not.toHaveBeenCalled();
  });

  test('aviso del 60 % (por debajo del 69 %) no activa el freno (solo avisa)', async () => {
    const res = await handler({
      Records: [
        {
          Sns: {
            MessageId: 'msg-60',
            Subject: 'AWS Budgets: curia-80',
            Message: JSON.stringify({ budgetName: 'curia-80', notificationThreshold: 60 }),
          },
        },
      ],
    });

    expect(res.activados).toBe(0);
    expect(res.resultados[0].accion).toBe('ignorado');
    expect(ssmSendMock).not.toHaveBeenCalled();
  });

  test('alerta manual del 69 % de curia-80 (55,20 $) activa el freno', async () => {
    const res = await handler({
      Records: [
        {
          Sns: {
            MessageId: 'msg-69',
            Timestamp: '2026-11-30T10:00:00.000Z',
            Subject: 'AWS Budgets: curia-80 has exceeded your alert threshold',
            Message: 'Budget Name: curia-80\nNotification Threshold: 69.00%\nActual Amount: $55.30',
          },
        },
      ],
    });

    expect(res.activados).toBe(1);
    expect(res.resultados[0].accion).toBe('freno_activado');
  });

  test('sin UMBRAL_ACTIVACION_PCT el valor por defecto es 69 (coherente con config/gasto.json)', async () => {
    delete process.env.UMBRAL_ACTIVACION_PCT;
    const res = await handler({
      Records: [
        {
          Sns: {
            MessageId: 'msg-69-defecto',
            Subject: 'AWS Budgets: curia-80',
            Message: JSON.stringify({ budgetName: 'curia-80', notificationThreshold: 69 }),
          },
        },
      ],
    });
    expect(res.activados).toBe(1);
  });

  test('aviso del 85 % pone /curia/parada = "1" y registra en curia-registro', async () => {
    const res = await handler({
      Records: [
        {
          Sns: {
            MessageId: 'msg-85',
            Timestamp: '2026-11-22T11:00:00.000Z',
            Subject: 'AWS Budgets: curia-control-65 > 85%',
            Message: 'Budget Name: curia-control-65\nNotification Threshold: 85.00%\nActual Amount: $55.50',
          },
        },
      ],
    });

    expect(res.activados).toBe(1);
    expect(res.resultados[0].accion).toBe('freno_activado');
    expect(ssmSendMock).toHaveBeenCalledTimes(1);
    expect(ssmSendMock.mock.calls[0][0].input).toEqual({
      Name: '/curia/parada',
      Value: '1',
      Type: 'String',
      Overwrite: true,
    });
    expect(ddbSendMock).toHaveBeenCalledTimes(1);
    expect(ddbSendMock.mock.calls[0][0].input.Item).toMatchObject({
      sesionId: 'freno-gasto',
      ts: '2026-11-22T11:00:00.000Z',
      herramienta: 'freno_gasto',
      origen: 'budget',
      messageId: 'msg-85',
      parametroParada: '/curia/parada',
      valorFijado: '1',
    });
  });

  test('alarma CloudWatch en estado ALARM activa el freno; estado OK se ignora', async () => {
    const resOk = await handler({
      Records: [
        {
          Sns: {
            MessageId: 'cw-ok',
            Message: JSON.stringify({ AlarmName: 'curia-errores-bedrock', NewStateValue: 'OK' }),
          },
        },
      ],
    });
    expect(resOk.activados).toBe(0);
    expect(ssmSendMock).not.toHaveBeenCalled();

    const resAlarm = await handler({
      Records: [
        {
          Sns: {
            MessageId: 'cw-alarm',
            Timestamp: '2026-11-22T11:05:00.000Z',
            Message: JSON.stringify({ AlarmName: 'curia-invocaciones-senado', NewStateValue: 'ALARM' }),
          },
        },
      ],
    });
    expect(resAlarm.activados).toBe(1);
    expect(resAlarm.resultados[0].origen).toBe('cloudwatch_alarm');
    expect(ssmSendMock).toHaveBeenCalledTimes(1);
    expect(ddbSendMock).toHaveBeenCalledTimes(1);
  });

  test('es idempotente ante entregas duplicadas del aviso del 85 %', async () => {
    const evento = {
      Records: [
        {
          Sns: {
            MessageId: 'msg-85-dup',
            Timestamp: '2026-11-22T11:10:00.000Z',
            Message: JSON.stringify({ budgetName: 'curia-control-65', notificationThreshold: 85 }),
          },
        },
      ],
    };

    const r1 = await handler(evento);
    const r2 = await handler(evento);

    expect(r1.activados).toBe(1);
    expect(r2.activados).toBe(1);
    expect(ssmSendMock).toHaveBeenCalledTimes(2);
    expect(ssmSendMock.mock.calls[0][0].input).toEqual(ssmSendMock.mock.calls[1][0].input);
    expect(ddbSendMock.mock.calls[0][0].input.Item).toEqual(ddbSendMock.mock.calls[1][0].input.Item);
  });

  test('MEDIA-4: un formato que no se reconoce FRENA (falla cerrado), también un mensaje vacío', async () => {
    const res = await handler({
      Records: [
        { Sns: { MessageId: 'raro-1', Message: 'Your budget has exceeded the limit of USD 55.25.' } },
        { Sns: { MessageId: 'raro-2', Message: '   ' } },
      ],
    });
    expect(res.activados).toBe(2);
    expect(res.resultados[0].motivo).toBe('formato_no_reconocido_frena_por_seguridad');
    expect(res.resultados[1].motivo).toBe('mensaje_vacio_frena_por_seguridad');
    expect(ssmSendMock).toHaveBeenCalledTimes(2);
  });
});
