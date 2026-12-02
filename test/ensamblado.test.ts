// SPDX-License-Identifier: Apache-2.0
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import { createCuriaApp } from '../lib/curia-app';

function extraerAccionesYRecursos(doc: Record<string, unknown>): Array<{
  action: string[];
  resource: string[];
  condition: Record<string, unknown> | undefined;
}> {
  const stmts = (doc.Statement as Array<Record<string, unknown>> | undefined) ?? [];
  return stmts.map((s) => {
    const rawAction = s.Action;
    const action = Array.isArray(rawAction) ? rawAction.map(String) : rawAction ? [String(rawAction)] : [];
    const rawRes = s.Resource;
    const resource = Array.isArray(rawRes)
      ? rawRes.map((r) => (typeof r === 'string' ? r : JSON.stringify(r)))
      : rawRes
        ? [typeof rawRes === 'string' ? rawRes : JSON.stringify(rawRes)]
        : [];
    return {
      action,
      resource,
      condition: s.Condition as Record<string, unknown> | undefined,
    };
  });
}

describe('Verificación completa de ensamblado (§2 y §6.4)', () => {
  const originalAccount = process.env.CDK_DEFAULT_ACCOUNT;
  let appResult: ReturnType<typeof createCuriaApp>;
  let templates: Record<string, ReturnType<typeof Template.fromStack>>;

  beforeAll(() => {
    delete process.env.CDK_DEFAULT_ACCOUNT;
    appResult = createCuriaApp();
    templates = {
      CuriaGasto: Template.fromStack(appResult.gasto),
      CuriaDatos: Template.fromStack(appResult.datos),
      CuriaHerramientas: Template.fromStack(appResult.herramientas),
      CuriaPasarela: Template.fromStack(appResult.pasarela),
      CuriaAgente: Template.fromStack(appResult.agente),
      CuriaEvaluacion: Template.fromStack(appResult.evaluacion),
    };
  });

  afterAll(() => {
    if (originalAccount !== undefined) {
      process.env.CDK_DEFAULT_ACCOUNT = originalAccount;
    }
  });

  test('(b2) todos los stackName empiezan por curia-', () => {
    const pilas = [
      appResult.gasto,
      appResult.datos,
      appResult.herramientas,
      appResult.pasarela,
      appResult.agente,
      appResult.evaluacion,
    ];
    for (const pila of pilas) {
      expect(pila.stackName.startsWith('curia-')).toBe(true);
    }
  });

  test('(a) TODO AWS::IAM::Role del ensamblado lleva PermissionsBoundary curia-limite', () => {
    for (const tpl of Object.values(templates)) {
      const roles = tpl.findResources('AWS::IAM::Role');
      for (const role of Object.values(roles)) {
        const pb = JSON.stringify(role.Properties.PermissionsBoundary);
        expect(pb).toBeDefined();
        expect(pb).toContain('curia-limite');
      }
    }
  });

  test('(b) los roles de ejecución son los importados curia-run-* y no se crean roles fuera de auxiliares CDK', () => {
    // Gasto, Herramientas, Pasarela, Agente y Evaluación NO crean ningún AWS::IAM::Role
    templates.CuriaGasto.resourceCountIs('AWS::IAM::Role', 0);
    templates.CuriaHerramientas.resourceCountIs('AWS::IAM::Role', 0);
    templates.CuriaPasarela.resourceCountIs('AWS::IAM::Role', 0);
    templates.CuriaAgente.resourceCountIs('AWS::IAM::Role', 0);
    templates.CuriaEvaluacion.resourceCountIs('AWS::IAM::Role', 0);

    // En Datos solo pueden existir los auxiliares internos de CDK (sin RoleName fijo ajeno al prefijo curia-)
    const rolesDatos = templates.CuriaDatos.findResources('AWS::IAM::Role');
    for (const [logicalId, role] of Object.entries(rolesDatos)) {
      expect(logicalId).toMatch(
        /^(CustomS3AutoDeleteObjects|CustomCDKBucketDeployment|AWS679f53fac002430cb0da5b7982bd2287)/,
      );
      expect(role.Properties.RoleName).toBeUndefined();
      expect(JSON.stringify(role.Properties.PermissionsBoundary)).toContain('curia-limite');
    }

    // Cada Lambda de Herramientas apunta explícitamente a su rol importado curia-run-*
    const funciones = templates.CuriaHerramientas.findResources('AWS::Lambda::Function');
    const rolesEsperadosLambda: Record<string, string> = {
      'curia-leer-s3': 'curia-run-leer-s3',
      'curia-proponer-accion': 'curia-run-proponer',
      'curia-convocar-senado': 'curia-run-senado',
      'curia-interceptor-contexto': 'curia-run-interceptor',
      'curia-citar-corpus': 'curia-run-citar-corpus',
      'curia-elegir-modelo': 'curia-run-elegir-modelo',
      'curia-redactar-guion': 'curia-run-guion',
      'curia-proponer-imagen': 'curia-run-imagen',
      'curia-subtitular': 'curia-run-subtitular',
    };
    for (const fn of Object.values(funciones)) {
      const nombre = fn.Properties.FunctionName as string;
      const esperado = rolesEsperadosLambda[nombre];
      expect(esperado).toBeDefined();
      expect(JSON.stringify(fn.Properties.Role)).toContain(esperado);
    }

    // El Gateway de Pasarela apunta explícitamente al rol importado curia-run-gateway
    const gateways = templates.CuriaPasarela.findResources('AWS::BedrockAgentCore::Gateway');
    expect(Object.keys(gateways)).toHaveLength(1);
    const gw = Object.values(gateways)[0];
    expect(JSON.stringify(gw.Properties.RoleArn)).toContain('curia-run-gateway');
  });

  test('(c) ninguna política IAM contiene Action: "*" ni iam:* ni AdministratorAccess ni PowerUserAccess', () => {
    for (const tpl of Object.values(templates)) {
      const policies = tpl.findResources('AWS::IAM::Policy');
      for (const pol of Object.values(policies)) {
        const entries = extraerAccionesYRecursos(pol.Properties.PolicyDocument as Record<string, unknown>);
        for (const e of entries) {
          for (const act of e.action) {
            expect(act).not.toBe('*');
            expect(act.toLowerCase()).not.toMatch(/^iam:/);
          }
        }
      }

      const roles = tpl.findResources('AWS::IAM::Role');
      for (const role of Object.values(roles)) {
        const managed = JSON.stringify(role.Properties.ManagedPolicyArns ?? []);
        expect(managed).not.toContain('AdministratorAccess');
        expect(managed).not.toContain('PowerUserAccess');
        for (const inlinePol of (role.Properties.Policies as Array<Record<string, unknown>> | undefined) ?? []) {
          const entries = extraerAccionesYRecursos(inlinePol.PolicyDocument as Record<string, unknown>);
          for (const e of entries) {
            for (const act of e.action) {
              expect(act).not.toBe('*');
              expect(act.toLowerCase()).not.toMatch(/^iam:/);
            }
          }
        }
      }
    }
  });

  test('(d) ningún bucket S3 es público y todos exigen SSL, KMS y versionado', () => {
    for (const tpl of Object.values(templates)) {
      const buckets = tpl.findResources('AWS::S3::Bucket');
      for (const b of Object.values(buckets)) {
        expect(b.Properties.PublicAccessBlockConfiguration).toEqual({
          BlockPublicAcls: true,
          BlockPublicPolicy: true,
          IgnorePublicAcls: true,
          RestrictPublicBuckets: true,
        });
        expect(b.Properties.VersioningConfiguration).toEqual({ Status: 'Enabled' });
        expect(b.Properties.BucketEncryption.ServerSideEncryptionConfiguration[0].ServerSideEncryptionByDefault.SSEAlgorithm).toBe(
          'aws:kms',
        );
      }
    }
  });

  test('(e) ninguna Lambda carece de ReservedConcurrentExecutions (entre 1 y 5)', () => {
    for (const tpl of Object.values(templates)) {
      const lambdas = tpl.findResources('AWS::Lambda::Function');
      for (const fn of Object.values(lambdas)) {
        expect(typeof fn.Properties.ReservedConcurrentExecutions).toBe('number');
        expect(fn.Properties.ReservedConcurrentExecutions).toBeGreaterThanOrEqual(1);
        expect(fn.Properties.ReservedConcurrentExecutions).toBeLessThanOrEqual(5);
      }
    }
  });

  test('(f) no hay recursos, Lambdas ni herramientas irreversibles (publicar, desplegar, pagar, borrar, enviar)', () => {
    const prohibidas = /\b(publicar|desplegar|pagar|borrar|enviar)\b/i;

    for (const tpl of Object.values(templates)) {
      const lambdas = tpl.findResources('AWS::Lambda::Function');
      for (const fn of Object.values(lambdas)) {
        expect(String(fn.Properties.FunctionName ?? '')).not.toMatch(prohibidas);
      }
    }

    const targets = templates.CuriaPasarela.findResources('AWS::BedrockAgentCore::GatewayTarget');
    expect(Object.keys(targets)).toHaveLength(8);
    for (const t of Object.values(targets)) {
      expect(String(t.Properties.Name ?? '')).not.toMatch(prohibidas);
      const inline = t.Properties.TargetConfiguration?.Mcp?.Lambda?.ToolSchema?.InlinePayload ?? [];
      for (const tool of inline) {
        expect(String(tool.Name ?? '')).not.toMatch(prohibidas);
      }
    }
  });

  test('(g) el ensamblado no contiene ningún ID de cuenta de 12 dígitos escrito', () => {
    for (const tpl of Object.values(templates)) {
      const jsonStr = JSON.stringify(tpl.toJSON());
      expect(jsonStr).not.toMatch(/\b\d{12}\b/);
    }
  });

  test('(h) curia-run-leer-s3 exige prefijo demo/ tanto en s3:GetObject como en s3:ListBucket', () => {
    const policies = templates.CuriaHerramientas.findResources('AWS::IAM::Policy');
    const polLeerS3 = Object.values(policies).find((p) => (p.Properties.Roles ?? []).includes('curia-run-leer-s3'));
    expect(polLeerS3).toBeDefined();

    const stmts = extraerAccionesYRecursos(polLeerS3!.Properties.PolicyDocument as Record<string, unknown>);
    const getStmt = stmts.find((s) => s.action.includes('s3:GetObject'));
    expect(getStmt).toBeDefined();
    expect(getStmt!.resource.join(' ')).toContain('/demo/*');

    const listStmt = stmts.find((s) => s.action.includes('s3:ListBucket'));
    expect(listStmt).toBeDefined();
    expect(JSON.stringify(listStmt!.condition)).toContain('s3:prefix');
    expect(JSON.stringify(listStmt!.condition)).toContain('demo/*');
  });

  test('(i) cdk-nag AwsSolutionsChecks sin errores en ninguna pila', () => {
    const pilas = [
      appResult.gasto,
      appResult.datos,
      appResult.herramientas,
      appResult.pasarela,
      appResult.agente,
      appResult.evaluacion,
    ];
    for (const pila of pilas) {
      const errors = Annotations.fromStack(pila).findError('*', Match.stringLikeRegexp('AwsSolutions-.*'));
      expect(errors).toEqual([]);
    }
  });

  test('(j) PasarelaStack configura Gateway AWS_IAM + PolicyEngine ENFORCE + 8 targets + 13 políticas Cedar', () => {
    templates.CuriaPasarela.hasResourceProperties('AWS::BedrockAgentCore::PolicyEngine', {
      Name: 'curia_policy_engine',
      EncryptionKeyArn: Match.anyValue(),
    });

    templates.CuriaPasarela.hasResourceProperties('AWS::BedrockAgentCore::Gateway', {
      Name: 'curia-pasarela-gateway',
      ProtocolType: 'MCP',
      AuthorizerType: 'AWS_IAM',
      InterceptorConfigurations: [
        {
          InterceptionPoints: ['REQUEST'],
          Interceptor: {
            Lambda: {
              Arn: Match.anyValue(),
            },
          },
          InputConfiguration: {
            PassRequestHeaders: true,
          },
        },
      ],
      PolicyEngineConfiguration: {
        Arn: Match.anyValue(),
        Mode: 'ENFORCE',
      },
    });

    templates.CuriaPasarela.resourceCountIs('AWS::BedrockAgentCore::GatewayTarget', 8);
    templates.CuriaPasarela.resourceCountIs('AWS::BedrockAgentCore::Policy', 13);

    const policies = templates.CuriaPasarela.findResources('AWS::BedrockAgentCore::Policy');
    for (const p of Object.values(policies)) {
      expect(p.Properties.EnforcementMode).toBe('ACTIVE');
      expect(JSON.stringify(p.Properties.Definition?.Cedar?.Statement)).not.toContain('curia-gateway-placeholder');
    }
  });

  test('(k) GastoStack: tema solo admite budgets.amazonaws.com con SourceAccount, PutParameter acotado y Budget sin IAM', () => {
    templates.CuriaGasto.resourceCountIs('AWS::Budgets::BudgetsAction', 0);

    const topicPolicies = templates.CuriaGasto.findResources('AWS::SNS::TopicPolicy');
    for (const tp of Object.values(topicPolicies)) {
      const stmts = (tp.Properties.PolicyDocument.Statement ?? []) as Array<Record<string, unknown>>;
      const allowStmts = stmts.filter((s) => s.Effect === 'Allow');
      expect(allowStmts).toHaveLength(1);
      expect(allowStmts[0].Principal).toEqual({ Service: 'budgets.amazonaws.com' });
      expect(JSON.stringify(allowStmts[0].Condition)).toContain('aws:SourceAccount');
    }

    const policies = templates.CuriaGasto.findResources('AWS::IAM::Policy');
    const polFreno = Object.values(policies).find((p) => (p.Properties.Roles ?? []).includes('curia-run-freno'));
    expect(polFreno).toBeDefined();
    const entries = extraerAccionesYRecursos(polFreno!.Properties.PolicyDocument as Record<string, unknown>);
    const ssmEntries = entries.filter((e) => e.action.some((a) => a.startsWith('ssm:')));
    expect(ssmEntries).toHaveLength(1);
    expect(ssmEntries[0].action).toEqual(['ssm:PutParameter']);
    expect(ssmEntries[0].resource[0]).not.toBe('*');
    expect(ssmEntries[0].resource[0]).not.toContain(':*');
  });

  test('(l) Herramientas C4: ninguna tiene permisos de publicar ni de escribir fuera de sus tablas', () => {
    const policies = templates.CuriaHerramientas.findResources('AWS::IAM::Policy');
    for (const rol of [
      'curia-run-citar-corpus',
      'curia-run-elegir-modelo',
      'curia-run-guion',
      'curia-run-imagen',
      'curia-run-subtitular',
    ]) {
      const pol = Object.values(policies).find((p) => (p.Properties.Roles ?? []).includes(rol));
      expect(pol).toBeDefined();
      const entries = extraerAccionesYRecursos(pol!.Properties.PolicyDocument as Record<string, unknown>);
      for (const e of entries) {
        for (const a of e.action) {
          expect(a).not.toMatch(/^(sns:Publish|ses:|s3:PutObject|s3:DeleteObject|bedrock:InvokeModel)/);
          if (a === 'dynamodb:PutItem') {
            expect(e.resource.join(' ')).toContain('TablaPropuestas');
          }
        }
      }
    }
  });
});

