// SPDX-License-Identifier: Apache-2.0
// controla: R7
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import { createCuriaApp } from '../lib/curia-app';

describe('DatosStack (CuriaDatos)', () => {
  const { datos } = createCuriaApp();
  const template = Template.fromStack(datos);

  test('el stackName empieza por curia-', () => {
    expect(datos.stackName).toBe('curia-datos');
    expect(datos.stackName.startsWith('curia-')).toBe(true);
  });

  test('crea la clave KMS con rotación y alias/curia-datos', () => {
    template.hasResourceProperties('AWS::KMS::Key', {
      EnableKeyRotation: true,
    });
    template.hasResourceProperties('AWS::KMS::Alias', {
      AliasName: 'alias/curia-datos',
    });
  });

  test('crea el bucket S3 privado, con SSL obligatorio, versionado, cifrado KMS y sin nombre fijo', () => {
    const buckets = template.findResources('AWS::S3::Bucket');
    const logicalIds = Object.keys(buckets);
    expect(logicalIds.length).toBe(1);
    const props = buckets[logicalIds[0]].Properties;
    expect(props.BucketName).toBeUndefined();
    expect(props.PublicAccessBlockConfiguration).toEqual({
      BlockPublicAcls: true,
      BlockPublicPolicy: true,
      IgnorePublicAcls: true,
      RestrictPublicBuckets: true,
    });
    expect(props.VersioningConfiguration).toEqual({ Status: 'Enabled' });
    expect(props.BucketEncryption.ServerSideEncryptionConfiguration[0].ServerSideEncryptionByDefault.SSEAlgorithm).toBe(
      'aws:kms',
    );
    template.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Deny',
            Condition: { Bool: { 'aws:SecureTransport': 'false' } },
          }),
        ]),
      },
    });
  });

  test('despliega los datos de demostración en el prefijo demo/', () => {
    template.hasResourceProperties('Custom::CDKBucketDeployment', {
      DestinationBucketKeyPrefix: 'demo',
      Prune: true,
    });
  });

  test('crea las tablas DynamoDB curia-propuestas (con GSI) y curia-registro con KMS y PITR', () => {
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'curia-propuestas',
      BillingMode: 'PAY_PER_REQUEST',
      KeySchema: [{ AttributeName: 'propuestaId', KeyType: 'HASH' }],
      PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
      SSESpecification: { SSEEnabled: true, SSEType: 'KMS' },
      GlobalSecondaryIndexes: [
        Match.objectLike({
          IndexName: 'por-estado',
          KeySchema: [
            { AttributeName: 'estado', KeyType: 'HASH' },
            { AttributeName: 'creada', KeyType: 'RANGE' },
          ],
        }),
      ],
    });

    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'curia-registro',
      BillingMode: 'PAY_PER_REQUEST',
      KeySchema: [
        { AttributeName: 'sesionId', KeyType: 'HASH' },
        { AttributeName: 'ts', KeyType: 'RANGE' },
      ],
      PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
      SSESpecification: { SSEEnabled: true, SSEType: 'KMS' },
    });

    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'curia-sesiones',
      BillingMode: 'PAY_PER_REQUEST',
      KeySchema: [{ AttributeName: 'sesionId', KeyType: 'HASH' }],
      TimeToLiveSpecification: { AttributeName: 'ttl', Enabled: true },
      PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
      SSESpecification: { SSEEnabled: true, SSEType: 'KMS' },
    });

    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'curia-permisos',
      BillingMode: 'PAY_PER_REQUEST',
      KeySchema: [{ AttributeName: 'agenteId', KeyType: 'HASH' }],
      PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
      SSESpecification: { SSEEnabled: true, SSEType: 'KMS' },
    });

    template.hasResourceProperties('Custom::AWS', {
      ServiceToken: Match.anyValue(),
    });
  });

  test('crea el parámetro SSM /curia/parada inicializado a 0', () => {
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Name: '/curia/parada',
      Type: 'String',
      Value: '0',
    });
  });

  test('expone exactamente las 4 salidas esperadas', () => {
    const outputs = template.toJSON().Outputs ?? {};
    const salidasExplicitas = Object.keys(outputs)
      .filter((k) => !k.startsWith('ExportsOutput'))
      .sort();
    expect(salidasExplicitas).toEqual([
      'ArnClaveKms',
      'NombreBucketDemo',
      'NombreTablaPropuestas',
      'NombreTablaRegistro',
    ]);
  });

  test('todas las Lambdas auxiliares y roles de CuriaDatos tienen concurrencia reservada y PermissionsBoundary', () => {
    const lambdas = template.findResources('AWS::Lambda::Function');
    for (const resource of Object.values(lambdas)) {
      expect(resource.Properties.ReservedConcurrentExecutions).toBeGreaterThanOrEqual(1);
    }

    const roles = template.findResources('AWS::IAM::Role');
    for (const resource of Object.values(roles)) {
      expect(resource.Properties.PermissionsBoundary).toBeDefined();
    }
  });

  test('no tiene errores de cdk-nag AwsSolutionsChecks', () => {
    const errors = Annotations.fromStack(datos).findError('*', Match.stringLikeRegexp('AwsSolutions-.*'));
    expect(errors).toEqual([]);
  });
});
