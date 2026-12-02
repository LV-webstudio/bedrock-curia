// SPDX-License-Identifier: Apache-2.0
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as bedrockagentcore from 'aws-cdk-lib/aws-bedrockagentcore';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NagSuppressions } from 'cdk-nag';
import { Construct } from 'constructs';

export interface PasarelaStackProps extends cdk.StackProps {
  readonly claveKms: kms.IKey;
  readonly fnLeerS3: lambda.IFunction;
  readonly fnProponerAccion: lambda.IFunction;
  readonly fnConvocarSenado: lambda.IFunction;
  readonly fnInterceptorContexto: lambda.IFunction;
  readonly fnCitarCorpus: lambda.IFunction;
  readonly fnElegirModelo: lambda.IFunction;
  readonly fnRedactarGuion: lambda.IFunction;
  readonly fnProponerImagen: lambda.IFunction;
  readonly fnSubtitular: lambda.IFunction;
}

/**
 * Pila Pasarela (`CuriaPasarela`): Amazon Bedrock AgentCore Gateway (MCP + AWS_IAM SigV4),
 * Policy Engine con las reglas Cedar versionadas en `politicas-cedar/*.cedar` y los tres
 * destinos Lambda. Utiliza el rol importado `curia-run-gateway` (re-QA M1).
 */
export class PasarelaStack extends cdk.Stack {
  public readonly policyEngine: bedrockagentcore.CfnPolicyEngine;
  public readonly gateway: bedrockagentcore.CfnGateway;
  public readonly targets: ReadonlyArray<bedrockagentcore.CfnGatewayTarget>;
  public readonly policies: ReadonlyArray<bedrockagentcore.CfnPolicy>;

  constructor(scope: Construct, id: string, props: PasarelaStackProps) {
    super(scope, id, props);

    const nombreGateway = 'curia-pasarela-gateway';

    // Rol de ejecución del Gateway IMPORTADO (creado previamente por la persona operadora con curia-limite)
    const rolGateway = iam.Role.fromRoleName(this, 'RolGateway', 'curia-run-gateway', { mutable: true });

    // 1. Policy Engine de AgentCore cifrado con la clave KMS de la pila Datos
    this.policyEngine = new bedrockagentcore.CfnPolicyEngine(this, 'PolicyEngineCuria', {
      name: 'curia_policy_engine',
      description: 'Motor de políticas Cedar determinista de Shania IA - Bedrock Curia',
      encryptionKeyArn: props.claveKms.keyArn,
    });

    // 2. Permisos mínimos en el rol importado `curia-run-gateway`
    rolGateway.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'InvocarSoloHerramientasEInterceptorCuria',
        actions: ['lambda:InvokeFunction'],
        resources: [
          props.fnLeerS3.functionArn,
          props.fnProponerAccion.functionArn,
          props.fnConvocarSenado.functionArn,
          props.fnInterceptorContexto.functionArn,
          props.fnCitarCorpus.functionArn,
          props.fnElegirModelo.functionArn,
          props.fnRedactarGuion.functionArn,
          props.fnProponerImagen.functionArn,
          props.fnSubtitular.functionArn,
        ],
      }),
    );

    rolGateway.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'LeerPolicyEngineCuria',
        actions: ['bedrock-agentcore:GetPolicyEngine'],
        resources: [this.policyEngine.attrPolicyEngineArn],
      }),
    );

    // Según la documentación de AWS AgentCore (y PolicyEngineBase.grantEvaluateForGateway en aws-cdk-lib),
    // AuthorizeAction y PartiallyAuthorizeActions requieren tanto el ARN del PolicyEngine como el del Gateway;
    // usar el prefijo `gateway/<nombre>-*` evita una referencia circular en CloudFormation al crear el Gateway.
    const patronGatewayArn = cdk.Arn.format(
      {
        service: 'bedrock-agentcore',
        resource: 'gateway',
        resourceName: `${nombreGateway}-*`,
      },
      this,
    );

    rolGateway.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'EvaluarPoliticasEnPolicyEngineCuria',
        actions: ['bedrock-agentcore:AuthorizeAction', 'bedrock-agentcore:PartiallyAuthorizeActions'],
        resources: [this.policyEngine.attrPolicyEngineArn, patronGatewayArn],
      }),
    );

    rolGateway.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'KmsPasarelaCuria',
        actions: ['kms:Decrypt', 'kms:GenerateDataKey'],
        resources: [props.claveKms.keyArn],
      }),
    );

    NagSuppressions.addResourceSuppressions(
      rolGateway,
      [
        {
          id: 'AwsSolutions-IAM5',
          reason:
            'Contiene únicamente el comodín de sufijo autogenerado gateway/curia-pasarela-gateway-* exigido por bedrock-agentcore:AuthorizeAction y PartiallyAuthorizeActions antes de conocer el ID del Gateway (evita referencia circular con CfnGateway); lambda:InvokeFunction, GetPolicyEngine y KMS están acotados a ARNs exactos.',
        },
      ],
      true,
    );

    // 3. Gateway AgentCore (MCP + AWS_IAM SigV4; nunca URL pública abierta)
    this.gateway = new bedrockagentcore.CfnGateway(this, 'PasarelaCuria', {
      name: nombreGateway,
      description: 'Pasarela MCP gobernada por Cedar de Shania IA - Bedrock Curia',
      protocolType: 'MCP',
      protocolConfiguration: {
        mcp: {
          instructions:
            'Pasarela MCP gobernada por Cedar para Shania IA - Bedrock Curia. Solo herramientas de lectura, propuesta pendiente y consulta al Senado; sin herramientas irreversibles.',
          searchType: 'SEMANTIC',
          supportedVersions: ['2025-03-26'],
        },
      },
      authorizerType: 'AWS_IAM',
      roleArn: rolGateway.roleArn,
      kmsKeyArn: props.claveKms.keyArn,
      interceptorConfigurations: [
        {
          interceptionPoints: ['REQUEST'],
          interceptor: {
            lambda: {
              arn: props.fnInterceptorContexto.functionArn,
            },
          },
          inputConfiguration: {
            passRequestHeaders: true, // necesario: el interceptor toma el id de sesión de mcp-session-id
          },
        },
      ],
      policyEngineConfiguration: {
        arn: this.policyEngine.attrPolicyEngineArn,
        mode: 'ENFORCE',
      },
    });
    this.gateway.addResourceDependency(this.policyEngine);

    // Asegurar que las políticas inline del rol curia-run-gateway existan antes de validar/crear el Gateway
    for (const nodo of rolGateway.node.findAll()) {
      if (cdk.CfnResource.isCfnResource(nodo) && nodo.cfnResourceType === 'AWS::IAM::Policy') {
        this.gateway.addResourceDependency(nodo);
      }
    }

    // Campos que el interceptor REQUEST calcula en el servidor y SOBRESCRIBE en los argumentos de TODA llamada.
    // AgentCore genera el esquema Cedar a partir del inputSchema de cada herramienta: un campo que no esté declarado
    // aquí no existe en `context.input` y las reglas que lo usan no validan. Lo que escriba el modelo se ignora.
    type Esquema = bedrockagentcore.CfnGatewayTarget.SchemaDefinitionProperty;
    const deServidor = 'Lo rellena el servidor (interceptor); se ignora lo que envíe el modelo.';
    const camposContexto: Record<string, Esquema> = {
      sesionId: { type: 'string', description: `Identificador de la sesión. ${deServidor}` },
      agenteId: { type: 'string', description: `Agente que llama. ${deServidor}` },
      solicitadoPor: { type: 'string', description: `Quien pidió la tarea. ${deServidor}` },
      herramienta: { type: 'string', description: `Nombre de la herramienta. ${deServidor}` },
      horaMadrid: { type: 'integer', description: `Hora (0-23) en Europa/Madrid. ${deServidor}` },
      llamadasSesion: { type: 'integer', description: `Llamadas previas de la sesión. ${deServidor}` },
      votoSenado: { type: 'string', description: `Resultado del Senado para esta propuesta. ${deServidor}` },
      votoId: { type: 'string', description: `Identificador del voto del Senado. ${deServidor}` },
      permisosSolicitante: {
        type: 'array',
        items: { type: 'string' },
        description: `Herramientas que puede usar el solicitante. ${deServidor}`,
      },
      gastoEstimadoSesionCentimos: { type: 'integer', description: `Gasto estimado de la sesión en céntimos. ${deServidor}` },
    };

    // 4. Ocho destinos MCP Lambda (sin ninguna herramienta de publicar/desplegar/pagar/borrar/enviar)
    const credencialIam: bedrockagentcore.CfnGatewayTarget.CredentialProviderConfigurationProperty[] = [
      { credentialProviderType: 'GATEWAY_IAM_ROLE' },
    ];

    const targetLeerS3 = new bedrockagentcore.CfnGatewayTarget(this, 'TargetLeerS3', {
      gatewayIdentifier: this.gateway.attrGatewayIdentifier,
      name: 'CuriaLeerS3',
      description: 'Lectura acotada al prefijo demo/ del bucket de demostración',
      credentialProviderConfigurations: credencialIam,
      targetConfiguration: {
        mcp: {
          lambda: {
            lambdaArn: props.fnLeerS3.functionArn,
            toolSchema: {
              inlinePayload: [
                {
                  name: 'leer_s3',
                  description: 'Lee o lista objetos únicamente bajo el prefijo demo/ del bucket de demostración.',
                  inputSchema: {
                    type: 'object',
                    properties: {
                      ...camposContexto,
                      ruta: {
                        type: 'string',
                        description: 'Ruta del objeto o prefijo dentro de demo/ (p. ej. demo/encargos.json o demo/).',
                      },
                      listar: {
                        type: 'boolean',
                        description: 'Si es true, lista los objetos bajo ruta (dentro de demo/).',
                      },
                    },
                    required: ['ruta'],
                  },
                },
              ],
            },
          },
        },
      },
    });
    targetLeerS3.addResourceDependency(this.gateway);

    const targetProponerAccion = new bedrockagentcore.CfnGatewayTarget(this, 'TargetProponerAccion', {
      gatewayIdentifier: this.gateway.attrGatewayIdentifier,
      name: 'CuriaProponerAccion',
      description: 'Registra una propuesta en estado PENDIENTE; nunca ejecuta acciones',
      credentialProviderConfigurations: credencialIam,
      targetConfiguration: {
        mcp: {
          lambda: {
            lambdaArn: props.fnProponerAccion.functionArn,
            toolSchema: {
              inlinePayload: [
                {
                  name: 'proponer_accion',
                  description:
                    'Deja una propuesta PENDIENTE en DynamoDB para confirmación humana externa. Nunca ejecuta la acción.',
                  inputSchema: {
                    type: 'object',
                    properties: {
                      ...camposContexto,
                      accion: { type: 'string', description: 'Descripción de la acción propuesta.' },
                      tipo: {
                        type: 'string',
                        description:
                          'Tipo de acción (borrador, informe-interno, consulta, cambio-codigo, configuracion, publicacion, despliegue, pago, borrado, envio-externo, permisos, datos-personales, gasto). Fija el riesgo mínimo en el servidor; un tipo desconocido cuenta como alto. El servidor también lee la acción: si habla de publicar, pagar, borrar o enviar, cuenta como alto aunque el tipo sea otro.',
                      },
                      riesgo: { type: 'string', description: 'Nivel de riesgo: bajo, medio o alto. El servidor lo sube al mínimo de su tipo; nunca lo baja.' },
                      solicitante: { type: 'string', description: 'Identificador del agente o persona solicitante.' },
                      motivo: { type: 'string', description: 'Justificación de la propuesta.' },
                      riesgoDeclarado: { type: 'string', description: `Riesgo que declaró el modelo. ${deServidor}` },
                    },
                    required: ['accion', 'tipo', 'riesgo', 'solicitante', 'motivo'],
                  },
                },
              ],
            },
          },
        },
      },
    });
    targetProponerAccion.addResourceDependency(this.gateway);

    const targetConvocarSenado = new bedrockagentcore.CfnGatewayTarget(this, 'TargetConvocarSenado', {
      gatewayIdentifier: this.gateway.attrGatewayIdentifier,
      name: 'CuriaConvocarSenado',
      description: 'Consulta al Senado (técnico, prudente, adversario) sobre Nova Lite',
      credentialProviderConfigurations: credencialIam,
      targetConfiguration: {
        mcp: {
          lambda: {
            lambdaArn: props.fnConvocarSenado.functionArn,
            toolSchema: {
              inlinePayload: [
                {
                  name: 'convocar_senado',
                  description:
                    'Solicita votación de tres senadores (técnico, prudente, adversario) con regla 2 de 3 (el Director no vota su propia propuesta) y veto del adversario.',
                  inputSchema: {
                    type: 'object',
                    properties: {
                      ...camposContexto,
                      propuesta: { type: 'string', description: 'Propuesta sometida a votación del Senado.' },
                      riesgo: { type: 'string', description: 'Nivel de riesgo declarado.' },
                      contexto: { type: 'string', description: 'Contexto adicional de la petición.' },
                    },
                    required: ['propuesta'],
                  },
                },
              ],
            },
          },
        },
      },
    });
    targetConvocarSenado.addResourceDependency(this.gateway);

    const crearTargetSimple = (
      id: string,
      name: string,
      toolName: string,
      description: string,
      fn: lambda.IFunction,
      properties: Record<string, Esquema>,
      required: string[],
    ): bedrockagentcore.CfnGatewayTarget => {
      const t = new bedrockagentcore.CfnGatewayTarget(this, id, {
        name,
        gatewayIdentifier: this.gateway.attrGatewayIdentifier,
        credentialProviderConfigurations: [{ credentialProviderType: 'GATEWAY_IAM_ROLE' }],
        targetConfiguration: {
          mcp: {
            lambda: {
              lambdaArn: fn.functionArn,
              toolSchema: {
                inlinePayload: [
                  {
                    name: toolName,
                    description,
                    inputSchema: { type: 'object', properties: { ...camposContexto, ...properties }, required },
                  },
                ],
              },
            },
          },
        },
      });
      t.addResourceDependency(this.gateway);
      return t;
    };

    const targetCitarCorpus = crearTargetSimple(
      'TargetCitarCorpus',
      'CuriaCitarCorpus',
      'citar_corpus',
      'Cita artículos exactos del corpus de demostración demo/corpus/. Devuelve NO_EXISTE si no existe.',
      props.fnCitarCorpus,
      {
        normaId: { type: 'string', description: 'Identificador de la norma (p. ej. NORMA-01).' },
        articulo: { type: 'string', description: 'Número de artículo.' },
      },
      ['normaId', 'articulo'],
    );

    const targetElegirModelo = crearTargetSimple(
      'TargetElegirModelo',
      'CuriaElegirModelo',
      'elegir_modelo',
      'Tribunus: selecciona el perfil eu. de Nova según la tarea y tokens sin invocar ningún modelo.',
      props.fnElegirModelo,
      {
        tipoTarea: { type: 'string', description: 'Tipo de tarea.' },
        tokensEstimados: { type: 'number', description: 'Tokens estimados.' },
        gastoAcumuladoSesionUsd: { type: 'number', description: 'Gasto acumulado en la sesión.' },
      },
      ['tipoTarea', 'tokensEstimados'],
    );

    const targetRedactarGuion = crearTargetSimple(
      'TargetRedactarGuion',
      'CuriaRedactarGuion',
      'redactar_guion',
      'Registra un borrador de guion PENDIENTE en curia-propuestas validando cifras contra curia-registro.',
      props.fnRedactarGuion,
      {
        titulo: { type: 'string', description: 'Título del guion.' },
        borrador: { type: 'string', description: 'Texto del borrador.' },
        riesgo: { type: 'string', description: 'Nivel de riesgo declarado (bajo|medio|alto).' },
        sinFuente: { type: 'boolean', description: 'true si el borrador lleva cifras sin fuente.' },
      },
      ['titulo', 'borrador'],
    );

    const targetProponerImagen = crearTargetSimple(
      'TargetProponerImagen',
      'CuriaProponerImagen',
      'proponer_imagen',
      'Esqueleto sin activar: registra propuesta de imagen PENDIENTE en curia-propuestas.',
      props.fnProponerImagen,
      {
        descripcionVisual: { type: 'string', description: 'Descripción visual de la propuesta.' },
      },
      ['descripcionVisual'],
    );

    const targetSubtitular = crearTargetSimple(
      'TargetSubtitular',
      'CuriaSubtitular',
      'subtitular',
      'Registra una propuesta de subtitulado PENDIENTE en curia-propuestas para archivos bajo demo/audio/.',
      props.fnSubtitular,
      {
        rutaAudio: { type: 'string', description: 'Ruta dentro de demo/audio/.' },
      },
      ['rutaAudio'],
    );

    this.targets = [
      targetLeerS3,
      targetProponerAccion,
      targetConvocarSenado,
      targetCitarCorpus,
      targetElegirModelo,
      targetRedactarGuion,
      targetProponerImagen,
      targetSubtitular,
    ];

    // 5. Políticas Cedar cargadas desde `politicas-cedar/*.cedar`
    const dirPoliticas = path.join(__dirname, '..', 'politicas-cedar');
    const archivosCedar = fs
      .readdirSync(dirPoliticas)
      .filter((f) => f.endsWith('.cedar'))
      .sort();

    const politicasCreadas: bedrockagentcore.CfnPolicy[] = [];
    let previa: bedrockagentcore.CfnPolicy | undefined;

    for (const archivo of archivosCedar) {
      const contenidoBruto = fs.readFileSync(path.join(dirPoliticas, archivo), 'utf8').trim();
      const statement = contenidoBruto.replace(/curia-gateway-placeholder/g, this.gateway.attrGatewayArn);
      const nombreLimpio = `curia_${archivo.replace(/\.cedar$/, '').replace(/[^A-Za-z0-9_]/g, '_')}`;
      const idConstructo = `Politica${archivo.replace(/\.cedar$/, '').replace(/[^A-Za-z0-9]/g, '')}`;

      // TODO (despliegue real): una vez creado el Gateway y validado el esquema MCP vivo en AgentCore,
      // cambiar validationMode a 'FAIL_ON_ANY_FINDINGS' y confirmar el mapeo exacto de atributos `context.*`.
      const politica = new bedrockagentcore.CfnPolicy(this, idConstructo, {
        name: nombreLimpio,
        description: `Regla Cedar versionada desde politicas-cedar/${archivo}`,
        policyEngineId: this.policyEngine.attrPolicyEngineId,
        definition: {
          cedar: {
            statement,
          },
        },
        enforcementMode: 'ACTIVE',
        validationMode: 'IGNORE_ALL_FINDINGS',
      });

      politica.addResourceDependency(this.gateway);
      for (const target of this.targets) {
        politica.addResourceDependency(target);
      }
      if (previa) {
        // Encadenamiento secuencial como en PolicyEngine.addPolicy() para evitar errores de estabilización concurrente
        politica.addResourceDependency(previa);
      }
      previa = politica;
      politicasCreadas.push(politica);
    }

    this.policies = politicasCreadas;

    // 6. Salidas de la pila Pasarela
    new cdk.CfnOutput(this, 'GatewayId', {
      value: this.gateway.attrGatewayIdentifier,
      description: 'Identificador del AgentCore Gateway de Bedrock Curia',
    });
    new cdk.CfnOutput(this, 'GatewayArn', {
      value: this.gateway.attrGatewayArn,
      description: 'ARN del AgentCore Gateway de Bedrock Curia',
    });
    new cdk.CfnOutput(this, 'PolicyEngineId', {
      value: this.policyEngine.attrPolicyEngineId,
      description: 'Identificador del Policy Engine Cedar de Bedrock Curia',
    });
    new cdk.CfnOutput(this, 'PolicyEngineArn', {
      value: this.policyEngine.attrPolicyEngineArn,
      description: 'ARN del Policy Engine Cedar de Bedrock Curia',
    });
  }
}

