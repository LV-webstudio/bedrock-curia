// SPDX-License-Identifier: Apache-2.0
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import * as cr from 'aws-cdk-lib/custom-resources';
import { NagSuppressions } from 'cdk-nag';
import { Construct, IConstruct } from 'constructs';
import concurrenciaConfig from '../config/concurrencia.json';

/**
 * Aspecto local para garantizar que ninguna Lambda auxiliar generada por CDK
 * (por ejemplo, autoDeleteObjects o BucketDeployment) quede sin límite de concurrencia.
 */
class ConcurrenciaReservadaAuxiliarAspect implements cdk.IAspect {
  public visit(node: IConstruct): void {
    const limite = concurrenciaConfig.auxiliaresDatos;
    if (node instanceof lambda.CfnFunction) {
      if (node.reservedConcurrentExecutions === undefined) {
        node.reservedConcurrentExecutions = limite;
      }
    } else if (cdk.CfnResource.isCfnResource(node) && node.cfnResourceType === 'AWS::Lambda::Function') {
      node.addPropertyOverride('ReservedConcurrentExecutions', limite);
    }
  }
}

/**
 * Pila Datos (`CuriaDatos`): almacenamiento cifrado con KMS de demostración,
 * tablas DynamoDB de propuestas y registro de decisiones, y freno `/curia/parada`.
 */
export class DatosStack extends cdk.Stack {
  public readonly claveKms: kms.Key;
  public readonly bucketDemo: s3.Bucket;
  public readonly tablaPropuestas: dynamodb.Table;
  public readonly tablaRegistro: dynamodb.Table;
  public readonly tablaSesiones: dynamodb.Table;
  public readonly tablaPermisos: dynamodb.Table;
  public readonly parametroParada: ssm.StringParameter;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // 1. Clave KMS gestionada con rotación anual y alias fijo `alias/curia-datos`
    this.claveKms = new kms.Key(this, 'ClaveDatos', {
      enableKeyRotation: true,
      alias: 'alias/curia-datos',
      description: 'Clave KMS gestionada para cifrado de datos de demostración, DynamoDB y logs de Bedrock Curia',
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      pendingWindow: cdk.Duration.days(7),
    });

    // Permiso para que CloudWatch Logs cifre los log groups de las pilas Curia
    this.claveKms.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'PermitirCloudWatchLogsFrankfurt',
        effect: iam.Effect.ALLOW,
        principals: [new iam.ServicePrincipal(`logs.${cdk.Aws.REGION}.amazonaws.com`)],
        actions: [
          'kms:Encrypt*',
          'kms:Decrypt*',
          'kms:ReEncrypt*',
          'kms:GenerateDataKey*',
          'kms:Describe*',
        ],
        resources: ['*'],
        conditions: {
          ArnLike: {
            'kms:EncryptionContext:aws:logs:arn': cdk.Arn.format(
              {
                service: 'logs',
                region: cdk.Aws.REGION,
                account: cdk.Aws.ACCOUNT_ID,
                resource: 'log-group',
                resourceName: '*',
                arnFormat: cdk.ArnFormat.COLON_RESOURCE_NAME,
              },
              this,
            ),
          },
        },
      }),
    );

    // Permiso para que AWS Budgets y CloudWatch publiquen en el tema SNS cifrado con KMS (solo esta cuenta)
    this.claveKms.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'PermitirBudgetsYCloudWatchSnsCuenta',
        effect: iam.Effect.ALLOW,
        principals: [
          new iam.ServicePrincipal('budgets.amazonaws.com'),
          new iam.ServicePrincipal('cloudwatch.amazonaws.com'),
        ],
        actions: ['kms:GenerateDataKey*', 'kms:Decrypt'],
        resources: ['*'],
        conditions: {
          StringEquals: {
            'aws:SourceAccount': cdk.Aws.ACCOUNT_ID,
          },
        },
      }),
    );

    // Permiso para que Bedrock AgentCore cifre Policy Engine / Gateway con esta clave en esta cuenta
    this.claveKms.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'PermitirBedrockAgentCoreCuenta',
        effect: iam.Effect.ALLOW,
        principals: [new iam.ServicePrincipal('bedrock-agentcore.amazonaws.com')],
        actions: [
          'kms:Decrypt',
          'kms:GenerateDataKey*',
          'kms:DescribeKey',
          'kms:CreateGrant',
        ],
        resources: ['*'],
        conditions: {
          StringEquals: {
            'aws:SourceAccount': cdk.Aws.ACCOUNT_ID,
          },
        },
      }),
    );

    // 2. Bucket S3 de demostración (nombre autogenerado, privado, SSL obligatorio, versionado, KMS)
    this.bucketDemo = new s3.Bucket(this, 'BucketDemo', {
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: this.claveKms,
      bucketKeyEnabled: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      versioned: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    NagSuppressions.addResourceSuppressions(this.bucketDemo, [
      {
        id: 'AwsSolutions-S1',
        reason:
          'Bucket efímero de demostración para la demo con datos sintéticos; la trazabilidad de lecturas se registra en CloudWatch Logs cifrado con KMS, X-Ray y la tabla curia-registro, evitando crear un segundo bucket de logs y otra Lambda de autolimpieza.',
      },
    ]);

    // Log group propio cifrado con KMS y retención de 1 semana para la carga inicial de demo
    const logGroupDespliegueDemo = new logs.LogGroup(this, 'LogDespliegueDemo', {
      logGroupName: '/aws/lambda/curia-datos-despliegue-demo',
      retention: logs.RetentionDays.ONE_WEEK,
      encryptionKey: this.claveKms,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // Carga de los ficheros de demostración bajo el prefijo `demo/`
    const despliegueDemo = new s3deploy.BucketDeployment(this, 'DespliegueDemo', {
      sources: [s3deploy.Source.asset(path.join(__dirname, '..', 'demo-data'))],
      destinationBucket: this.bucketDemo,
      destinationKeyPrefix: 'demo',
      logGroup: logGroupDespliegueDemo,
      prune: true,
    });

    // Garantizar que toda Lambda auxiliar de CDK en esta pila tenga concurrencia reservada baja
    cdk.Aspects.of(this).add(new ConcurrenciaReservadaAuxiliarAspect());

    // 3. Tablas DynamoDB (bajo demanda, KMS gestionado por la pila, PITR habilitado)
    this.tablaPropuestas = new dynamodb.Table(this, 'TablaPropuestas', {
      tableName: 'curia-propuestas',
      partitionKey: { name: 'propuestaId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: this.claveKms,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    this.tablaPropuestas.addGlobalSecondaryIndex({
      indexName: 'por-estado',
      partitionKey: { name: 'estado', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'creada', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    this.tablaRegistro = new dynamodb.Table(this, 'TablaRegistro', {
      tableName: 'curia-registro',
      partitionKey: { name: 'sesionId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'ts', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: this.claveKms,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // Tabla de sesiones con contador atómico y TTL de 24 h para el interceptor de contexto
    this.tablaSesiones = new dynamodb.Table(this, 'TablaSesiones', {
      tableName: 'curia-sesiones',
      partitionKey: { name: 'sesionId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: this.claveKms,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      timeToLiveAttribute: 'ttl',
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // Tabla de demostración de permisos por agente (sin datos reales)
    this.tablaPermisos = new dynamodb.Table(this, 'TablaPermisos', {
      tableName: 'curia-permisos',
      partitionKey: { name: 'agenteId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: this.claveKms,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const logGroupSemillaPermisos = new logs.LogGroup(this, 'LogSemillaPermisos', {
      logGroupName: '/aws/lambda/curia-datos-semilla-permisos',
      retention: logs.RetentionDays.ONE_WEEK,
      encryptionKey: this.claveKms,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const agentesDemo = [
      { agenteId: 'director', herramientas: ['leer_s3', 'convocar_senado', 'proponer_accion'] },
      { agenteId: 'investigacion', herramientas: ['leer_s3'] },
      { agenteId: 'redes', herramientas: ['leer_s3', 'proponer_accion'] },
      { agenteId: 'programacion', herramientas: ['leer_s3', 'convocar_senado', 'proponer_accion'] },
      { agenteId: 'agente-externo', herramientas: ['leer_s3'] },
    ];

    const llamadaBatchWrite = {
      service: 'DynamoDB',
      action: 'batchWriteItem',
      parameters: {
        RequestItems: {
          [this.tablaPermisos.tableName]: agentesDemo.map((a) => ({
            PutRequest: {
              Item: {
                agenteId: { S: a.agenteId },
                herramientas: { SS: a.herramientas },
                notaDemo: { S: 'Semilla sintetica de demostracion (Estudio Aurelia)' },
              },
            },
          })),
        },
      },
      physicalResourceId: cr.PhysicalResourceId.of('curia-semilla-permisos-v1'),
    };

    const semillaPermisos = new cr.AwsCustomResource(this, 'SemillaPermisos', {
      onCreate: llamadaBatchWrite,
      onUpdate: llamadaBatchWrite,
      logGroup: logGroupSemillaPermisos,
      // Sin instalar el SDK más reciente en cada ejecución: batchWriteItem ya está en el SDK incluido en Lambda
      installLatestAwsSdk: false,
      policy: cr.AwsCustomResourcePolicy.fromSdkCalls({
        resources: [this.tablaPermisos.tableArn],
      }),
    });
    semillaPermisos.node.addDependency(this.tablaPermisos);
    this.claveKms.grantEncryptDecrypt(semillaPermisos);

    // 4. Parámetro SSM de freno de emergencia de gasto
    this.parametroParada = new ssm.StringParameter(this, 'ParametroParada', {
      parameterName: '/curia/parada',
      stringValue: '0',
      description: 'Freno de emergencia de gasto de Bedrock Curia (0 = operativo, 1 = parada inmediata)',
    });

    // 5. Supresiones específicas sobre recursos auxiliares internos generados por CDK
    this.suprimirAuxiliaresCdk(despliegueDemo);

    // 6. Salidas estrictamente acotadas (nombres de tablas y bucket, ARN de clave KMS)
    new cdk.CfnOutput(this, 'NombreBucketDemo', {
      value: this.bucketDemo.bucketName,
      description: 'Nombre del bucket S3 con datos de demostración bajo demo/',
    });
    new cdk.CfnOutput(this, 'NombreTablaPropuestas', {
      value: this.tablaPropuestas.tableName,
      description: 'Nombre de la tabla DynamoDB de propuestas pendientes',
    });
    new cdk.CfnOutput(this, 'NombreTablaRegistro', {
      value: this.tablaRegistro.tableName,
      description: 'Nombre de la tabla DynamoDB de registro de decisiones',
    });
    new cdk.CfnOutput(this, 'ArnClaveKms', {
      value: this.claveKms.keyArn,
      description: 'ARN de la clave KMS alias/curia-datos',
    });
  }

  private suprimirAuxiliaresCdk(_despliegueDemo: s3deploy.BucketDeployment): void {
    const razonProveedorCdk =
      'Recurso auxiliar interno generado por aws-cdk-lib (Custom::CDKBucketDeployment / Custom::S3AutoDeleteObjects) para poblar demo/ y permitir cdk destroy limpio en la demo; protegido con PermissionsBoundary curia-limite y prefijo curia-datos.';

    for (const nodo of this.node.findAll()) {
      const pathNodo = nodo.node.path;
      const esAuxiliarAutoDelete = pathNodo.includes('Custom::S3AutoDeleteObjects');
      const esAuxiliarDeploy =
        pathNodo.includes('Custom::CDKBucketDeployment') || pathNodo.includes('/DespliegueDemo/');
      const esAuxiliarSemilla =
        pathNodo.includes('AWS679f53fac002430cb0da5b7982bd2287') || pathNodo.includes('/SemillaPermisos/');

      if (!esAuxiliarAutoDelete && !esAuxiliarDeploy && !esAuxiliarSemilla) {
        continue;
      }

      if (nodo instanceof iam.Role || nodo instanceof iam.Policy || nodo instanceof iam.CfnRole || nodo instanceof iam.CfnPolicy) {
        NagSuppressions.addResourceSuppressions(
          nodo,
          [
            { id: 'AwsSolutions-IAM4', reason: razonProveedorCdk },
            { id: 'AwsSolutions-IAM5', reason: razonProveedorCdk },
          ],
          true,
        );
      }

      if (nodo instanceof lambda.Function || nodo instanceof lambda.CfnFunction) {
        NagSuppressions.addResourceSuppressions(
          nodo,
          [{ id: 'AwsSolutions-L1', reason: razonProveedorCdk }],
          true,
        );
      }
    }
  }
}
