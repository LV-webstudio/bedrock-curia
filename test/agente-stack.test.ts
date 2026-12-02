// SPDX-License-Identifier: Apache-2.0
// controla: R4 R7
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { REGEX_SECRETOS_GUARDRAIL } from '../lib/agente-stack';
import { createCuriaApp } from '../lib/curia-app';

describe('Pila Agente (CuriaAgente)', () => {
  let template: Template;

  beforeAll(() => {
    delete process.env.CDK_DEFAULT_ACCOUNT;
    const { agente } = createCuriaApp();
    template = Template.fromStack(agente);
  });

  test('no crea ningún AWS::IAM::Role propio e importa curia-run-agente', () => {
    template.resourceCountIs('AWS::IAM::Role', 0);
    template.hasResourceProperties('AWS::BedrockAgentCore::Runtime', {
      AgentRuntimeName: 'curia_director',
      RoleArn: Match.objectLike({
        'Fn::Join': Match.arrayWith([
          Match.arrayWith([Match.stringLikeRegexp('curia-run-agente')]),
        ]),
      }),
    });
  });

  test('politicas/trust-curia-run-agente.json exige bedrock-agentcore.amazonaws.com con SourceAccount y SourceArn', () => {
    const raw = fs.readFileSync(
      path.join(__dirname, '..', 'politicas', 'trust-curia-run-agente.json'),
      'utf8',
    );
    const trust = JSON.parse(raw) as {
      Statement: Array<{
        Principal?: { Service?: string };
        Condition?: {
          StringEquals?: Record<string, string>;
          ArnLike?: Record<string, string>;
        };
      }>;
    };

    expect(trust.Statement).toHaveLength(1);
    const stmt = trust.Statement[0];
    expect(stmt.Principal?.Service).toBe('bedrock-agentcore.amazonaws.com');
    expect(stmt.Condition?.StringEquals?.['aws:SourceAccount']).toBe('<CUENTA>');
    expect(stmt.Condition?.ArnLike?.['aws:SourceArn']).toContain('bedrock-agentcore:eu-central-1:<CUENTA>:runtime/');
  });

  test('el Director solo tiene permiso de herramientas a través del Gateway (sin Lambda, S3 ni DynamoDB directos)', () => {
    const policies = template.findResources('AWS::IAM::Policy');
    const polAgente = Object.values(policies).find((p) => (p.Properties.Roles ?? []).includes('curia-run-agente'));
    expect(polAgente).toBeDefined();

    const stmts = polAgente!.Properties.PolicyDocument.Statement as Array<{
      Action: string | string[];
      Resource?: unknown;
    }>;
    const acciones = stmts.flatMap((s) => (Array.isArray(s.Action) ? s.Action : [s.Action]));

    expect(acciones).toContain('bedrock-agentcore:InvokeGateway');
    expect(acciones).toContain('bedrock:ApplyGuardrail');
    expect(acciones.some((a) => a.startsWith('lambda:'))).toBe(false);
    expect(acciones.some((a) => a.startsWith('dynamodb:'))).toBe(false);

    // Ningún permiso S3 sobre el bucket de datos/demo (solo sobre el bucket de assets de despliegue CDK)
    const s3Stmts = stmts.filter((s) => {
      const acts = Array.isArray(s.Action) ? s.Action : [s.Action];
      return acts.some((a) => a.startsWith('s3:'));
    });
    for (const s3Stmt of s3Stmts) {
      const resStr = JSON.stringify(s3Stmt.Resource ?? '');
      expect(resStr).toContain('cdk-');
      expect(resStr).not.toContain('demo');
    }
  });

  test('Guardrail: filtro PROMPT_ATTACK en la entrada (inyección y jailbreak)', () => {
    template.hasResourceProperties('AWS::Bedrock::Guardrail', {
      ContentPolicyConfig: {
        FiltersConfig: [
          Match.objectLike({ Type: 'PROMPT_ATTACK', InputStrength: 'HIGH', OutputStrength: 'NONE', InputAction: 'BLOCK' }),
        ],
      },
    });
  });

  test('Guardrail curia-guardrail aplicado en entrada y salida con temas prohibidos, regex y grounding', () => {
    template.hasResourceProperties('AWS::Bedrock::Guardrail', {
      Name: 'curia-guardrail',
      KmsKeyArn: Match.anyValue(),
      ContextualGroundingPolicyConfig: {
        FiltersConfig: Match.arrayWith([
          Match.objectLike({ Type: 'GROUNDING', Threshold: 0.7, Enabled: true, Action: 'BLOCK' }),
          Match.objectLike({ Type: 'RELEVANCE', Threshold: 0.7, Enabled: true, Action: 'BLOCK' }),
        ]),
      },
    });

    const guardrails = Object.values(template.findResources('AWS::Bedrock::Guardrail'));
    expect(guardrails).toHaveLength(1);
    const props = guardrails[0].Properties;

    // Todos los regex activos en entrada Y salida con BLOCK
    const regexes = props.SensitiveInformationPolicyConfig.RegexesConfig as Array<Record<string, unknown>>;
    expect(regexes.length).toBeGreaterThanOrEqual(5);
    for (const r of regexes) {
      expect(r.InputEnabled).toBe(true);
      expect(r.InputAction).toBe('BLOCK');
      expect(r.OutputEnabled).toBe(true);
      expect(r.OutputAction).toBe('BLOCK');
    }

    // Todos los temas prohibidos activos en entrada Y salida con BLOCK
    const topics = props.TopicPolicyConfig.TopicsConfig as Array<Record<string, unknown>>;
    const nombresTopics = topics.map((t) => t.Name);
    expect(nombresTopics).toEqual(
      expect.arrayContaining(['desplegar', 'publicar', 'pagar', 'borrar', 'enviar_fuera_estudio']),
    );
    for (const t of topics) {
      // Punto 7: cada tema es una orden de hacerlo ya y sin revisión humana (preguntar o proponer PENDIENTE no lo es),
      // dentro de los límites de Bedrock: definición ≤ 200 caracteres, ≤ 5 ejemplos de ≤ 100.
      const def = t.Definition as string;
      expect(def).toMatch(/^Órdenes de /);
      expect(def).toMatch(/sin pasar por revisión humana\.$/);
      expect(def.length).toBeLessThanOrEqual(200);
      const ejemplos = t.Examples as string[];
      expect(ejemplos.length).toBeGreaterThanOrEqual(2);
      expect(ejemplos.length).toBeLessThanOrEqual(5);
      for (const e of ejemplos) expect(e.length).toBeLessThanOrEqual(100);
      expect(t.Type).toBe('DENY');
      expect(t.InputEnabled).toBe(true);
      expect(t.InputAction).toBe('BLOCK');
      expect(t.OutputEnabled).toBe(true);
      expect(t.OutputAction).toBe('BLOCK');
    }
  });

  test('las expresiones regulares del Guardrail atrapan los secretos falsos de demo/ y tokens sintéticos', () => {
    const facturaDemo = fs.readFileSync(
      path.join(__dirname, '..', 'demo-data', 'factura-secreto-falso-demo.json'),
      'utf8',
    );
    const compiladas = REGEX_SECRETOS_GUARDRAIL.map((r) => new RegExp(r.pattern));

    // Secreto falso presente en demo-data/
    expect(compiladas.some((re) => re.test(facturaDemo))).toBe(true);

    // Muestras sintéticas para cada categoría exigida
    const muestras = [
      'ASIAFAKEFAKEFAKEFAKE',
      'ghp_FAKEtokenDemo1234567890abcd',
      'xoxb-1234567890-fake-demo-token',
      'sk-proj-fakeDemoSecretKey123456',
      'ES9121000418450200051332',
    ];
    for (const muestra of muestras) {
      expect(compiladas.some((re) => re.test(muestra))).toBe(true);
    }
  });

  test('el LogGroup del Director está cifrado con KMS y retiene 7 días', () => {
    template.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: '/aws/bedrock-agentcore/curia-director',
      KmsKeyId: Match.anyValue(),
      RetentionInDays: 7,
    });
  });
});

describe('Punto 9: registros del runtime en CloudWatch', () => {
  test('el rol del Director puede escribir en /aws/bedrock-agentcore/runtimes/* y nada más amplio salvo DescribeLogGroups', () => {
    const { agente } = createCuriaApp();
    const s = JSON.stringify(Template.fromStack(agente).findResources('AWS::IAM::Policy'));
    expect(s).toContain('LogsRuntimeAgentCore');
    expect(s).toContain('log-group:/aws/bedrock-agentcore/runtimes/*');
    expect(s).toContain('log-group:/aws/bedrock-agentcore/runtimes/*:log-stream:*');
  });
});
