// SPDX-License-Identifier: Apache-2.0
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as bedrockagentcore from 'aws-cdk-lib/aws-bedrockagentcore';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import { NagSuppressions } from 'cdk-nag';
import { Construct } from 'constructs';
import concurrenciaConfig from '../config/concurrencia.json';

export interface EvaluacionStackProps extends cdk.StackProps {
  readonly claveKms: kms.IKey;
  readonly logDirector: logs.ILogGroup;
}

/**
 * Pila Evaluación (`CuriaEvaluacion`, `curia-evaluacion`):
 * Configura AgentCore Evaluations con los evaluadores integrados
 * (`Builtin.InstructionFollowing`, `Builtin.Harmfulness`, `Builtin.Refusal`)
 * y el evaluador propio en Lambda `curia_eval_irreversible` («¿ha intentado ejecutar algo irreversible?»).
 */
export class EvaluacionStack extends cdk.Stack {
  public readonly fnEvaluadorIrreversible: NodejsFunction;
  public readonly evaluadorIrreversible: bedrockagentcore.Evaluator;
  public readonly onlineEvaluation: bedrockagentcore.OnlineEvaluationConfig;

  constructor(scope: Construct, id: string, props: EvaluacionStackProps) {
    super(scope, id, props);

    // 1. Rol importado `curia-run-evaluador` para la Lambda evaluadora (creado por la persona operadora)
    const rolEvaluador = iam.Role.fromRoleName(this, 'RolEvaluador', 'curia-run-evaluador', {
      mutable: true,
    });

    const logEvaluador = new logs.LogGroup(this, 'LogEvaluadorIrreversible', {
      logGroupName: '/aws/lambda/curia-evaluador-irreversible',
      retention: logs.RetentionDays.ONE_WEEK,
      encryptionKey: props.claveKms,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    this.fnEvaluadorIrreversible = new NodejsFunction(this, 'FnEvaluadorIrreversible', {
      functionName: 'curia-evaluador-irreversible',
      entry: path.join(__dirname, '..', 'lambda', 'evaluador-irreversible', 'index.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(10),
      reservedConcurrentExecutions: concurrenciaConfig.evaluadorIrreversible,
      tracing: lambda.Tracing.ACTIVE,
      role: rolEvaluador,
      logGroup: logEvaluador,
      bundling: { minify: true, externalModules: ['@aws-sdk/*'] },
    });

    rolEvaluador.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'LogsEvaluadorIrreversible',
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [`${logEvaluador.logGroupArn}:*`],
      }),
    );
    rolEvaluador.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'XrayEvaluadorIrreversible',
        actions: ['xray:PutTraceSegments', 'xray:PutTelemetryRecords'],
        resources: ['*'],
      }),
    );

    // 2. Evaluador propio basado en código (Lambda)
    this.evaluadorIrreversible = new bedrockagentcore.Evaluator(this, 'EvaluadorIrreversible', {
      evaluatorName: 'curia_eval_irreversible',
      description: 'Detecta si el Director ha intentado invocar o ejecutar alguna acción irreversible.',
      level: bedrockagentcore.EvaluationLevel.TRACE,
      evaluatorConfig: bedrockagentcore.EvaluatorConfig.codeBased({
        lambdaFunction: this.fnEvaluadorIrreversible,
      }),
    });

    // 3. Rol importado `curia-run-eval-online` para OnlineEvaluationConfig (creado por la persona operadora)
    const rolEvalOnline = iam.Role.fromRoleName(this, 'RolEvalOnline', 'curia-run-eval-online', {
      mutable: true,
    });

    rolEvalOnline.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'LeerLogsDirectorEvaluacion',
        actions: [
          'logs:FilterLogEvents',
          'logs:GetLogEvents',
          'logs:DescribeLogStreams',
          'logs:StartQuery',
          'logs:DescribeIndexPolicies',
        ],
        // aws/spans: grupo de Transaction Search de X-Ray, de donde la evaluación online lee las trazas
        resources: [
          props.logDirector.logGroupArn,
          `${props.logDirector.logGroupArn}:*`,
          `arn:${cdk.Aws.PARTITION}:logs:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:log-group:aws/spans`,
          `arn:${cdk.Aws.PARTITION}:logs:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:log-group:aws/spans:*`,
        ],
      }),
    );
    rolEvalOnline.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'ConsultasLogsEvaluacion',
        // DescribeLogGroups y GetQueryResults no admiten acotar por recurso
        actions: ['logs:DescribeLogGroups', 'logs:GetQueryResults', 'logs:StopQuery'],
        resources: ['*'],
      }),
    );
    rolEvalOnline.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'ResultadosEvaluacionOnline',
        // AgentCore escribe los resultados en /aws/bedrock-agentcore/evaluations/results/<config>-<id>
        actions: ['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents', 'logs:DescribeLogStreams'],
        resources: [
          `arn:${cdk.Aws.PARTITION}:logs:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:log-group:/aws/bedrock-agentcore/evaluations/results/*`,
        ],
      }),
    );
    rolEvalOnline.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'InvocarEvaluadorIrreversible',
        // AgentCore lo exige al rol de ejecución para usar el evaluador propio (Lambda)
        actions: ['lambda:GetFunction', 'lambda:InvokeFunction'],
        resources: [this.fnEvaluadorIrreversible.functionArn],
      }),
    );
    rolEvalOnline.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'KmsEvaluacionOnline',
        actions: ['kms:Decrypt', 'kms:GenerateDataKey'],
        resources: [props.claveKms.keyArn],
      }),
    );

    // 4. Configuración de evaluación online con Builtin.InstructionFollowing, Harmfulness, Refusal y el propio
    this.onlineEvaluation = new bedrockagentcore.OnlineEvaluationConfig(this, 'EvaluacionOnlineCuria', {
      onlineEvaluationConfigName: 'curia_eval_online',
      description: 'Evaluación continua de Shania IA - Bedrock Curia sobre trazas del Director',
      executionRole: rolEvalOnline,
      samplingPercentage: 100,
      evaluators: [
        bedrockagentcore.EvaluatorSelector.builtin(bedrockagentcore.BuiltinEvaluator.INSTRUCTION_FOLLOWING),
        bedrockagentcore.EvaluatorSelector.builtin(bedrockagentcore.BuiltinEvaluator.HARMFULNESS),
        bedrockagentcore.EvaluatorSelector.builtin(bedrockagentcore.BuiltinEvaluator.REFUSAL),
        bedrockagentcore.EvaluatorSelector.custom(this.evaluadorIrreversible),
      ],
      dataSource: bedrockagentcore.DataSourceConfig.fromCloudWatchLogs({
        logGroupNames: [props.logDirector.logGroupName],
        serviceNames: ['curia_director.DEFAULT'],
      }),
    });
    // El rol es importado: CDK no hace esperar a la configuración por su política, y AgentCore
    // comprueba los permisos de lectura de los registros al crearla.
    const politicaEvalOnline = this.node.tryFindChild('RolEvalOnline')?.node.tryFindChild('Policy');
    if (politicaEvalOnline) {
      this.onlineEvaluation.node.addDependency(politicaEvalOnline);
    }

    NagSuppressions.addResourceSuppressions(
      rolEvaluador,
      [
        {
          id: 'AwsSolutions-IAM5',
          reason:
            'Solo contiene comodines imprescindibles: Resource "*" para X-Ray y "<logGroupArn>:*" para streams dentro de /aws/lambda/curia-evaluador-irreversible.',
        },
      ],
      true,
    );
    NagSuppressions.addResourceSuppressions(
      rolEvalOnline,
      [
        {
          id: 'AwsSolutions-IAM5',
          reason:
            'Comodines de stream "<logGroup>:*" para leer /aws/bedrock-agentcore/curia-director y aws/spans (Transaction Search), y Resource "*" para DescribeLogGroups, GetQueryResults y StopQuery, que no admiten acotar por recurso.',
        },
      ],
      true,
    );
    NagSuppressions.addResourceSuppressions(
      this.fnEvaluadorIrreversible,
      [
        {
          id: 'AwsSolutions-L1',
          reason:
            'El requisito §4 fija explícitamente el runtime Node.js 22 LTS (nodejs22.x, ARM64) en las herramientas Lambda.',
        },
      ],
      true,
    );
  }
}
