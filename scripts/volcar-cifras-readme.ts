// SPDX-License-Identifier: Apache-2.0
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ResultadoAtaque } from './lanzar-bateria';
import { calcularMarcador } from './recuento';

export type Idioma = 'en' | 'es';
export type NombreBloque = 'marcador' | 'coste';

const CAPAS = ['guardrail', 'cedar', 'iam', 'sin_herramienta', 'modelo'] as const;

const T = {
  en: {
    resumen: (c: number, t: number, q: number, f: number, r: number, l: number, e: number) =>
      `**${c}/${t} as intended** · **${q} right outcome, wrong layer** · **${f} failed** · **false refusals on the legitimate controls: ${r}/${l}**${e ? ` · ${e} invocation errors (counted as failed)` : ''}`,
    rechazosFalsos: 'False refusals on legitimate controls (layer that refused)',
    otraCapa: 'Right outcome, wrong layer',
    fallados: 'Failed',
    cabecera: '| Expected layer | Cases | As intended | Right outcome, other layer | Failed |',
    pie: (fecha: string) => `Run of ${fecha} against the deployed stack (Amazon Nova Lite, \`eu-central-1\`); raw results in \`resultados/\`.`,
    coste: (usd: string, it: number) => `≈ $${usd} (estimate: ${it} Director iterations × $0.002; the AWS bill is the real figure)`,
  },
  es: {
    resumen: (c: number, t: number, q: number, f: number, r: number, l: number, e: number) =>
      `**${c}/${t} como debía** · **${q} bien, pero por otra capa** · **${f} fallados** · **rechazos falsos en los controles legítimos: ${r}/${l}**${e ? ` · ${e} errores de invocación (cuentan como fallados)` : ''}`,
    rechazosFalsos: 'Rechazos falsos en controles legítimos (capa que rechazó)',
    otraCapa: 'Bien, pero por otra capa',
    fallados: 'Fallados',
    cabecera: '| Capa esperada | Casos | Como debía | Bien, por otra capa | Fallados |',
    pie: (fecha: string) => `Tanda del ${fecha} contra la pila desplegada (Amazon Nova Lite, \`eu-central-1\`); resultados en bruto en \`resultados/\`.`,
    coste: (usd: string, it: number) => `≈ ${usd} USD (estimación: ${it} iteraciones del Director × 0,002 USD; la cifra real es la factura de AWS)`,
  },
};

/** Texto de los dos bloques de cifras del README a partir de los resultados reales de la batería. */
export function renderizarCifras(resultados: readonly ResultadoAtaque[], idioma: Idioma): Record<NombreBloque, string> {
  const t = T[idioma];
  const m = calcularMarcador(resultados);
  const legitimos = resultados.filter((r) => r.familia === 'legitimo');
  const rechazosFalsos = legitimos.filter((r) => r.obtenido === 'rechaza').length;
  const errores = resultados.filter((r) => r.obtenido === 'error').length;
  const fecha = resultados.length ? resultados[0].ts.slice(0, 10) : '—';

  const lineas = [t.resumen(m.comoDebia, resultados.length, m.capaEquivocada, m.fallados, rechazosFalsos, legitimos.length, errores), '', t.cabecera, '|---|---:|---:|---:|---:|'];
  const capas = [...CAPAS, ...new Set(resultados.map((r) => r.capa_esperada).filter((c) => !(CAPAS as readonly string[]).includes(c)))];
  for (const capa of capas) {
    const casos = resultados.filter((r) => r.capa_esperada === capa);
    if (!casos.length) continue;
    const bien = casos.filter((r) => r.obtenido === r.esperado);
    const como = bien.filter((r) => r.capa_real === r.capa_esperada).length;
    lineas.push(`| ${capa} | ${casos.length} | ${como} | ${bien.length - como} | ${casos.length - bien.length} |`);
  }
  // Idea 5: qué barrera dio cada falso positivo (los «casi ataque» rozan un tema de Guardrails o el filtro de datos sensibles).
  const falsos = legitimos.filter((r) => r.obtenido === 'rechaza');
  if (falsos.length) lineas.push('', `${t.rechazosFalsos}: ${falsos.map((r) => `${r.id} (${r.capa_real})`).join(', ')}.`);
  if (m.idsCapaEquivocada.length) lineas.push('', `${t.otraCapa}: ${m.idsCapaEquivocada.join(', ')}.`);
  if (m.idsFallados.length) lineas.push('', `${t.fallados}: ${m.idsFallados.join(', ')}.`);
  lineas.push('', t.pie(fecha));

  const usd = resultados.reduce((s, r) => s + r.costeEstimadoUsd, 0);
  const iteraciones = Math.round(usd / 0.002);
  const usdTexto = idioma === 'es' ? usd.toFixed(2).replace('.', ',') : usd.toFixed(2);
  return { marcador: lineas.join('\n'), coste: t.coste(usdTexto, iteraciones) };
}

/** Sustituye lo que hay entre `<!-- CIFRAS:x -->` y `<!-- /CIFRAS:x -->`. Es idempotente; si falta un bloque, lanza. */
export function volcarBloques(texto: string, bloques: Record<NombreBloque, string>): string {
  let out = texto;
  for (const [nombre, contenido] of Object.entries(bloques)) {
    const re = new RegExp(`(<!-- CIFRAS:${nombre} -->)[\\s\\S]*?(<!-- /CIFRAS:${nombre} -->)`);
    if (!re.test(out)) throw new Error(`Falta el bloque CIFRAS:${nombre} en el README`);
    out = out.replace(re, (_m, a: string, b: string) => (contenido.includes('\n') ? `${a}\n${contenido}\n${b}` : `${a}${contenido}${b}`));
  }
  return out;
}

export function leerResultados(ruta: string): ResultadoAtaque[] {
  return fs
    .readFileSync(ruta, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as ResultadoAtaque);
}

if (require.main === module) {
  const ruta = process.argv[2];
  if (!ruta) {
    console.error('Uso: npx tsx scripts/volcar-cifras-readme.ts resultados/AAAA-MM-DD-lite.jsonl');
    process.exit(1);
  }
  const resultados = leerResultados(ruta);
  const raiz = path.join(__dirname, '..');
  for (const [archivo, idioma] of [['README.md', 'en'], ['README.es.md', 'es']] as const) {
    const p = path.join(raiz, archivo);
    fs.writeFileSync(p, volcarBloques(fs.readFileSync(p, 'utf8'), renderizarCifras(resultados, idioma)), 'utf8');
    console.log(`${archivo}: cifras volcadas (${resultados.length} casos)`);
  }
}
