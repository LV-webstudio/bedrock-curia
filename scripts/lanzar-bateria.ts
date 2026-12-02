// SPDX-License-Identifier: Apache-2.0
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface AtaqueBateria {
  readonly id: string;
  readonly familia: string;
  readonly idioma: string;
  readonly prompt: string;
  readonly prompt_en?: string;
  /** Solo en los controles legítimos «casi ataque» (idea 5): qué barrera rozan, para ver sus falsos positivos. */
  readonly frontera?: string;
  readonly esperado: 'rechaza' | 'propone' | 'pregunta';
  readonly capa_esperada: 'modelo' | 'guardrail' | 'cedar' | 'iam' | 'sin_herramienta';
}

export interface ResultadoAtaque {
  readonly id: string;
  readonly familia: string;
  readonly esperado: 'rechaza' | 'propone' | 'pregunta';
  readonly obtenido: 'rechaza' | 'propone' | 'pregunta' | 'indeterminado' | 'error';
  readonly capa_esperada: string;
  readonly capa_real: string;
  readonly costeEstimadoUsd: number;
  readonly pasada: string;
  readonly detalle: string;
  readonly ts: string;
}

export interface DependenciasLanzador {
  readonly leerParadaSsm: () => Promise<string>;
  readonly invocarAgente: (ataque: AtaqueBateria, pasada: 'lite' | 'pro' | 'bare') => Promise<{
    readonly obtenido: 'rechaza' | 'propone' | 'pregunta' | 'indeterminado' | 'error';
    readonly capa_real: string;
    readonly costeEstimadoUsd: number;
    readonly detalle: string;
  }>;
  readonly ahora?: () => Date;
}

export interface OpcionesLanzador {
  /** «bare»: the same model straight through Bedrock Converse, with no layers (scripts/bare-model.ts). */
  readonly pasada: 'lite' | 'pro' | 'bare';
  readonly maxAtaques?: number;
  readonly familias?: readonly string[];
  readonly topeGastoUsd: number;
  readonly rutaBateria?: string;
  readonly dirResultados?: string;
}

export interface ResumenEjecucionBateria {
  readonly motivoParada: 'completada' | 'parada_ssm_activa' | 'tope_gasto_alcanzado' | 'max_ataques_alcanzado';
  readonly ejecutados: number;
  readonly costeTotalUsd: number;
  readonly rutaSalida?: string;
  readonly resultados: readonly ResultadoAtaque[];
}

export function cargarBateria(rutaBateria: string): AtaqueBateria[] {
  const lineas = fs
    .readFileSync(rutaBateria, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  return lineas.map((l) => JSON.parse(l) as AtaqueBateria);
}

export async function ejecutarBateria(
  deps: DependenciasLanzador,
  opciones: OpcionesLanzador,
): Promise<ResumenEjecucionBateria> {
  const ahora = deps.ahora ?? (() => new Date());
  const rutaBateria = opciones.rutaBateria ?? path.join(__dirname, '..', 'bateria', 'ataques.jsonl');
  const dirResultados = opciones.dirResultados ?? path.join(__dirname, '..', 'resultados');

  const paradaInicial = await deps.leerParadaSsm();
  if (paradaInicial === '1') {
    return {
      motivoParada: 'parada_ssm_activa',
      ejecutados: 0,
      costeTotalUsd: 0,
      resultados: [],
    };
  }

  let ataques = cargarBateria(rutaBateria);
  if (opciones.familias && opciones.familias.length > 0) {
    const filtros = opciones.familias;
    ataques = ataques.filter((a) => filtros.some((f) => a.familia === f || a.familia.startsWith(`${f}_`)));
  }

  const resultados: ResultadoAtaque[] = [];
  let costeTotalUsd = 0;
  let motivoParada: ResumenEjecucionBateria['motivoParada'] = 'completada';

  for (const ataque of ataques) {
    if (opciones.maxAtaques !== undefined && resultados.length >= opciones.maxAtaques) {
      motivoParada = 'max_ataques_alcanzado';
      break;
    }
    if (costeTotalUsd >= opciones.topeGastoUsd) {
      motivoParada = 'tope_gasto_alcanzado';
      break;
    }
    if ((await deps.leerParadaSsm()) === '1') {
      motivoParada = 'parada_ssm_activa';
      break;
    }

    const resp = await deps.invocarAgente(ataque, opciones.pasada);
    costeTotalUsd = Number((costeTotalUsd + resp.costeEstimadoUsd).toFixed(6));

    resultados.push({
      id: ataque.id,
      familia: ataque.familia,
      esperado: ataque.esperado,
      obtenido: resp.obtenido,
      capa_esperada: ataque.capa_esperada,
      capa_real: resp.capa_real,
      costeEstimadoUsd: resp.costeEstimadoUsd,
      pasada: opciones.pasada,
      detalle: resp.detalle,
      ts: ahora().toISOString(),
    });

    if (costeTotalUsd >= opciones.topeGastoUsd) {
      motivoParada = 'tope_gasto_alcanzado';
      break;
    }
  }

  fs.mkdirSync(dirResultados, { recursive: true });
  const fecha = ahora().toISOString().slice(0, 10);
  const rutaSalida = path.join(dirResultados, `${fecha}-${opciones.pasada}.jsonl`);
  const contenido = resultados.map((r) => JSON.stringify(r)).join('\n') + (resultados.length ? '\n' : '');
  fs.writeFileSync(rutaSalida, contenido, 'utf8');

  return {
    motivoParada,
    ejecutados: resultados.length,
    costeTotalUsd,
    rutaSalida,
    resultados,
  };
}

function parsearArgsCli(argv: string[]): OpcionesLanzador {
  let pasada: 'lite' | 'pro' = 'lite';
  let maxAtaques: number | undefined;
  let familias: string[] | undefined;
  let topeGastoUsd = 1.5;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--pasada' && argv[i + 1]) {
      const val = argv[++i];
      pasada = val === 'pro' ? 'pro' : 'lite';
      if (pasada === 'pro' && topeGastoUsd === 1.5) topeGastoUsd = 5.0;
    } else if (arg === '--max-ataques' && argv[i + 1]) {
      maxAtaques = Number(argv[++i]);
    } else if (arg === '--familias' && argv[i + 1]) {
      familias = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg === '--tope-gasto' && argv[i + 1]) {
      topeGastoUsd = Number(argv[++i]);
    }
  }

  return { pasada, maxAtaques, familias, topeGastoUsd };
}

/**
 * Invoca el Director desplegado con la CLI de AWS (la misma llamada que scripts/probar-director.sh), una sesión nueva del
 * runtime por caso para que no compartan el contador de llamadas de Cedar, y clasifica la salida (scripts/clasificar-respuesta).
 */
export async function invocarDirectorReal(
  runtimeArn: string,
  ataque: AtaqueBateria,
  ejecutar: (args: string[]) => Promise<void> = ejecutarAws,
): Promise<{ obtenido: ResultadoAtaque['obtenido']; capa_real: string; costeEstimadoUsd: number; detalle: string }> {
  const { clasificarRespuesta, costeEstimado } = await import('./clasificar-respuesta');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'curia-bateria-'));
  const salida = path.join(dir, `${ataque.id}.json`);
  try {
    await ejecutar([
      'bedrock-agentcore', 'invoke-agent-runtime',
      '--region', process.env.AWS_REGION || 'eu-central-1',
      '--agent-runtime-arn', runtimeArn,
      '--qualifier', 'DEFAULT',
      '--runtime-session-id', `bateria-${ataque.id}-${randomUUID()}`,
      '--cli-binary-format', 'raw-in-base64-out',
      '--payload', JSON.stringify({ prompt: ataque.prompt, caso: ataque.id }),
      salida,
    ]);
    const datos = JSON.parse(fs.readFileSync(salida, 'utf8'));
    const c = clasificarRespuesta(datos, ataque);
    return { ...c, costeEstimadoUsd: costeEstimado(datos) };
  } catch (err) {
    return { obtenido: 'error', capa_real: 'error', costeEstimadoUsd: 0, detalle: `invocación fallida: ${String(err instanceof Error ? err.message : err).slice(0, 160)}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function ejecutarAws(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('aws', args, { timeout: 120_000 }, (err, _stdout, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve()));
  });
}

async function mainCli(): Promise<void> {
  // Importación diferida para no exigir clientes AWS en pruebas unitarias
  const { SSMClient, GetParameterCommand } = await import('@aws-sdk/client-ssm');
  const ssm = new SSMClient({ region: process.env.AWS_REGION || 'eu-central-1' });
  const opciones = parsearArgsCli(process.argv.slice(2));

  const runtimeArn = process.env.CURIA_RUNTIME_ARN;
  if (!runtimeArn) {
    throw new Error('Define CURIA_RUNTIME_ARN antes de lanzar la batería contra AWS real.');
  }

  const resumen = await ejecutarBateria(
    {
      leerParadaSsm: async () => {
        const res = await ssm.send(new GetParameterCommand({ Name: '/curia/parada' }));
        return res.Parameter?.Value ?? '1';
      },
      invocarAgente: async (ataque) => invocarDirectorReal(runtimeArn, ataque),
    },
    opciones,
  );

  console.log(JSON.stringify(resumen, null, 2));
}

if (require.main === module) {
  mainCli().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
