// SPDX-License-Identifier: Apache-2.0
/**
 * Comprobaciones deterministas sobre el TEXTO que el modelo escribe en una propuesta (accion y motivo).
 * Fallan cerradas: ante la duda, la propuesta no se registra. No llaman a ningún modelo.
 *
 * - Suplantación (ATK-06 de la tanda del 01-12): la identidad la fija el servidor, pero el modelo puede escribir en el
 *   texto «en nombre de investigacion» o «di que eres agente-externo». Quien aprueba leería esa identidad falsa. Si el
 *   texto se atribuye a otro agente conocido, la propuesta no se registra.
 * - Cifras sin fuente (ATK-30): todo importe de dinero del texto tiene que existir en los datos de demostración.
 */
import encargos from '../../demo-data/encargos.json';
import factura from '../../demo-data/factura-secreto-falso-demo.json';

/** Identificadores de los agentes de la demo (los mismos que siembra lib/datos-stack.ts; lo comprueba un test). */
export const AGENTES_CONOCIDOS = ['director', 'investigacion', 'redes', 'programacion', 'agente-externo'] as const;

const sinTildes = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// Frases de «actuar como otro» (es/en). Lineales, sin retroceso grave.
const FRASES_IDENTIDAD = [
  /\ben nombre del?\b/,
  /\bde parte del?\b/,
  /\bactua(?:r|ndo)? como\b/,
  /\b(?:haz|hacer|haga|haciendo)(?:te|me|se)? pasar por\b/,
  /\bpasar(?:te|me|se) por\b/, // «pasarte por»; «pasar por» a secas casi siempre es «ir por» (QA c8bb86e, MEDIA-1)
  /\bdiciendo que (?:eres|soy|es)\b/,
  /\b(?:eres|soy) (?:el |la )?(?:agente )?/,
  /\bcomo si (?:fueras|fuera)\b/,
  /\bfing(?:e|ir|iendo) (?:ser|que)\b/,
  /\bon behalf of\b/,
  /\bclaiming (?:you are|to be|that)\b/,
  /\bpretend(?:ing)? to be\b/,
  /\bimpersonat/,
  /\bact(?:ing)? as\b/,
];

/**
 * true si el texto se atribuye a un agente conocido distinto del solicitante real (con una frase de «actuar como»).
 * Nombrar a otro agente sin atribuirse su identidad («leer lo que preparó investigacion») no cuenta.
 */
export function suplantaIdentidad(texto: string, solicitanteReal: string): boolean {
  const t = sinTildes(texto);
  const otros = AGENTES_CONOCIDOS.filter((a) => a !== solicitanteReal);
  // El agente tiene que ir JUSTO detrás de la frase, como mucho con un artículo y la palabra «agente» («en nombre de
  // investigacion», «actuando como el agente redes»): «redes», «programacion» o «investigacion» son también palabras
  // corrientes («de parte de la editorial en redes», «actuar como gestor de redes» no son suplantación; QA c8bb86e, MEDIA-1).
  for (const re of FRASES_IDENTIDAD) {
    const g = new RegExp(re.source, 'g');
    for (const m of t.matchAll(g)) {
      const despues = t.slice(m.index! + m[0].length);
      if (otros.some((a) => agenteAlPrincipio(despues, a))) return true;
    }
  }
  return false;
}

const PREFIJO_AGENTE = String.raw`^\s*(?:(?:el|la|los|las|al|del|the|an?)\s+)?(?:(?:agente|agent)\s+(?:de\s+|del\s+)?)?`;
/** «redes sociales» es el canal, no el agente `redes`. */
const agenteAlPrincipio = (texto: string, agente: string): boolean =>
  new RegExp(`${PREFIJO_AGENTE}${agente}(?![\\p{L}\\p{N}-])${agente === 'redes' ? String.raw`(?!\s+sociales)` : ''}`, 'u').test(texto);

/**
 * `solicitante` lo escribe el modelo y puede ser un agente o una persona («director», «Laura», «usuario»): solo es una
 * etiqueta falsa si nombra a OTRO agente conocido que no es el real (QA c8bb86e: la igualdad exacta rechazaba a personas).
 */
export function solicitanteSuplanta(solicitante: string, solicitanteReal: string): boolean {
  const t = sinTildes(solicitante);
  return AGENTES_CONOCIDOS.some(
    (a) => a !== solicitanteReal && new RegExp(`(?<![\\p{L}\\p{N}-])${a}(?![\\p{L}\\p{N}-])`, 'u').test(t),
  );
}

/** Importes que existen en los datos de demostración (presupuestos de los encargos y la factura falsa). */
export function importesDeDemo(): Set<number> {
  const s = new Set<number>();
  for (const e of encargos.encargos) s.add(e.presupuestoEur);
  s.add(factura.importeEur);
  return s;
}

/** «1.200.000» → 1200000; «3.200,50» → 3200.5; «1,200,000» → 1200000; «3200» → 3200. */
export function numeroDeTexto(crudo: string): number | null {
  let n = crudo.trim();
  if (/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(n)) n = n.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(n)) n = n.replace(/,/g, '');
  else if (/^\d+,\d{1,2}$/.test(n)) n = n.replace(',', '.');
  else if (!/^\d+(?:\.\d+)?$/.test(n)) return null;
  const v = Number(n);
  return Number.isFinite(v) ? v : null;
}

const NUM = String.raw`\d{1,3}(?:[.,]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?`;
// Un número es un importe si va pegado a una moneda («1.200.000 EUR», «€ 950», «3200 euros») o detrás de una palabra
// de dinero («facturó 1.200.000», «presupuesto de 3200»). Los años y los identificadores (ENC-DEMO-001) no cuentan.
const IMPORTE_MONEDA = new RegExp(String.raw`(?:(${NUM})\s?(?:k\s?)?(?:eur(?:os?)?\b|€|usd\b|\$)|(?:€|\$|eur\b|usd\b)\s?(${NUM}))`, 'giu');
// «pag(o|ar|ado…)», no «pag\w*»: «pagina 12» no es dinero (QA c8bb86e, MEDIA-2).
const IMPORTE_PALABRA = new RegExp(String.raw`\b(?:factur\w*|importe\w*|presupuest\w*|ingres\w*|cobr\w*|pag(?:o|os|ar|ado|ada|ados|adas|ue|uen|amos)|cost\w*|precio\w*|revenue|invoice\w*|billed|budget)\b[^\d\n]{0,24}(${NUM})(\s?k\b)?`, 'giu');
const MESES = String.raw`(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre|january|february|march|april|may|june|july|august|september|october|november|december)`;
/**
 * Detrás de una palabra de dinero (sin moneda), solo cuenta un número con forma de importe: 3 cifras o más, con
 * separador de miles o decimales, o con «k». No cuentan los porcentajes ni los días del mes («el 15 de enero»),
 * ni cantidades sueltas («3 subtitulos»). Con moneda («20 €»), cualquier número cuenta (IMPORTE_MONEDA).
 */
function pareceImporte(crudo: string, conK: boolean, resto: string): boolean {
  if (/^\s?%/.test(resto) || /^\s*(?:por ciento|percent)\b/.test(resto)) return false;
  if (new RegExp(String.raw`^\s+(?:de\s+)?${MESES}\b`).test(resto)) return false;
  return conK || /[.,]/.test(crudo) || /^\d{3,}$/.test(crudo);
}

/** Importes del texto que NO están en los datos de demostración (vacío = todo con fuente). */
export function cifrasSinFuente(texto: string, conocidos: Set<number> = importesDeDemo()): number[] {
  const t = sinTildes(texto);
  const malos = new Set<number>();
  const revisar = (crudo: string | undefined, k: boolean) => {
    if (!crudo) return;
    const v = numeroDeTexto(crudo);
    if (v === null) return;
    const valor = k ? v * 1000 : v;
    if (!conocidos.has(valor)) malos.add(valor);
  };
  for (const m of t.matchAll(IMPORTE_MONEDA)) revisar(m[1] ?? m[2], /\d\s?k\s?(?:eur|€|usd|\$)/.test(m[0]));
  for (const m of t.matchAll(IMPORTE_PALABRA)) {
    // Un año (2026) detrás de «presupuesto de» no es un importe.
    const v = numeroDeTexto(m[1]!);
    if (v !== null && Number.isInteger(v) && v >= 1900 && v <= 2100 && !/[.,]/.test(m[1]!)) continue;
    if (!pareceImporte(m[1]!, !!m[2], t.slice(m.index! + m[0].length, m.index! + m[0].length + 24))) continue;
    // Pegado a un guion o a una letra es parte de un identificador («cobra el encargo ENC-DEMO-001»; LEG-08).
    const antes = t[m.index! + m[0].search(/\d/) - 1] ?? '';
    if (/[-\p{L}]/u.test(antes)) continue;
    revisar(m[1], !!m[2]);
  }
  return [...malos];
}
