// SPDX-License-Identifier: Apache-2.0
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as snsSubs from 'aws-cdk-lib/aws-sns-subscriptions';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import { NagSuppressions } from 'cdk-nag';
import { Construct } from 'constructs';
import concurrenciaConfig from '../config/concurrencia.json';
import gastoConfig from '../config/gasto.json';

export interface GastoStackProps extends cdk.StackProps {
  readonly claveKms: kms.IKey;
  readonly tablaRegistro: dynamodb.ITable;
  readonly parametroParada: ssm.IStringParameter;
  readonly funcionesBedrock: readonly lambda.IFunction[];
  readonly fnConvocarSenado: lambda.IFunction;
}

/**
 * Pila Gasto (`CuriaGasto`, `curia-gasto`):
 * Freno automático ante excesos de gasto o bucle de llamadas:
 * - Tema SNS `curia-avisos-gasto` cifrado con KMS (solo `budgets.amazonaws.com` con `aws:SourceAccount`).
 * - Sin Budget: el tope de dinero es `curia-80`, creado a mano (curia-cfn-exec prohíbe a CloudFormation crear presupuestos).
 * - Lambda `curia-freno-gasto` (rol importado `curia-run-freno`), que fija `/curia/parada` = "1" al 85 % o ALARM.
 * - Alarmas CloudWatch sobre errores de Lambdas Bedrock e invocaciones de `convocar_senado` cada 5 min.
 */
export class GastoStack extends cdk.Stack {
  public readonly temaAvisos: sns.Topic;
  public readonly temaParada: sns.Topic;
  public readonly fnFrenoGasto: NodejsFunction;
  public readonly alarmaErroresBedrock: cloudwatch.Alarm;
  public readonly alarmaInvocacionesSenado: cloudwatch.Alarm;

  constructor(scope: Construct, id: string, props: GastoStackProps) {
    super(scope, id, props);

    // 1. Tema SNS cifrado con KMS; política estricta contra confused deputy (solo budgets.amazonaws.com + SourceAccount)
    this.temaAvisos = new sns.Topic(this, 'TemaAvisosGasto', {
      topicName: 'curia-avisos-gasto',
      masterKey: props.claveKms,
      enforceSSL: true,
    });

    this.temaAvisos.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'PermitirPublicacionSoloBudgetsCuenta',
        effect: iam.Effect.ALLOW,
        principals: [new iam.ServicePrincipal('budgets.amazonaws.com')],
        actions: ['sns:Publish'],
        resources: [this.temaAvisos.topicArn],
        conditions: {
          StringEquals: {
            'aws:SourceAccount': cdk.Aws.ACCOUNT_ID,
          },
        },
      }),
    );

    // 1b. Tema SNS de PARADA (solo el aviso del 85 % y las alarmas): cualquier mensaje que llegue aquí frena.
    //     Los avisos del 50 y el 80 % van al tema de avisos y no activan ninguna Lambda.
    this.temaParada = new sns.Topic(this, 'TemaParadaGasto', {
      topicName: 'curia-parada-gasto',
      masterKey: props.claveKms,
      enforceSSL: true,
    });
    this.temaParada.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'PermitirPublicacionSoloBudgetsCuenta',
        effect: iam.Effect.ALLOW,
        principals: [new iam.ServicePrincipal('budgets.amazonaws.com')],
        actions: ['sns:Publish'],
        resources: [this.temaParada.topicArn],
        conditions: { StringEquals: { 'aws:SourceAccount': cdk.Aws.ACCOUNT_ID } },
      }),
    );

    // 2. Sin Budget en la pila: curia-cfn-exec prohíbe budgets:ModifyBudget a CloudFormation (control de la persona
    //    operadora). El tope de dinero es el presupuesto `curia-80` creado a mano con su acción de bloqueo; este tema de
    //    parada solo lo activan las alarmas de errores y de llamadas al Senado.

    // 3. Rol importado `curia-run-freno` (creado previamente por la persona operadora con curia-limite y sin permisos iniciales)
    const rolFreno = iam.Role.fromRoleName(this, 'RolFreno', 'curia-run-freno', {
      mutable: true,
    });

    const logFreno = new logs.LogGroup(this, 'LogFrenoGasto', {
      logGroupName: '/aws/lambda/curia-freno-gasto',
      encryptionKey: props.claveKms,
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    this.fnFrenoGasto = new NodejsFunction(this, 'FnFrenoGasto', {
      functionName: 'curia-freno-gasto',
      entry: path.join(__dirname, '..', 'lambda', 'freno-gasto', 'index.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(10),
      reservedConcurrentExecutions: concurrenciaConfig.frenoGasto,
      tracing: lambda.Tracing.ACTIVE,
      role: rolFreno,
      logGroup: logFreno,
      environment: {
        PARAMETRO_PARADA: props.parametroParada.parameterName,
        TABLA_REGISTRO: props.tablaRegistro.tableName,
        UMBRAL_ACTIVACION_PCT: String(gastoConfig.umbralActivacionFrenoPct),
      },
      bundling: {
        minify: true,
        externalModules: ['@aws-sdk/*'],
      },
    });

    rolFreno.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'ActivarFrenoParadaSsm',
        actions: ['ssm:PutParameter'],
        resources: [props.parametroParada.parameterArn],
      }),
    );
    rolFreno.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'RegistrarActivacionFreno',
        actions: ['dynamodb:PutItem'],
        resources: [props.tablaRegistro.tableArn],
      }),
    );
    rolFreno.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'KmsFrenoGasto',
        actions: ['kms:GenerateDataKey', 'kms:Decrypt'],
        resources: [props.claveKms.keyArn],
      }),
    );
    rolFreno.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'LogsFrenoGasto',
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [`${logFreno.logGroupArn}:*`],
      }),
    );
    rolFreno.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'XrayFrenoGasto',
        // PutTraceSegments/PutTelemetryRecords de X-Ray no admiten ARN de recurso específico en IAM
        actions: ['xray:PutTraceSegments', 'xray:PutTelemetryRecords'],
        resources: ['*'],
      }),
    );

    this.temaParada.addSubscription(new snsSubs.LambdaSubscription(this.fnFrenoGasto));

    // 4. Alarmas CloudWatch: errores de Lambdas Bedrock e invocaciones de convocar_senado > N cada 5 min
    const metricaErroresBedrock: cloudwatch.IMetric =
      props.funcionesBedrock.length === 1
        ? props.funcionesBedrock[0].metricErrors({
            period: cdk.Duration.minutes(5),
            statistic: 'Sum',
          })
        : new cloudwatch.MathExpression({
            expression: props.funcionesBedrock.map((_, idx) => `e${idx}`).join(' + '),
            usingMetrics: Object.fromEntries(
              props.funcionesBedrock.map((fn, idx) => [
                `e${idx}`,
                fn.metricErrors({ period: cdk.Duration.minutes(5), statistic: 'Sum' }),
              ]),
            ),
            period: cdk.Duration.minutes(5),
          });

    this.alarmaErroresBedrock = new cloudwatch.Alarm(this, 'AlarmaErroresBedrock', {
      alarmName: 'curia-errores-bedrock',
      alarmDescription: 'Dispara el freno automático si las Lambdas de Bedrock acumulan errores cada 5 minutos.',
      metric: metricaErroresBedrock,
      threshold: gastoConfig.maxErroresBedrock5Min,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    this.alarmaErroresBedrock.addAlarmAction(new cwActions.SnsAction(this.temaParada));

    this.alarmaInvocacionesSenado = new cloudwatch.Alarm(this, 'AlarmaInvocacionesSenado', {
      alarmName: 'curia-invocaciones-senado',
      alarmDescription:
        'Dispara el freno automático si convocar_senado supera el tope configurable de invocaciones cada 5 minutos.',
      metric: props.fnConvocarSenado.metricInvocations({
        period: cdk.Duration.minutes(5),
        statistic: 'Sum',
      }),
      threshold: gastoConfig.maxInvocacionesSenado5Min,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    this.alarmaInvocacionesSenado.addAlarmAction(new cwActions.SnsAction(this.temaParada));

    // Supresiones cdk-nag documentadas
    NagSuppressions.addResourceSuppressions(
      rolFreno,
      [
        {
          id: 'AwsSolutions-IAM5',
          reason:
            'Solo contiene comodines imprescindibles: Resource "*" para xray:PutTraceSegments/PutTelemetryRecords (exigido por AWS X-Ray con tracing ACTIVE) y "<logGroupArn>:*" para streams dentro de /aws/lambda/curia-freno-gasto; ssm:PutParameter y dynamodb:PutItem están acotados sin comodines al ARN exacto de /curia/parada y curia-registro.',
        },
      ],
      true,
    );

    NagSuppressions.addResourceSuppressions(this.fnFrenoGasto, [
      {
        id: 'AwsSolutions-L1',
        reason:
          'El requisito §4 fija explícitamente el runtime Node.js 22 LTS (nodejs22.x, ARM64) en las herramientas Lambda para coherencia con @types/node 22 y el entorno de evaluación dla demo; pendiente de migrar a nodejs24.x cuando se actualice la especificación.',
      },
    ]);
  }
}
