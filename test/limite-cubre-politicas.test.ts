// SPDX-License-Identifier: Apache-2.0
// controla: R8
// El límite curia-limite se aplica a mano en la cuenta (politicas/curia-limite.json): si una
// acción que CDK concede a un rol no está en el límite, falla SOLO en AWS (le pasó al freno
// con ssm:PutParameter y a la evaluación online con lambda:GetFunction el 30-11).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Template } from 'aws-cdk-lib/assertions';
import { createCuriaApp } from '../lib/curia-app';

type Declaracion = { Effect: string; Action: string | string[]; Resource: string | string[] };

const limite = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'politicas', 'curia-limite.json'), 'utf8'),
) as { Statement: Declaracion[] };

// Permisos que CDK concede de serie a sus roles internos (BucketDeployment y AwsCustomResource con
// grantReadWrite sobre la clave KMS) y que S3 con SSE-KMS no usa: basta GenerateDataKey/Decrypt.
// curia-datos se desplegó con el límite sin ellos (30-11).
const SOBRANTES_CDK = [/^CustomCDKBucketDeployment.*: kms:(DescribeKey|Encrypt|ReEncrypt\*)$/, /^AWS679f53fac.*: kms:(Encrypt|ReEncrypt\*)$/];

const lista = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]);

function patron(comodin: string): RegExp {
  const escapado = comodin.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escapado}$`, 'i');
}

const REGION_PILA = 'eu-central-1';

/** Resuelve las funciones de CloudFormation de un recurso a un ARN de texto (sin comodines añadidos). */
function resolver(valor: unknown): string {
  if (typeof valor === 'string') return valor;
  const v = valor as Record<string, unknown>;
  if ('Fn::Join' in v) {
    const [sep, partes] = v['Fn::Join'] as [string, unknown[]];
    return partes.map(resolver).join(sep);
  }
  if ('Ref' in v) {
    const ref = String(v.Ref);
    if (ref === 'AWS::Partition') return 'aws';
    if (ref === 'AWS::Region') return REGION_PILA;
    if (ref === 'AWS::AccountId') return '<CUENTA>'; // la cuenta nunca va en el repositorio
    return `<ref:${ref}>`;
  }
  if ('Fn::ImportValue' in v) {
    const nombre = String(v['Fn::ImportValue']);
    // El nombre del parámetro de parada se exporta desde curia-datos; su valor es /curia/parada
    if (/ExportsOutputRefParametroParada/.test(nombre)) return '/curia/parada';
    return `<import:${nombre}>`;
  }
  return `<${JSON.stringify(v)}>`;
}

/** Región del ARN (campo 4); si va vacía (IAM, S3) o es un hueco sin resolver, la de la pila. */
function regionDe(arn: string): string {
  const campo = arn.split(':')[3];
  return campo && /^[a-z]{2}-[a-z]+-\d$/.test(campo) ? campo : REGION_PILA;
}

function cumpleCondicion(declaracion: Declaracion & { Condition?: unknown }, arn: string): boolean {
  const cond = declaracion.Condition as { StringEquals?: Record<string, string | string[]> } | undefined;
  if (!cond) return true;
  const claves = Object.keys(cond);
  // Solo se sabe evaluar aws:RequestedRegion con StringEquals; cualquier otra condición, no cumple
  if (claves.length !== 1 || !cond.StringEquals) return false;
  const regiones = cond.StringEquals['aws:RequestedRegion'];
  if (regiones === undefined || Object.keys(cond.StringEquals).length !== 1) return false;
  return lista(regiones).includes(regionDe(arn));
}

function permitidaPorLimite(accion: string, recurso: unknown): boolean {
  const denegada = limite.Statement.some(
    (s) => s.Effect === 'Deny' && lista(s.Action).some((a) => patron(String(a)).test(accion)),
  );
  if (denegada) return false;
  const arn = resolver(recurso);
  return limite.Statement.some((s) => {
    if (s.Effect !== 'Allow') return false;
    if (!lista(s.Action).some((a) => patron(String(a)).test(accion))) return false;
    if (!cumpleCondicion(s, arn)) return false;
    // Recurso del límite: comparación EXACTA con sus comodines (parameter/curia/parada-x no cabe)
    return lista(s.Resource).some((r) => String(r) === '*' || patron(String(r)).test(arn));
  });
}

describe('curia-limite cubre todo lo que CDK concede a los roles', () => {
  const pilas = createCuriaApp();
  const plantillas = [pilas.gasto, pilas.datos, pilas.herramientas, pilas.pasarela, pilas.agente, pilas.evaluacion].map(
    (p) => [p.stackName, Template.fromStack(p)] as const,
  );

  test.each(plantillas)('pila %s', (_nombre, plantilla) => {
    const fuera: string[] = [];
    for (const [id, recurso] of Object.entries(plantilla.findResources('AWS::IAM::Policy'))) {
      const doc = (recurso as { Properties: { PolicyDocument: { Statement: Array<Record<string, unknown>> } } })
        .Properties.PolicyDocument;
      for (const s of doc.Statement) {
        if (s.Effect !== 'Allow') continue;
        for (const accion of lista(s.Action).map(String)) {
          for (const r of lista(s.Resource)) {
            if (!permitidaPorLimite(accion, r)) fuera.push(`${id}: ${accion}`);
          }
        }
      }
    }
    expect([...new Set(fuera)].filter((f) => !SOBRANTES_CDK.some((re) => re.test(f)))).toEqual([]);
  });
});

describe('curia-limite coincide con lo aplicado en la cuenta (v3, 30-11)', () => {
  const porSid = Object.fromEntries(
    (limite.Statement as Array<Declaracion & { Sid?: string; Condition?: unknown }>).map((s) => [s.Sid, s]),
  );

  test('lleva BedrockInferenciaUE: inferencia de Bedrock solo en las 8 regiones de la UE', () => {
    const s = porSid.BedrockInferenciaUE;
    expect(s).toBeDefined();
    expect(lista(s.Action)).toEqual(
      expect.arrayContaining(['bedrock:Invoke*', 'bedrock:Converse*', 'bedrock:GetInferenceProfile']),
    );
    const regiones = (s.Condition as { StringEquals: { 'aws:RequestedRegion': string[] } }).StringEquals[
      'aws:RequestedRegion'
    ];
    expect([...regiones].sort()).toEqual(
      ['eu-central-1', 'eu-central-2', 'eu-north-1', 'eu-south-1', 'eu-south-2', 'eu-west-1', 'eu-west-2', 'eu-west-3'],
    );
  });

  test('sus declaraciones son exactamente las de la cuenta', () => {
    expect(Object.keys(porSid)).toEqual(['RuntimeFrankfurt', 'BedrockInferenciaUE', 'FrenoParadaCuria', 'NadaDeIAMNiCuenta']);
  });
});
