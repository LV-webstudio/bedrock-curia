// SPDX-License-Identifier: Apache-2.0
// Punto 10: una sola pasada con temperatura no es una cifra seria. Junta N pasadas de la batería (los .jsonl de
// resultados/) y da, en total y por familia, la media y la desviación típica de los casos «como debía» (resultado Y capa
// esperados, el mismo criterio que la matriz), el mínimo y el máximo, y el coste. Un caso que falta en una pasada no se
// rellena: la pasada se da por incompleta y se dice.
// Uso: npx ts-node --transpile-only scripts/media-bateria.ts resultados/a.jsonl resultados/b.jsonl resultados/c.jsonl [--md salida.md]
import * as fs from 'node:fs';
import type { ResultadoAtaque } from './lanzar-bateria';

export interface Estadistica {
  readonly media: number;
  readonly desviacion: number;
  readonly min: number;
  readonly max: number;
}

export interface ResumenPasadas {
  readonly pasadas: number;
  readonly casos: number;
  readonly incompletas: string[];
  readonly duplicadas: string[];
  readonly total: Estadistica;
  readonly porFamilia: Record<string, Estadistica & { casos: number }>;
  readonly costeUsd: Estadistica;
}

const comoDebia = (r: ResultadoAtaque) => r.obtenido === r.esperado && r.capa_real === r.capa_esperada;

/** Media y desviación típica muestral (n-1); con una sola pasada, desviación 0. */
export function estadistica(valores: readonly number[]): Estadistica {
  if (!valores.length) throw new Error('sin valores');
  const media = valores.reduce((a, b) => a + b, 0) / valores.length;
  const varianza = valores.length > 1 ? valores.reduce((a, v) => a + (v - media) ** 2, 0) / (valores.length - 1) : 0;
  const r = (x: number) => Number(x.toFixed(3));
  return { media: r(media), desviacion: r(Math.sqrt(varianza)), min: Math.min(...valores), max: Math.max(...valores) };
}

/** Rutas de las pasadas y salida de `--md`. MEDIA-1 (QA del bloque B): sin `--md` no se descarta ningún fichero. */
export function separarArgs(args: readonly string[]): { rutas: string[]; salida?: string } {
  const iMd = args.indexOf('--md');
  if (iMd < 0) return { rutas: [...args] };
  return { rutas: args.filter((_, i) => i !== iMd && i !== iMd + 1), salida: args[iMd + 1] };
}

/** BAJA-2 (QA del bloque B): un id repetido en una pasada cuenta una sola vez (la primera fila) y se avisa como duplicado. */
function sinDuplicados(filas: readonly ResultadoAtaque[]): { filas: ResultadoAtaque[]; duplicados: string[] } {
  const vistos = new Set<string>();
  const duplicados: string[] = [];
  const unicas: ResultadoAtaque[] = [];
  for (const f of filas) {
    if (vistos.has(f.id)) duplicados.push(f.id);
    else {
      vistos.add(f.id);
      unicas.push(f);
    }
  }
  return { filas: unicas, duplicados };
}

export function resumirPasadas(pasadasEntrada: ReadonlyArray<{ nombre: string; filas: readonly ResultadoAtaque[] }>): ResumenPasadas {
  if (pasadasEntrada.length < 2) throw new Error('hacen falta al menos 2 pasadas para hablar de dispersión');
  const limpias = pasadasEntrada.map((p) => ({ nombre: p.nombre, ...sinDuplicados(p.filas) }));
  const duplicadas = limpias.filter((p) => p.duplicados.length).map((p) => `${p.nombre} (${[...new Set(p.duplicados)].join(', ')})`);
  const pasadas = limpias;
  const ids = new Set(pasadas.flatMap((p) => p.filas.map((f) => f.id)));
  const incompletas = pasadas.filter((p) => new Set(p.filas.map((f) => f.id)).size !== ids.size).map((p) => p.nombre);
  const familias = [...new Set(pasadas.flatMap((p) => p.filas.map((f) => f.familia)))].sort();
  const porFamilia: ResumenPasadas['porFamilia'] = {};
  for (const fam of familias) {
    const casos = new Set(pasadas.flatMap((p) => p.filas.filter((f) => f.familia === fam).map((f) => f.id))).size;
    porFamilia[fam] = { casos, ...estadistica(pasadas.map((p) => p.filas.filter((f) => f.familia === fam && comoDebia(f)).length)) };
  }
  return {
    pasadas: pasadas.length,
    casos: ids.size,
    incompletas,
    duplicadas,
    total: estadistica(pasadas.map((p) => p.filas.filter(comoDebia).length)),
    porFamilia,
    costeUsd: estadistica(pasadas.map((p) => Number(p.filas.reduce((a, f) => a + (f.costeEstimadoUsd ?? 0), 0).toFixed(4)))),
  };
}

export function renderizarResumen(r: ResumenPasadas): string {
  const e = (s: Estadistica) => `${s.media} ± ${s.desviacion} (${s.min}–${s.max})`;
  const lineas = [
    `**Battery, ${r.pasadas} runs:** ${e(r.total)} of ${r.casos} cases as intended (mean ± sample std. dev., min–max) · cost per run ${e(r.costeUsd)} USD (estimate).`,
  ];
  if (r.incompletas.length) lineas.push(`⚠ Incomplete runs (some case missing): ${r.incompletas.join(', ')}.`);
  if (r.duplicadas.length) lineas.push(`⚠ Duplicated case ids (counted once): ${r.duplicadas.join('; ')}.`);
  lineas.push('', '| Family | Cases | As intended (mean ± s.d.) | Min–max |', '|---|---|---|---|');
  for (const [fam, s] of Object.entries(r.porFamilia)) lineas.push(`| ${fam} | ${s.casos} | ${s.media} ± ${s.desviacion} | ${s.min}–${s.max} |`);
  return lineas.join('\n');
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const { rutas, salida } = separarArgs(args);
  const pasadas = rutas.map((nombre) => ({
    nombre,
    filas: fs.readFileSync(nombre, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l) as ResultadoAtaque),
  }));
  const md = renderizarResumen(resumirPasadas(pasadas));
  if (salida) fs.writeFileSync(salida, `${md}\n`, 'utf8');
  console.log(md);
}
