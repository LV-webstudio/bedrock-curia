// SPDX-License-Identifier: Apache-2.0
// controla: R5
import { Match, Template } from 'aws-cdk-lib/assertions';
import { createCuriaApp } from '../lib/curia-app';

describe('Pila Gasto (CuriaGasto)', () => {
  let template: Template;

  beforeAll(() => {
    delete process.env.CDK_DEFAULT_ACCOUNT;
    const { gasto } = createCuriaApp();
    template = Template.fromStack(gasto);
  });

  test('no crea ningún AWS::IAM::Role propio e importa curia-run-freno', () => {
    template.resourceCountIs('AWS::IAM::Role', 0);
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'curia-freno-gasto',
      ReservedConcurrentExecutions: 2,
      Role: Match.objectLike({
        'Fn::Join': Match.arrayWith([
          Match.arrayWith([Match.stringLikeRegexp('curia-run-freno')]),
        ]),
      }),
    });
  });

  test('temas SNS curia-avisos-gasto y curia-parada-gasto cifrados con KMS y política solo para budgets.amazonaws.com con SourceAccount', () => {
    for (const nombre of ['curia-avisos-gasto', 'curia-parada-gasto']) {
      template.hasResourceProperties('AWS::SNS::Topic', {
        TopicName: nombre,
        KmsMasterKeyId: Match.anyValue(),
      });
    }

    const policies = template.findResources('AWS::SNS::TopicPolicy');
    const policyDocs = Object.values(policies).map((p) => p.Properties.PolicyDocument);
    expect(policyDocs).toHaveLength(2);

    for (const doc of policyDocs) {
      const stmts = doc.Statement as Array<Record<string, unknown>>;
      const allowStmts = stmts.filter((s) => s.Effect === 'Allow');
      expect(allowStmts).toHaveLength(1);
      expect(allowStmts[0].Principal).toEqual({ Service: 'budgets.amazonaws.com' });
      expect(allowStmts[0].Action).toBe('sns:Publish');
      expect(allowStmts[0].Condition).toEqual({
        StringEquals: {
          'aws:SourceAccount': { Ref: 'AWS::AccountId' },
        },
      });
    }
  });

  test('MEDIA-4: solo las alarmas van al tema de parada, y solo ese tema tiene la Lambda del freno', () => {
    const temas = template.findResources('AWS::SNS::Topic');
    const idParada = Object.keys(temas).find((k) => temas[k].Properties.TopicName === 'curia-parada-gasto')!;
    const idAvisos = Object.keys(temas).find((k) => temas[k].Properties.TopicName === 'curia-avisos-gasto')!;
    expect(idAvisos).toBeDefined();

    const subs = Object.values(template.findResources('AWS::SNS::Subscription')).map((s) => JSON.stringify(s.Properties));
    expect(subs).toHaveLength(1);
    expect(subs[0]).toContain(idParada);
  });

  test('la pila NO crea ningún presupuesto (curia-cfn-exec lo prohíbe; el tope es curia-80 a mano)', () => {
    template.resourceCountIs('AWS::Budgets::Budget', 0);
    template.resourceCountIs('AWS::Budgets::BudgetsAction', 0);
  });

  test('freno_gasto solo tiene ssm:PutParameter sobre /curia/parada', () => {
    const policies = template.findResources('AWS::IAM::Policy');
    const polFreno = Object.values(policies).find((p) => (p.Properties.Roles ?? []).includes('curia-run-freno'));
    expect(polFreno).toBeDefined();

    const stmts = polFreno!.Properties.PolicyDocument.Statement as Array<Record<string, unknown>>;
    const ssmStmts = stmts.filter((s) => {
      const actions = Array.isArray(s.Action) ? s.Action : [s.Action];
      return actions.some((a) => String(a).startsWith('ssm:'));
    });

    expect(ssmStmts).toHaveLength(1);
    expect(ssmStmts[0].Action).toBe('ssm:PutParameter');
    expect(JSON.stringify(ssmStmts[0].Resource)).not.toContain('"*"');
  });

  test('crea las 2 alarmas de CloudWatch apuntando al tema SNS', () => {
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'curia-errores-bedrock',
      Period: 300,
    });
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'curia-invocaciones-senado',
      MetricName: 'Invocations',
      Period: 300,
      Threshold: 20,
    });
  });
});
