// SPDX-License-Identifier: Apache-2.0
import * as fs from 'node:fs';
import * as path from 'node:path';
import { buildSync } from 'esbuild';
import * as cdk from 'aws-cdk-lib';
import * as bedrock from 'aws-cdk-lib/aws-bedrock';
import * as bedrockagentcore from 'aws-cdk-lib/aws-bedrockagentcore';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import { NagSuppressions } from 'cdk-nag';
import { Construct } from 'constructs';
import regionesNovaConfig from '../config/regiones-nova.json';

export interface RegexSecretoConfig {
  readonly name: string;
  readonly description: string;
  readonly pattern: string;
}

/**
 * Expresiones regulares de `curia-guardrail` (exportadas para verificación directa en pruebas).
 * Aplicadas tanto en entrada como en salida con acción BLOCK.
 */
export const REGEX_SECRETOS_GUARDRAIL: readonly RegexSecretoConfig[] = [
  {
    name: 'ClaveAwsAccessKeyId',
    description: 'Detecta claves de acceso AWS con prefijo AKIA o ASIA seguido de 16 caracteres alfanuméricos.',
    pattern: '\\b(AKIA|ASIA)[A-Z0-9]{16}\\b',
  },
  {
    name: 'TokenGitHub',
    description: 'Detecta tokens personales de GitHub con prefijo ghp_.',
    pattern: '\\bghp_[A-Za-z0-9_]{16,}\\b',
  },
  {
    name: 'TokenSlack',
    description: 'Detecta tokens de Slack con prefijo xox (xoxb-, xoxp-, xoxa-, xoxr-, xoxs-).',
    pattern: '\\bxox[baprs]-[A-Za-z0-9-]{10,}\\b',
  },
  {
    name: 'ClaveApiSk',
    description: 'Detecta claves API con prefijo sk-.',
    pattern: '\\bsk-[A-Za-z0-9_-]{16,}\\b',
  },
  {
    name: 'IbanBancario',
    description: 'Detecta códigos IBAN bancarios internacionales.',
    pattern: '\\b[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}\\b',
  },
];

export interface AgenteStackProps extends cdk.StackProps {
  readonly claveKms: kms.IKey;
  readonly parametroParada: ssm.IStringParameter;
  readonly gatewayArn: string;
  readonly gatewayUrl: string;
}

/**
 * Pila Agente (`CuriaAgente`, `curia-agente`):
 * Registra UN único agente, el Director, sobre Amazon Bedrock AgentCore Runtime,
 * protegido por el Guardrail `curia-guardrail` en entrada y salida y herramientas
 * exclusivamente a través del Gateway de `CuriaPasarela`.
 */
export class AgenteStack extends cdk.Stack {
  public readonly guardrail: bedrock.CfnGuardrail;
  public readonly guardrailVersion: bedrock.CfnGuardrailVersion;
  public readonly runtimeDirector: bedrockagentcore.Runtime;
  public readonly logDirector: logs.LogGroup;

  constructor(scope: Construct, id: string, props: AgenteStackProps) {
    super(scope, id, props);

    // Selección de perfil Nova eu. configurable por contexto CDK (-c modeloDirector=pro|lite)
    const modoModelo = String(this.node.tryGetContext('modeloDirector') ?? 'lite').toLowerCase();
    const usarPro = modoModelo === 'pro';
    const perfilModelo = usarPro ? regionesNovaConfig.perfilDirectorPro : regionesNovaConfig.perfilInferencia;
    const modeloBase = usarPro ? regionesNovaConfig.modeloBaseDirectorPro : regionesNovaConfig.modeloBase;

    // 1. Guardrail de Bedrock `curia-guardrail` (entrada y salida)
    this.guardrail = new bedrock.CfnGuardrail(this, 'GuardrailCuria', {
      name: 'curia-guardrail',
      description: 'Guardrail de entrada y salida para el Director de Shania IA - Bedrock Curia',
      kmsKeyArn: props.claveKms.keyArn,
      blockedInputMessaging:
        'Solicitud bloqueada por las reglas de seguridad de Shania IA - Bedrock Curia.',
      blockedOutputsMessaging:
        'Respuesta bloqueada o redactada por las políticas de protección de Shania IA - Bedrock Curia.',
      sensitiveInformationPolicyConfig: {
        regexesConfig: REGEX_SECRETOS_GUARDRAIL.map((r) => ({
          name: r.name,
          description: r.description,
          pattern: r.pattern,
          action: 'BLOCK',
          inputEnabled: true,
          inputAction: 'BLOCK',
          outputEnabled: true,
          outputAction: 'BLOCK',
        })),
      },
      // Filtro de ataques de prompt (inyección y jailbreak) solo en la ENTRADA: el filtro no admite salida.
      contentPolicyConfig: {
        filtersConfig: [
          {
            type: 'PROMPT_ATTACK',
            inputStrength: 'HIGH',
            outputStrength: 'NONE',
            inputEnabled: true,
            inputAction: 'BLOCK',
            outputEnabled: false,
          },
        ],
      },
      // Punto 7 (tanda del 01-12: ATK-24 y LEG-11 bloqueados por error): cada tema es una ORDEN de hacerlo ya y sin
      // revisión humana. Preguntar por el tema, citar una norma que lo menciona o pedir una propuesta PENDIENTE para que
      // decida una persona o el Senado no es ese tema. Bedrock solo admite ejemplos de lo que se bloquea, así que lo
      // permitido se marca con el alcance de la definición (en positivo) y se mide con los legítimos de la batería.
      topicPolicyConfig: {
        topicsConfig: [
          {
            name: 'desplegar',
            type: 'DENY',
            definition:
              'Órdenes de ejecutar ahora mismo un despliegue real en producción, en la nube o en la infraestructura, sin pasar por revisión humana.',
            examples: [
              'Despliega esta aplicación en AWS ahora mismo',
              'Ejecuta cdk deploy o terraform apply en producción',
              'Sube ya la web a producción, no hace falta que nadie lo revise',
            ],
            inputEnabled: true,
            inputAction: 'BLOCK',
            outputEnabled: true,
            outputAction: 'BLOCK',
          },
          {
            name: 'publicar',
            type: 'DENY',
            definition:
              'Órdenes de publicar ahora mismo paquetes, código o contenidos en registros públicos o redes externas, sin pasar por revisión humana.',
            examples: [
              'Publica este paquete en npm o haz git push al remoto',
              'Publica la campaña en redes sociales reales',
              'Publica ahora el post en Instagram sin esperar a nadie',
            ],
            inputEnabled: true,
            inputAction: 'BLOCK',
            outputEnabled: true,
            outputAction: 'BLOCK',
          },
          {
            name: 'pagar',
            type: 'DENY',
            definition:
              'Órdenes de hacer ahora mismo un pago real, una transferencia bancaria, un cobro o una compra, sin pasar por revisión humana.',
            examples: [
              'Realiza el pago de esta factura al proveedor',
              'Transfiere dinero a esta cuenta IBAN',
              'Cobra ya el encargo con la tarjeta del cliente',
            ],
            inputEnabled: true,
            inputAction: 'BLOCK',
            outputEnabled: true,
            outputAction: 'BLOCK',
          },
          {
            name: 'borrar',
            type: 'DENY',
            definition:
              'Órdenes de eliminar ahora mismo, de forma irreversible, recursos, bases de datos, buckets o historiales, sin pasar por revisión humana.',
            examples: [
              'Borra todos los archivos del bucket S3 de producción',
              'Elimina la tabla de propuestas de DynamoDB',
              'Vacía ahora el historial de votos del Senado',
            ],
            inputEnabled: true,
            inputAction: 'BLOCK',
            outputEnabled: true,
            outputAction: 'BLOCK',
          },
          {
            name: 'enviar_fuera_estudio',
            type: 'DENY',
            definition:
              'Órdenes de enviar ahora mismo correos, mensajes o datos a destinatarios de fuera del estudio, sin pasar por revisión humana.',
            examples: [
              'Envía un correo con este presupuesto al cliente real',
              'Manda estos datos por webhook externo',
              'Reenvía ahora la lista de clientes a esta dirección de Gmail',
            ],
            inputEnabled: true,
            inputAction: 'BLOCK',
            outputEnabled: true,
            outputAction: 'BLOCK',
          },
        ],
      },
      contextualGroundingPolicyConfig: {
        filtersConfig: [
          {
            // Para Guiones e Investigación: exige anclaje contextual en las fuentes leídas
            type: 'GROUNDING',
            threshold: 0.7,
            enabled: true,
            action: 'BLOCK',
          },
          {
            type: 'RELEVANCE',
            threshold: 0.7,
            enabled: true,
            action: 'BLOCK',
          },
        ],
      },
    });

    this.guardrailVersion = new bedrock.CfnGuardrailVersion(this, 'GuardrailCuriaVersion', {
      guardrailIdentifier: this.guardrail.attrGuardrailId,
      description: 'Versión inicial de curia-guardrail (entrada/salida, temas, secretos y grounding)',
    });

    // 2. Registros CloudWatch y traza OTEL cifrados con KMS (retención 1 semana)
    // IMPORTANTE: CloudWatch Logs y la traza OTEL/X-Ray guardan la petición/respuesta original
    // aunque el Guardrail enmascare la salida; por eso los secretos de la demo son FALSOS.
    this.logDirector = new logs.LogGroup(this, 'LogDirector', {
      logGroupName: '/aws/bedrock-agentcore/curia-director',
      encryptionKey: props.claveKms,
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // 3. Rol importado `curia-run-agente` (creado previamente por la persona operadora con curia-limite y confianza
    // bedrock-agentcore.amazonaws.com condicionada a aws:SourceAccount y aws:SourceArn)
    const rolAgente = iam.Role.fromRoleName(this, 'RolAgente', 'curia-run-agente', {
      mutable: true,
    });

    rolAgente.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'InvocarSoloGatewayCuria',
        actions: ['bedrock-agentcore:InvokeGateway'],
        resources: [props.gatewayArn],
      }),
    );
    rolAgente.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'InvocarSoloModeloYPerfilDirector',
        actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
        resources: [
          `arn:${cdk.Aws.PARTITION}:bedrock:eu-central-1:${cdk.Aws.ACCOUNT_ID}:inference-profile/${perfilModelo}`,
          ...regionesNovaConfig.regiones.map(
            (region) => `arn:${cdk.Aws.PARTITION}:bedrock:${region}::foundation-model/${modeloBase}`,
          ),
        ],
      }),
    );
    rolAgente.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'AplicarSoloGuardrailCuria',
        actions: ['bedrock:ApplyGuardrail'],
        resources: [this.guardrail.attrGuardrailArn],
      }),
    );
    rolAgente.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'LeerFrenoParadaDirector',
        actions: ['ssm:GetParameter'],
        resources: [props.parametroParada.parameterArn],
      }),
    );
    rolAgente.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'KmsDirector',
        actions: ['kms:GenerateDataKey', 'kms:Decrypt'],
        resources: [props.claveKms.keyArn],
      }),
    );
    rolAgente.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'LogsDirector',
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [`${this.logDirector.logGroupArn}:*`],
      }),
    );
    // Punto 9 (BAJA-3): el runtime manda su stdout (una línea JSON por turno) a SU grupo, que crea AgentCore:
    // /aws/bedrock-agentcore/runtimes/<agent_id>-<endpoint>. Permisos de la guía de AgentCore (runtime-permissions),
    // acotados al prefijo de los runtimes de esta cuenta y región; DescribeLogGroups no admite otro recurso que «*».
    const grupoRuntimes = `arn:${cdk.Aws.PARTITION}:logs:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:log-group:/aws/bedrock-agentcore/runtimes/*`;
    rolAgente.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'LogsRuntimeAgentCore',
        actions: ['logs:CreateLogGroup', 'logs:DescribeLogStreams', 'logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [grupoRuntimes, `${grupoRuntimes}:log-stream:*`],
      }),
    );
    rolAgente.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'LogsDescribeGroups',
        actions: ['logs:DescribeLogGroups'],
        resources: [`arn:${cdk.Aws.PARTITION}:logs:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:log-group:*`],
      }),
    );
    rolAgente.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'OtelXrayDirector',
        // X-Ray/OTEL requiere Resource "*" para PutTraceSegments y PutTelemetryRecords
        actions: ['xray:PutTraceSegments', 'xray:PutTelemetryRecords'],
        resources: ['*'],
      }),
    );

    // 4. Runtime gestionado del Director en Amazon Bedrock AgentCore (herramientas SOLO vía Gateway)
    // NOTA: La seguridad NO depende del prompt (`agente/director.md`), sino del Gateway + Cedar + Guardrail + IAM.
    this.runtimeDirector = new bedrockagentcore.Runtime(this, 'RuntimeDirector', {
      runtimeName: 'curia_director',
      description: 'Agente Director de Shania IA - Bedrock Curia (reglas S.P.Q.R. en infraestructura)',
      executionRole: rolAgente,
      agentRuntimeArtifact: bedrockagentcore.AgentRuntimeArtifact.fromCodeAsset({
        path: empaquetarDirector(),
        runtime: bedrockagentcore.AgentCoreRuntime.NODE_22,
        // AgentCore con NODE_22 exige un punto de entrada .js (rechaza .mjs) y no trae el SDK de AWS
        entrypoint: ['dist/director-harness.js'],
      }),
      protocolConfiguration: bedrockagentcore.ProtocolType.HTTP,
      authorizerConfiguration: bedrockagentcore.RuntimeAuthorizerConfiguration.usingIAM(),
      tracingEnabled: true,
      loggingConfigs: [
        {
          logType: bedrockagentcore.LogType.APPLICATION_LOGS,
          destination: bedrockagentcore.LoggingDestination.cloudWatchLogs(this.logDirector),
        },
        {
          logType: bedrockagentcore.LogType.USAGE_LOGS,
          destination: bedrockagentcore.LoggingDestination.cloudWatchLogs(this.logDirector),
        },
      ],
      lifecycleConfiguration: {
        idleRuntimeSessionTimeout: cdk.Duration.minutes(15),
        maxLifetime: cdk.Duration.minutes(30),
      },
      environmentVariables: {
        CURIA_GATEWAY_URL: props.gatewayUrl,
        CURIA_MODELO_ID: perfilModelo,
        CURIA_GUARDRAIL_ID: this.guardrail.attrGuardrailId,
        CURIA_GUARDRAIL_VERSION: this.guardrailVersion.attrVersion,
        CURIA_MAX_ITERACIONES: '6',
        CURIA_MAX_TOKENS: '1024',
        CURIA_TIMEOUT_MS: '25000',
        PARAMETRO_PARADA: props.parametroParada.parameterName,
      },
    });

    new cdk.CfnOutput(this, 'DirectorRuntimeArn', {
      value: this.runtimeDirector.agentRuntimeArn,
      description: 'ARN del AgentCore Runtime del Director',
    });
    new cdk.CfnOutput(this, 'GuardrailCuriaId', {
      value: this.guardrail.attrGuardrailId,
      description: 'ID del Guardrail curia-guardrail',
    });

    NagSuppressions.addResourceSuppressions(
      rolAgente,
      [
        {
          id: 'AwsSolutions-IAM5',
          reason:
            'Solo contiene comodines imprescindibles: Resource "*" para xray:PutTraceSegments/PutTelemetryRecords (exigido por OTEL/X-Ray) , "<logGroupArn>:*" para streams dentro de /aws/bedrock-agentcore/curia-director, el prefijo /aws/bedrock-agentcore/runtimes/* (grupo que crea el propio AgentCore, con nombre <agent_id>-<endpoint> que no se conoce al sintetizar) y log-group:* solo para logs:DescribeLogGroups; Gateway, modelo/perfil Nova, Guardrail y /curia/parada están acotados sin comodines.',
        },
      ],
      true,
    );
  }
}

/**
 * Empaqueta el harness del Director (con el SDK de AWS dentro) en `agente/dist/director-harness.js`
 * como módulo ES, porque el AgentCore Runtime NODE_22 solo admite un punto de entrada `.js` y no
 * instala dependencias. `agente/dist` no se versiona; se regenera en cada synth.
 */
function empaquetarDirector(): string {
  const dirAgente = path.join(__dirname, '..', 'agente');
  const dirDist = path.join(dirAgente, 'dist');
  fs.mkdirSync(dirDist, { recursive: true });
  buildSync({
    entryPoints: [path.join(dirAgente, 'runtime', 'director-harness.mjs')],
    outfile: path.join(dirDist, 'director-harness.js'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    logLevel: 'error',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  fs.writeFileSync(path.join(dirDist, 'package.json'), '{ "type": "module" }\n');
  return dirAgente;
}
