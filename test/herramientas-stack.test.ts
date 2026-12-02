// SPDX-License-Identifier: Apache-2.0
// controla: R1 R6
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import { createCuriaApp } from '../lib/curia-app';
import { opcionAdversarioActiva } from '../lib/herramientas-stack';

describe('HerramientasStack (CuriaHerramientas)', () => {
  const { herramientas } = createCuriaApp();
  const template = Template.fromStack(herramientas);

  test('el stackName empieza por curia-', () => {
    expect(herramientas.stackName).toBe('curia-herramientas');
    expect(herramientas.stackName.startsWith('curia-')).toBe(true);
  });

  test('no crea ningún AWS::IAM::Role nuevo e importa los roles curia-run-*', () => {
    template.resourceCountIs('AWS::IAM::Role', 0);

    const policies = template.findResources('AWS::IAM::Policy');
    const attachedRoles = Object.values(policies).flatMap((p) => p.Properties.Roles ?? []);
    expect(attachedRoles).toContain('curia-run-leer-s3');
    expect(attachedRoles).toContain('curia-run-proponer');
    expect(attachedRoles).toContain('curia-run-senado');
    expect(attachedRoles).toContain('curia-run-interceptor');
    expect(attachedRoles).toContain('curia-run-citar-corpus');
    expect(attachedRoles).toContain('curia-run-elegir-modelo');
    expect(attachedRoles).toContain('curia-run-guion');
    expect(attachedRoles).toContain('curia-run-imagen');
    expect(attachedRoles).toContain('curia-run-subtitular');
  });

  test('las 9 Lambdas usan Node.js 22, ARM64, X-Ray activo, log group KMS y concurrencia reservada baja', () => {
    const funciones = template.findResources('AWS::Lambda::Function');
    expect(Object.keys(funciones)).toHaveLength(9);

    for (const fn of Object.values(funciones)) {
      expect(fn.Properties.Runtime).toBe('nodejs22.x');
      expect(fn.Properties.Architectures).toEqual(['arm64']);
      expect(fn.Properties.TracingConfig).toEqual({ Mode: 'Active' });
      expect(fn.Properties.ReservedConcurrentExecutions).toBeGreaterThanOrEqual(2);
      expect(fn.Properties.ReservedConcurrentExecutions).toBeLessThanOrEqual(5);
      expect(fn.Properties.Timeout).toBeLessThanOrEqual(60);
    }

    const logGroups = template.findResources('AWS::Logs::LogGroup');
    expect(Object.keys(logGroups)).toHaveLength(9);
    for (const lg of Object.values(logGroups)) {
      expect(lg.Properties.RetentionInDays).toBe(7);
      expect(lg.Properties.KmsKeyId).toBeDefined();
    }
  });

  test('curia-run-leer-s3 restringe S3 exclusivamente al prefijo demo/', () => {
    template.hasResourceProperties('AWS::IAM::Policy', {
      Roles: ['curia-run-leer-s3'],
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 's3:GetObject',
            Resource: {
              'Fn::Join': ['', [Match.anyValue(), '/demo/*']],
            },
          }),
          Match.objectLike({
            Action: 's3:ListBucket',
            Condition: {
              StringLike: {
                's3:prefix': ['demo/*'],
              },
            },
          }),
        ]),
      },
    });
  });

  test('curia-run-senado restringe Bedrock a eu.amazon.nova-lite-v1:0 sin comodines de modelo y lee /curia/parada', () => {
    const policies = template.findResources('AWS::IAM::Policy');
    const politicaSenado = Object.values(policies).find((p) =>
      (p.Properties.Roles ?? []).includes('curia-run-senado'),
    );
    expect(politicaSenado).toBeDefined();
    const statements = politicaSenado!.Properties.PolicyDocument.Statement as Array<Record<string, unknown>>;
    const bedrockStmt = statements.find((s) => s.Sid === 'BedrockConverseNovaLiteEuSinComodines');
    expect(bedrockStmt).toBeDefined();
    const serialized = JSON.stringify(bedrockStmt);
    expect(serialized).toContain('eu.amazon.nova-lite-v1:0');
    expect(serialized).toContain('amazon.nova-lite-v1:0');
    expect(serialized).not.toContain('foundation-model/*');
    expect(serialized).not.toContain('inference-profile/*');

    // BAJA-1: Query solo sobre curia-registro (sin índices ni comodines), para el control de troceo.
    const query = statements.find((s) => s.Sid === 'LeerRegistroSenadoTroceo');
    expect(query).toBeDefined();
    expect(query!.Action).toBe('dynamodb:Query');
    expect(JSON.stringify(query!.Resource)).not.toContain('index');
    expect(JSON.stringify(query!.Resource)).not.toContain('*');

    const ssmStmt = statements.find((s) => s.Sid === 'LeerFrenoParadaSsm');
    expect(ssmStmt).toBeDefined();
    expect(ssmStmt!.Action).toBe('ssm:GetParameter');
  });

  test('punto 4 + BAJA-1: con «activo» = «haiku-4-5» solo se concede ese perfil eu. (sin Haiku 5.5 ni comodines) y la Lambda recibe MODELO_ADVERSARIO', () => {
    const policies = template.findResources('AWS::IAM::Policy');
    const politicaSenado = Object.values(policies).find((p) => (p.Properties.Roles ?? []).includes('curia-run-senado'));
    const statements = politicaSenado!.Properties.PolicyDocument.Statement as Array<Record<string, unknown>>;
    const haiku = statements.find((s) => s.Sid === 'BedrockConverseAdversarioHaikuEuSinComodines');
    expect(haiku).toBeDefined();
    expect(haiku!.Action).toBe('bedrock:InvokeModel');
    const recursos = JSON.stringify(haiku!.Resource);
    expect(recursos).toContain('inference-profile/eu.anthropic.claude-haiku-4-5-20251001-v1:0');
    expect(recursos).toContain('foundation-model/anthropic.claude-haiku-4-5-20251001-v1:0');
    expect(recursos).not.toContain('haiku-5-5');
    expect(recursos).not.toContain('*');
    expect(JSON.stringify(statements)).not.toContain('claude-haiku-5-5');
    const fn = Object.values(template.findResources('AWS::Lambda::Function')).find((f) => f.Properties.FunctionName === 'curia-convocar-senado');
    expect(JSON.stringify(fn!.Properties.Environment.Variables.MODELO_ADVERSARIO)).toContain('eu.anthropic.claude-haiku-4-5-20251001-v1:0');
  });

  test('BAJA-1: solo la opción activa del adversario (sin la otra), y un «activo» desconocido rompe el despliegue', () => {
    const opciones = {
      'haiku-5-5': { perfilInferencia: 'eu.anthropic.claude-haiku-5-5', modeloBase: 'anthropic.claude-haiku-5-5' },
      'haiku-4-5': { perfilInferencia: 'eu.anthropic.claude-haiku-4-5-20251001-v1:0', modeloBase: 'anthropic.claude-haiku-4-5-20251001-v1:0' },
    };
    expect(opcionAdversarioActiva({ activo: 'ninguno', opciones })).toBeUndefined();
    expect(opcionAdversarioActiva({ activo: 'haiku-4-5', opciones })).toEqual(opciones['haiku-4-5']);
    expect(() => opcionAdversarioActiva({ activo: 'haiku-9', opciones })).toThrow('no es ninguna de las opciones');
  });

  test('no tiene errores de cdk-nag AwsSolutionsChecks', () => {
    const errors = Annotations.fromStack(herramientas).findError('*', Match.stringLikeRegexp('AwsSolutions-.*'));
    expect(errors).toEqual([]);
  });
});
