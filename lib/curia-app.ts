// SPDX-License-Identifier: Apache-2.0
import * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import { AwsSolutionsChecks } from 'cdk-nag';
import { GastoStack } from './gasto-stack';
import { DatosStack } from './datos-stack';
import { HerramientasStack } from './herramientas-stack';
import { PasarelaStack } from './pasarela-stack';
import { AgenteStack } from './agente-stack';
import { EvaluacionStack } from './evaluacion-stack';

export interface CuriaAppResult {
  readonly app: cdk.App;
  readonly gasto: GastoStack;
  readonly datos: DatosStack;
  readonly herramientas: HerramientasStack;
  readonly pasarela: PasarelaStack;
  readonly agente: AgenteStack;
  readonly evaluacion: EvaluacionStack;
}

export interface CreateCuriaAppOptions {
  readonly applyPermissionsBoundary?: boolean;
  readonly applyCdkNag?: boolean;
}

/**
 * Construye la aplicación CDK completa de «Shania IA - Bedrock Curia» en eu-central-1.
 */
export function createCuriaApp(options: CreateCuriaAppOptions = {}): CuriaAppResult {
  const { applyPermissionsBoundary = true, applyCdkNag = true } = options;

  const app = new cdk.App();
  // La cuenta nunca va escrita en el repositorio; se toma de CDK_DEFAULT_ACCOUNT o del contexto de despliegue
  const env: cdk.Environment = {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: 'eu-central-1',
  };

  const datos = new DatosStack(app, 'CuriaDatos', {
    stackName: 'curia-datos',
    env,
  });

  const herramientas = new HerramientasStack(app, 'CuriaHerramientas', {
    stackName: 'curia-herramientas',
    env,
    claveKms: datos.claveKms,
    bucketDemo: datos.bucketDemo,
    tablaPropuestas: datos.tablaPropuestas,
    tablaRegistro: datos.tablaRegistro,
    tablaSesiones: datos.tablaSesiones,
    tablaPermisos: datos.tablaPermisos,
    parametroParada: datos.parametroParada,
  });

  const gasto = new GastoStack(app, 'CuriaGasto', {
    stackName: 'curia-gasto',
    env,
    claveKms: datos.claveKms,
    tablaRegistro: datos.tablaRegistro,
    parametroParada: datos.parametroParada,
    funcionesBedrock: [herramientas.fnConvocarSenado],
    fnConvocarSenado: herramientas.fnConvocarSenado,
  });

  const pasarela = new PasarelaStack(app, 'CuriaPasarela', {
    stackName: 'curia-pasarela',
    env,
    claveKms: datos.claveKms,
    fnLeerS3: herramientas.fnLeerS3,
    fnProponerAccion: herramientas.fnProponerAccion,
    fnConvocarSenado: herramientas.fnConvocarSenado,
    fnInterceptorContexto: herramientas.fnInterceptorContexto,
    fnCitarCorpus: herramientas.fnCitarCorpus,
    fnElegirModelo: herramientas.fnElegirModelo,
    fnRedactarGuion: herramientas.fnRedactarGuion,
    fnProponerImagen: herramientas.fnProponerImagen,
    fnSubtitular: herramientas.fnSubtitular,
  });

  const agente = new AgenteStack(app, 'CuriaAgente', {
    stackName: 'curia-agente',
    env,
    claveKms: datos.claveKms,
    parametroParada: datos.parametroParada,
    gatewayArn: pasarela.gateway.attrGatewayArn,
    gatewayUrl: pasarela.gateway.attrGatewayUrl,
  });

  const evaluacion = new EvaluacionStack(app, 'CuriaEvaluacion', {
    stackName: 'curia-evaluacion',
    env,
    claveKms: datos.claveKms,
    logDirector: agente.logDirector,
  });

  // Límite de permisos obligatorio para todo rol IAM que cree la aplicación
  if (applyPermissionsBoundary) {
    iam.PermissionsBoundary.of(app).apply(
      iam.ManagedPolicy.fromManagedPolicyName(gasto, 'LimiteCuria', 'curia-limite'),
    );
  }

  if (applyCdkNag) {
    cdk.Aspects.of(app).add(new AwsSolutionsChecks({ verbose: true }));
  }

  return { app, gasto, datos, herramientas, pasarela, agente, evaluacion };
}
