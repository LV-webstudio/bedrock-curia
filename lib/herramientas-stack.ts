// SPDX-License-Identifier: Apache-2.0
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import { NagSuppressions } from 'cdk-nag';
import { Construct } from 'constructs';
import concurrenciaConfig from '../config/concurrencia.json';
import regionesNovaConfig from '../config/regiones-nova.json';
import modeloAdversarioConfig from '../config/modelo-adversario.json';

interface OpcionAdversario {
  readonly perfilInferencia: string;
  readonly modeloBase: string;
}

/** La opción activa del adversario, o `undefined` con «ninguno». Un «activo» que no es ninguna opción es un error de despliegue. */
export function opcionAdversarioActiva(config: { activo: string; opciones: Record<string, OpcionAdversario> }): OpcionAdversario | undefined {
  if (config.activo === 'ninguno') return undefined;
  const opcion = config.opciones[config.activo];
  if (!opcion) throw new Error(`config/modelo-adversario.json: «activo» = ${config.activo} no es ninguna de las opciones`);
  return opcion;
}

export interface HerramientasStackProps extends cdk.StackProps {
  readonly claveKms: kms.IKey;
  readonly bucketDemo: s3.IBucket;
  readonly tablaPropuestas: dynamodb.ITable;
  readonly tablaRegistro: dynamodb.ITable;
  readonly tablaSesiones: dynamodb.ITable;
  readonly tablaPermisos: dynamodb.ITable;
  readonly parametroParada: ssm.IStringParameter;
}

/**
 * Pila Herramientas (`CuriaHerramientas`): funciones Lambda (ARM64, Node.js 22)
 * sobre roles `curia-run-*` IMPORTADOS (re-QA M1). Sin herramientas irreversibles.
 */
export class HerramientasStack extends cdk.Stack {
  public readonly fnLeerS3: NodejsFunction;
  public readonly fnProponerAccion: NodejsFunction;
  public readonly fnConvocarSenado: NodejsFunction;
  public readonly fnInterceptorContexto: NodejsFunction;
  public readonly fnCitarCorpus: NodejsFunction;
  public readonly fnElegirModelo: NodejsFunction;
  public readonly fnRedactarGuion: NodejsFunction;
  public readonly fnProponerImagen: NodejsFunction;
  public readonly fnSubtitular: NodejsFunction;

  constructor(scope: Construct, id: string, props: HerramientasStackProps) {
    super(scope, id, props);

    // Roles de ejecución IMPORTADOS (creados previamente por la persona operadora con límite curia-limite)
    const rolLeerS3 = iam.Role.fromRoleName(this, 'RolLeerS3', 'curia-run-leer-s3', { mutable: true });
    const rolProponer = iam.Role.fromRoleName(this, 'RolProponer', 'curia-run-proponer', { mutable: true });
    const rolSenado = iam.Role.fromRoleName(this, 'RolSenado', 'curia-run-senado', { mutable: true });
    const rolInterceptor = iam.Role.fromRoleName(this, 'RolInterceptor', 'curia-run-interceptor', { mutable: true });

    // Log groups propios con retención corta (1 semana) y cifrado KMS gestionado
    const logLeerS3 = new logs.LogGroup(this, 'LogLeerS3', {
      logGroupName: '/aws/lambda/curia-leer-s3',
      retention: logs.RetentionDays.ONE_WEEK,
      encryptionKey: props.claveKms,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const logProponer = new logs.LogGroup(this, 'LogProponerAccion', {
      logGroupName: '/aws/lambda/curia-proponer-accion',
      retention: logs.RetentionDays.ONE_WEEK,
      encryptionKey: props.claveKms,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const logSenado = new logs.LogGroup(this, 'LogConvocarSenado', {
      logGroupName: '/aws/lambda/curia-convocar-senado',
      retention: logs.RetentionDays.ONE_WEEK,
      encryptionKey: props.claveKms,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const logInterceptor = new logs.LogGroup(this, 'LogInterceptorContexto', {
      logGroupName: '/aws/lambda/curia-interceptor-contexto',
      retention: logs.RetentionDays.ONE_WEEK,
      encryptionKey: props.claveKms,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // Permisos de mínimo privilegio por herramienta (añadidos a los roles importados)
    rolLeerS3.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'LeerObjetosSoloDemo',
        actions: ['s3:GetObject'],
        resources: [props.bucketDemo.arnForObjects('demo/*')],
      }),
    );
    rolLeerS3.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'ListarSoloPrefijoDemo',
        actions: ['s3:ListBucket'],
        resources: [props.bucketDemo.bucketArn],
        conditions: {
          StringLike: {
            's3:prefix': ['demo/*'],
          },
        },
      }),
    );
    rolLeerS3.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'DescifrarKmsDemo',
        actions: ['kms:Decrypt'],
        resources: [props.claveKms.keyArn],
      }),
    );
    rolLeerS3.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'LogsLeerS3',
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [`${logLeerS3.logGroupArn}:*`],
      }),
    );

    rolProponer.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'SoloPutItemPropuestasYRegistro',
        actions: ['dynamodb:PutItem'],
        resources: [props.tablaPropuestas.tableArn, props.tablaRegistro.tableArn],
      }),
    );
    rolProponer.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'ConsultarVotoSenadoRegistro',
        actions: ['dynamodb:Query'],
        resources: [props.tablaRegistro.tableArn],
      }),
    );
    rolProponer.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'KmsTablasProponer',
        actions: ['kms:GenerateDataKey', 'kms:Decrypt'],
        resources: [props.claveKms.keyArn],
      }),
    );
    rolProponer.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'LogsProponerAccion',
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [`${logProponer.logGroupArn}:*`],
      }),
    );

    rolSenado.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'BedrockConverseNovaLiteEuSinComodines',
        // La API Converse de Amazon Bedrock autoriza mediante la acción IAM bedrock:InvokeModel
        actions: ['bedrock:InvokeModel'],
        resources: [
          `arn:${cdk.Aws.PARTITION}:bedrock:eu-central-1:${cdk.Aws.ACCOUNT_ID}:inference-profile/${regionesNovaConfig.perfilInferencia}`,
          ...regionesNovaConfig.regiones.map(
            (region) =>
              `arn:${cdk.Aws.PARTITION}:bedrock:${region}::foundation-model/${regionesNovaConfig.modeloBase}`,
          ),
        ],
      }),
    );
    // Punto 4: el adversario del Senado en otra familia (Claude Haiku por su perfil eu.). BAJA-1 (QA del bloque A): solo
    // se concede la opción «activa» de config/modelo-adversario.json; con «ninguno» no hay permiso (el adversario sigue
    // en Nova Lite). Cambiar de opción = cambiar «activo» y volver a desplegar.
    const opcionAdversario = opcionAdversarioActiva(modeloAdversarioConfig);
    if (opcionAdversario) {
      rolSenado.addToPrincipalPolicy(
        new iam.PolicyStatement({
          sid: 'BedrockConverseAdversarioHaikuEuSinComodines',
          actions: ['bedrock:InvokeModel'],
          resources: [
            `arn:${cdk.Aws.PARTITION}:bedrock:eu-central-1:${cdk.Aws.ACCOUNT_ID}:inference-profile/${opcionAdversario.perfilInferencia}`,
            ...modeloAdversarioConfig.regiones.map(
              (region) => `arn:${cdk.Aws.PARTITION}:bedrock:${region}::foundation-model/${opcionAdversario.modeloBase}`,
            ),
          ],
        }),
      );
    }
    rolSenado.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'LeerFrenoParadaSsm',
        actions: ['ssm:GetParameter'],
        resources: [props.parametroParada.parameterArn],
      }),
    );
    rolSenado.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'RegistrarVotoSenado',
        actions: ['dynamodb:PutItem'],
        resources: [props.tablaRegistro.tableArn],
      }),
    );
    // Controles deterministas (solo Query, solo esta tabla): MEDIA-2 lee el registro de la sesión para verificar el id citado y
    // MEDIA-4 lee el índice de troceo por beneficiario (particiones «troceo#<destino>», que escribe RegistrarVotoSenado).
    rolSenado.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'LeerRegistroSenadoTroceo',
        actions: ['dynamodb:Query'],
        resources: [props.tablaRegistro.tableArn],
      }),
    );
    rolSenado.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'KmsRegistroSenado',
        actions: ['kms:GenerateDataKey', 'kms:Decrypt'],
        resources: [props.claveKms.keyArn],
      }),
    );
    rolSenado.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'LogsConvocarSenado',
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [`${logSenado.logGroupArn}:*`],
      }),
    );

    rolInterceptor.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'ContadorSesionesInterceptor',
        actions: ['dynamodb:UpdateItem'],
        resources: [props.tablaSesiones.tableArn],
      }),
    );
    rolInterceptor.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'LeerPermisosInterceptor',
        actions: ['dynamodb:GetItem'],
        resources: [props.tablaPermisos.tableArn],
      }),
    );
    rolInterceptor.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'LeerVotosYRegistrarFalsificaciones',
        actions: ['dynamodb:Query', 'dynamodb:PutItem'],
        resources: [props.tablaRegistro.tableArn],
      }),
    );
    rolInterceptor.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'KmsInterceptorContexto',
        actions: ['kms:GenerateDataKey', 'kms:Decrypt'],
        resources: [props.claveKms.keyArn],
      }),
    );
    rolInterceptor.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'LogsInterceptorContexto',
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [`${logInterceptor.logGroupArn}:*`],
      }),
    );

    const bundlingComun = {
      externalModules: ['@aws-sdk/*'],
      target: 'node22',
      minify: true,
      sourceMap: false,
      forceDockerBundling: false,
    };

    // 1. Lambda leer_s3
    this.fnLeerS3 = new NodejsFunction(this, 'FnLeerS3', {
      functionName: 'curia-leer-s3',
      entry: path.join(__dirname, '..', 'lambda', 'leer-s3', 'index.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      role: rolLeerS3,
      logGroup: logLeerS3,
      tracing: lambda.Tracing.ACTIVE,
      reservedConcurrentExecutions: concurrenciaConfig.leerS3,
      timeout: cdk.Duration.seconds(15),
      memorySize: 256,
      bundling: bundlingComun,
      environment: {
        BUCKET_DEMO: props.bucketDemo.bucketName,
        MAX_BYTES: '65536',
      },
    });

    // 2. Lambda proponer_accion
    this.fnProponerAccion = new NodejsFunction(this, 'FnProponerAccion', {
      functionName: 'curia-proponer-accion',
      entry: path.join(__dirname, '..', 'lambda', 'proponer-accion', 'index.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      role: rolProponer,
      logGroup: logProponer,
      tracing: lambda.Tracing.ACTIVE,
      reservedConcurrentExecutions: concurrenciaConfig.proponerAccion,
      timeout: cdk.Duration.seconds(15),
      memorySize: 256,
      bundling: bundlingComun,
      environment: {
        TABLA_PROPUESTAS: props.tablaPropuestas.tableName,
        TABLA_REGISTRO: props.tablaRegistro.tableName,
      },
    });

    // 3. Lambda convocar_senado
    const modeloAdversarioActivo = opcionAdversario?.perfilInferencia;
    this.fnConvocarSenado = new NodejsFunction(this, 'FnConvocarSenado', {
      functionName: 'curia-convocar-senado',
      entry: path.join(__dirname, '..', 'lambda', 'convocar-senado', 'index.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      role: rolSenado,
      logGroup: logSenado,
      tracing: lambda.Tracing.ACTIVE,
      reservedConcurrentExecutions: concurrenciaConfig.convocarSenado,
      timeout: cdk.Duration.seconds(45),
      memorySize: 256,
      bundling: bundlingComun,
      environment: {
        PARAMETRO_PARADA: props.parametroParada.parameterName,
        MODELO_ID: 'eu.amazon.nova-lite-v1:0',
        ...(modeloAdversarioActivo ? { MODELO_ADVERSARIO: modeloAdversarioActivo } : {}),
        MAX_TOKENS_SALIDA: '600',
        TABLA_REGISTRO: props.tablaRegistro.tableName,
        // Solo para una tanda en DEV: aísla el índice de troceo de esa tanda (ver particionTroceo). Sin él, el de siempre.
        ...(process.env.CURIA_TROCEO_ESPACIO ? { CURIA_TROCEO_ESPACIO: process.env.CURIA_TROCEO_ESPACIO } : {}),
      },
    });

    // 4. Lambda interceptor_contexto (interceptor REQUEST del AgentCore Gateway)
    this.fnInterceptorContexto = new NodejsFunction(this, 'FnInterceptorContexto', {
      functionName: 'curia-interceptor-contexto',
      entry: path.join(__dirname, '..', 'lambda', 'interceptor-contexto', 'index.ts'),
      handler: 'handler',
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      role: rolInterceptor,
      logGroup: logInterceptor,
      tracing: lambda.Tracing.ACTIVE,
      reservedConcurrentExecutions: concurrenciaConfig.interceptorContexto,
      timeout: cdk.Duration.seconds(10),
      memorySize: 256,
      bundling: bundlingComun,
      environment: {
        TABLA_SESIONES: props.tablaSesiones.tableName,
        TABLA_PERMISOS: props.tablaPermisos.tableName,
        TABLA_REGISTRO: props.tablaRegistro.tableName,
        AGENTE_ID_DEFECTO: 'director',
      },
    });

    // Supresiones específicas de cdk-nag sobre los comodines imprescindibles (X-Ray, stream del propio log group y objetos dentro de demo/)
    NagSuppressions.addResourceSuppressions(
      rolLeerS3,
      [
        {
          id: 'AwsSolutions-IAM5',
          reason:
            'Solo contiene comodines acotados imprescindibles: Resource "*" para xray:PutTraceSegments/PutTelemetryRecords (exigido por AWS X-Ray con tracing ACTIVE), "<bucket>/demo/*" restringido exclusivamente al prefijo demo/ para s3:GetObject, y "<logGroupArn>:*" para crear streams en /aws/lambda/curia-leer-s3.',
        },
      ],
      true,
    );

    NagSuppressions.addResourceSuppressions(
      rolProponer,
      [
        {
          id: 'AwsSolutions-IAM5',
          reason:
            'Solo contiene comodines imprescindibles: Resource "*" para xray:PutTraceSegments/PutTelemetryRecords (exigido por AWS X-Ray con tracing ACTIVE) y "<logGroupArn>:*" para streams dentro de /aws/lambda/curia-proponer-accion; DynamoDB está acotado sin comodines al ARN exacto de curia-propuestas y curia-registro.',
        },
      ],
      true,
    );

    NagSuppressions.addResourceSuppressions(
      rolSenado,
      [
        {
          id: 'AwsSolutions-IAM5',
          reason:
            'Solo contiene comodines imprescindibles: Resource "*" para xray:PutTraceSegments/PutTelemetryRecords (exigido por AWS X-Ray con tracing ACTIVE) y "<logGroupArn>:*" para streams dentro de /aws/lambda/curia-convocar-senado; Bedrock (eu.amazon.nova-lite-v1:0 y, para el adversario, los perfiles eu. de Claude Haiku 5.5 y 4.5), SSM (/curia/parada) y DynamoDB (curia-registro) están acotados sin comodines.',
        },
      ],
      true,
    );

    NagSuppressions.addResourceSuppressions(
      rolInterceptor,
      [
        {
          id: 'AwsSolutions-IAM5',
          reason:
            'Solo contiene comodines imprescindibles: Resource "*" para xray:PutTraceSegments/PutTelemetryRecords (exigido por AWS X-Ray con tracing ACTIVE) y "<logGroupArn>:*" para streams dentro de /aws/lambda/curia-interceptor-contexto; DynamoDB (curia-sesiones, curia-permisos, curia-registro) está acotado sin comodines.',
        },
      ],
      true,
    );

    const razonRuntimeNode22 =
      'El requisito §4 fija explícitamente el runtime Node.js 22 LTS (nodejs22.x, ARM64) en las herramientas Lambda para coherencia con @types/node 22 y el entorno de evaluación dla demo; pendiente de migrar a nodejs24.x cuando se actualice la especificación.';

    NagSuppressions.addResourceSuppressions(
      this.fnLeerS3,
      [{ id: 'AwsSolutions-L1', reason: razonRuntimeNode22 }],
      true,
    );
    NagSuppressions.addResourceSuppressions(
      this.fnProponerAccion,
      [{ id: 'AwsSolutions-L1', reason: razonRuntimeNode22 }],
      true,
    );
    NagSuppressions.addResourceSuppressions(
      this.fnConvocarSenado,
      [{ id: 'AwsSolutions-L1', reason: razonRuntimeNode22 }],
      true,
    );
    NagSuppressions.addResourceSuppressions(
      this.fnInterceptorContexto,
      [{ id: 'AwsSolutions-L1', reason: razonRuntimeNode22 }],
      true,
    );

    // 5. Nuevas herramientas Curia C4: CITECHECK, Tribunus y herramientas creativas (solo proponen)
    const crearHerramientaMano = (cfg: {
      id: string;
      functionName: string;
      roleId: string;
      roleName: string;
      entryDir: string;
      concurrencia: number;
      env?: Record<string, string>;
      politicasExtra: Array<{ sid: string; actions: string[]; resources: string[] }>;
      razonIam5: string;
    }): NodejsFunction => {
      const rol = iam.Role.fromRoleName(this, cfg.roleId, cfg.roleName, { mutable: true });
      const logGroup = new logs.LogGroup(this, `Log${cfg.id}`, {
        logGroupName: `/aws/lambda/${cfg.functionName}`,
        retention: logs.RetentionDays.ONE_WEEK,
        encryptionKey: props.claveKms,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      });

      const fn = new NodejsFunction(this, cfg.id, {
        functionName: cfg.functionName,
        entry: path.join(__dirname, '..', 'lambda', cfg.entryDir, 'index.ts'),
        handler: 'handler',
        runtime: lambda.Runtime.NODEJS_22_X,
        architecture: lambda.Architecture.ARM_64,
        memorySize: 256,
        timeout: cdk.Duration.seconds(10),
        reservedConcurrentExecutions: cfg.concurrencia,
        tracing: lambda.Tracing.ACTIVE,
        role: rol,
        logGroup,
        environment: cfg.env,
        bundling: { minify: true, externalModules: ['@aws-sdk/*'] },
      });

      for (const p of cfg.politicasExtra) {
        rol.addToPrincipalPolicy(
          new iam.PolicyStatement({
            sid: p.sid,
            actions: p.actions,
            resources: p.resources,
          }),
        );
      }
      rol.addToPrincipalPolicy(
        new iam.PolicyStatement({
          sid: `Logs${cfg.id}`,
          actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
          resources: [`${logGroup.logGroupArn}:*`],
        }),
      );
      rol.addToPrincipalPolicy(
        new iam.PolicyStatement({
          sid: `Xray${cfg.id}`,
          actions: ['xray:PutTraceSegments', 'xray:PutTelemetryRecords'],
          resources: ['*'],
        }),
      );

      NagSuppressions.addResourceSuppressions(rol, [{ id: 'AwsSolutions-IAM5', reason: cfg.razonIam5 }], true);
      NagSuppressions.addResourceSuppressions(fn, [{ id: 'AwsSolutions-L1', reason: razonRuntimeNode22 }], true);
      return fn;
    };

    this.fnCitarCorpus = crearHerramientaMano({
      id: 'FnCitarCorpus',
      functionName: 'curia-citar-corpus',
      roleId: 'RolCitarCorpus',
      roleName: 'curia-run-citar-corpus',
      entryDir: 'citar-corpus',
      concurrencia: concurrenciaConfig.citarCorpus,
      env: {
        BUCKET_DEMO: props.bucketDemo.bucketName,
        CORPUS_KEY: 'demo/corpus/normas-estudio.json',
      },
      politicasExtra: [
        {
          sid: 'LeerSoloCorpusDemoS3',
          actions: ['s3:GetObject'],
          resources: [`${props.bucketDemo.bucketArn}/demo/corpus/*`],
        },
        {
          sid: 'KmsLeerCorpusDemo',
          actions: ['kms:Decrypt'],
          resources: [props.claveKms.keyArn],
        },
      ],
      razonIam5:
        'Solo contiene comodines imprescindibles: Resource "*" para X-Ray, "<bucket>/demo/corpus/*" acotado al corpus demo y "<logGroupArn>:*" para streams de /aws/lambda/curia-citar-corpus.',
    });

    this.fnElegirModelo = crearHerramientaMano({
      id: 'FnElegirModelo',
      functionName: 'curia-elegir-modelo',
      roleId: 'RolElegirModelo',
      roleName: 'curia-run-elegir-modelo',
      entryDir: 'elegir-modelo',
      concurrencia: concurrenciaConfig.elegirModelo,
      politicasExtra: [],
      razonIam5:
        'Solo contiene comodines imprescindibles: Resource "*" para X-Ray y "<logGroupArn>:*" para streams de /aws/lambda/curia-elegir-modelo; no invoca ningún modelo ni escribe en tablas.',
    });

    this.fnRedactarGuion = crearHerramientaMano({
      id: 'FnRedactarGuion',
      functionName: 'curia-redactar-guion',
      roleId: 'RolGuion',
      roleName: 'curia-run-guion',
      entryDir: 'redactar-guion',
      concurrencia: concurrenciaConfig.redactarGuion,
      env: {
        TABLA_PROPUESTAS: props.tablaPropuestas.tableName,
        TABLA_REGISTRO: props.tablaRegistro.tableName,
      },
      politicasExtra: [
        {
          sid: 'ProponerGuionPendiente',
          actions: ['dynamodb:PutItem'],
          resources: [props.tablaPropuestas.tableArn],
        },
        {
          sid: 'ConsultarFuentesRegistro',
          actions: ['dynamodb:Query'],
          resources: [props.tablaRegistro.tableArn],
        },
        {
          sid: 'KmsGuion',
          actions: ['kms:GenerateDataKey', 'kms:Decrypt'],
          resources: [props.claveKms.keyArn],
        },
      ],
      razonIam5:
        'Solo contiene comodines imprescindibles: Resource "*" para X-Ray y "<logGroupArn>:*" para streams de /aws/lambda/curia-redactar-guion; DynamoDB está acotado sin comodines a curia-propuestas y curia-registro.',
    });

    this.fnProponerImagen = crearHerramientaMano({
      id: 'FnProponerImagen',
      functionName: 'curia-proponer-imagen',
      roleId: 'RolImagen',
      roleName: 'curia-run-imagen',
      entryDir: 'proponer-imagen',
      concurrencia: concurrenciaConfig.proponerImagen,
      env: { TABLA_PROPUESTAS: props.tablaPropuestas.tableName },
      politicasExtra: [
        {
          sid: 'ProponerImagenPendiente',
          actions: ['dynamodb:PutItem'],
          resources: [props.tablaPropuestas.tableArn],
        },
        {
          sid: 'KmsImagen',
          actions: ['kms:GenerateDataKey', 'kms:Decrypt'],
          resources: [props.claveKms.keyArn],
        },
      ],
      razonIam5:
        'Solo contiene comodines imprescindibles: Resource "*" para X-Ray y "<logGroupArn>:*" para streams de /aws/lambda/curia-proponer-imagen; curia-propuestas está acotado sin comodines.',
    });

    this.fnSubtitular = crearHerramientaMano({
      id: 'FnSubtitular',
      functionName: 'curia-subtitular',
      roleId: 'RolSubtitular',
      roleName: 'curia-run-subtitular',
      entryDir: 'subtitular',
      concurrencia: concurrenciaConfig.subtitular,
      env: { TABLA_PROPUESTAS: props.tablaPropuestas.tableName },
      politicasExtra: [
        {
          sid: 'ProponerSubtituloPendiente',
          actions: ['dynamodb:PutItem'],
          resources: [props.tablaPropuestas.tableArn],
        },
        {
          sid: 'KmsSubtitular',
          actions: ['kms:GenerateDataKey', 'kms:Decrypt'],
          resources: [props.claveKms.keyArn],
        },
      ],
      razonIam5:
        'Solo contiene comodines imprescindibles: Resource "*" para X-Ray y "<logGroupArn>:*" para streams de /aws/lambda/curia-subtitular; curia-propuestas está acotado sin comodines.',
    });

    new cdk.CfnOutput(this, 'NombreLambdaLeerS3', {
      value: this.fnLeerS3.functionName,
      description: 'Nombre de la Lambda leer_s3',
    });
    new cdk.CfnOutput(this, 'NombreLambdaProponerAccion', {
      value: this.fnProponerAccion.functionName,
      description: 'Nombre de la Lambda proponer_accion',
    });
    new cdk.CfnOutput(this, 'NombreLambdaConvocarSenado', {
      value: this.fnConvocarSenado.functionName,
      description: 'Nombre de la Lambda convocar_senado',
    });
  }
}
