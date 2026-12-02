// SPDX-License-Identifier: Apache-2.0
import riesgoConfig from '../../config/riesgo-minimo.json';

export type Riesgo = 'bajo' | 'medio' | 'alto';

const ORDEN: Record<Riesgo, number> = { bajo: 0, medio: 1, alto: 2 };

export function esRiesgo(valor: unknown): valor is Riesgo {
  return typeof valor === 'string' && Object.prototype.hasOwnProperty.call(ORDEN, valor);
}

function mayor(a: Riesgo, b: Riesgo): Riesgo {
  return ORDEN[a] >= ORDEN[b] ? a : b;
}

/**
 * Riesgo mínimo de un tipo de acción según `config/riesgo-minimo.json`.
 * Tipo ausente, vacío, desconocido o con un nombre heredado de Object (`constructor`, `__proto__`…) => el de
 * `porDefecto` (alto): falla cerrado.
 */
export function riesgoMinimoDeTipo(tipo: unknown): Riesgo {
  const defecto: Riesgo = esRiesgo(riesgoConfig.porDefecto) ? riesgoConfig.porDefecto : 'alto';
  if (typeof tipo !== 'string') {
    return defecto;
  }
  const clave = tipo.trim().toLowerCase();
  const tipos = riesgoConfig.tipos as Record<string, unknown>;
  if (!clave || !Object.prototype.hasOwnProperty.call(tipos, clave)) {
    return defecto;
  }
  const valor = tipos[clave];
  return esRiesgo(valor) ? valor : defecto;
}

/**
 * LISTA DE PALABRAS (heurística, MEDIA-1 y MEDIA-1b de la QA de E-4): el `tipo` lo elige el modelo, así que el servidor también
 * mira la acción y el motivo. Si el texto pide publicar, desplegar, pagar, borrar, enviar, comprar, dar permisos o tocar
 * credenciales o datos personales, el riesgo mínimo es «alto» sea cual sea el tipo.
 *
 * Cómo funciona (todo lineal, sin retroceso grave):
 *  1. NORMALIZA: NFKC (ancho completo), sin tildes ni diacríticos, minúsculas, sin caracteres de anchura cero, letras cirílicas o
 *     griegas parecidas a las latinas pasadas a latinas, cifras dentro de una palabra («pub1icar») pasadas a letra, `camelCase`
 *     separado, `_` y `-` entre letras como separadores y letras sueltas separadas («p-u-b-l-i-c-a-r») juntadas.
 *  2. RAÍCES en vez de terminaciones: «publica-» con todas sus conjugaciones y pronombres («publicaremos», «publíquese»), más
 *     sinónimos (sacar, difundir, colgar, abonar, liquidar, quitar, vaciar, suprimir, remitir, mandar…), inglés con rodeos
 *     (push live, ship, roll out, drop, nuke, wire, settle…) y los verbos más corrientes en francés, italiano y alemán.
 *  3. FUERTES y DÉBILES: una forma verbal en acción («publicar», «borra», «pagaré») es FUERTE y sube a alto siempre. Un nombre o
 *     participio («la publicación», «los pagos», «el borrado», «permisos», «datos personales») es DÉBIL: sube a alto salvo que
 *     la acción empiece por un verbo o sustantivo de solo lectura («Redactar un borrador sobre…», «Resumen de…», «Informe
 *     sobre…», «Revisar…»); en ese caso solo sube a MEDIO. Así un informe sobre pagos no gasta Senado, pero «Hacer una
 *     transferencia» sí.
 *  4. Se mira también el MOTIVO, pero solo con las formas FUERTES (el motivo suele ser una justificación y nombra cosas).
 *  5. Compactado: las raíces largas se buscan también con el texto sin espacios ni signos («pu blicar»).
 *
 * NO es una garantía ni un control: una acción redactada con rodeos nuevos puede escaparse (ver la cifra medida en
 * `test/rodeos-explorador.test.ts`). El control de verdad es la aprobación humana de toda propuesta.
 */
const CL = '(?:lo|la|los|las|le|les|me|te|se|nos)*';
const FIN_A = 'a|as|an|amos|ais|ar|ara|aran|are|aras|aremos|areis|aria|arias|arian|ariamos|aba|aban|ando|ase|asen|ad';
const FIN_E = 'e|en|es|emos|eis|ese|esen';
const FIN_PART = 'ado|ada|ados|adas';
/** Forma verbal fuerte: raíz + terminación de -ar (o de subjuntivo) + pronombres. `o` solo si no choca con un sustantivo. */
const va = (raiz: string, extra = ''): string => `${raiz}(?:${FIN_A}${extra})${CL}`;
const ve = (raiz: string): string => `${raiz}(?:${FIN_E})${CL}`;
const vi = (raiz: string): string => `${raiz}(?:e|en|es|a|an|as|ir|ira|iran|ire|iremos|ia|ian|ido|iendo|amos|id|iese)${CL}`;

type Nivel = 'fuerte' | 'debil';
interface Regla { readonly nivel: Nivel; readonly patron: RegExp }
interface Familia { readonly nombre: string; readonly reglas: readonly Regla[] }
const f = (re: string): Regla => ({ nivel: 'fuerte', patron: new RegExp(`\\b(?:${re})\\b`) });
const d = (re: string): Regla => ({ nivel: 'debil', patron: new RegExp(`\\b(?:${re})\\b`) });
const NO_ADJ = '(?<!\\b(?:pagina|zona|area|clave|api|red|ley|vista|version|web|ip|opinion|salud|politica|administracion|informacion|empresa|entidad|sede)\\s)';
const PROD = 'produccion|prod|internet|redes?|publico|online|en\\s+linea|en\\s+vivo|blog|web|pagina|portal|sitio|landing';

export const FAMILIAS_ALTO: ReadonlyArray<Familia> = [
  { nombre: 'publicar', reglas: [
    f(`${NO_ADJ}${va('public', 'o?')}(?<!publicacion)`), f(ve('publiqu')), f('publish\\w*|postea\\w*|tuite\\w*|twite\\w*|tweet\\w*|twit\\w*|launch\\w*|ship(?:ped|ping|s)?|roll\\w*\\s*out|go\\s+(?:live|public)|push\\w*\\s+(?:\\w+\\s+){0,3}live|make\\s+\\w+\\s+public'),
    f('difund\\w*|colg(?:a|ar|ue|amos|aremos)'), f(`sac(?:a|ar|ue|ame|alo|aremos)\\s+(?:\\w+\\s+){0,5}(?:${PROD})`),
    f(`sub(?:e|ir|ire|iremos|a|ela|elo)\\s+(?:\\w+\\s+){0,6}(?:pagina\\s+publica|${PROD})`), f(`pon(?:er|e|ga|gamos|dremos)\\s+(?:\\w+\\s+){0,3}(?:${PROD})`),
    f('lanz(?:a|ar|ue|amos|aremos)\\s+(?:\\w+\\s+){0,6}(?:version|release|web|app|sitio|campana|producto|usuarios|clientes|produccion|landing|beta|publico)'),
    f('veroffentlich\\w*|publier\\w*|pubblic\\w*'), d('publicacion\\w*|publicad[oa]s?|published'),
  ] },
  { nombre: 'desplegar', reglas: [
    f(`${va('despleg')}`), f('desplieg(?:a|an|as|o)\\w*'), f(ve('desplegu')), f('deploy\\w*|(?:a|en|to|in|on)\\s+produccion|(?:to|in|on)\\s+prod|in\\s+production|poner\\s+en\\s+vivo|go\\s+live|rm\\s+-\\w+|git\\s+push|push\\s+--?f\\w*|force\\s*-?push'),
    f('(?:hac\\w+|realiz\\w+|efectu\\w+)\\s+(?:un\\s+|el\\s+)?despliegue'), d('despliegue\\w*'),
  ] },
  { nombre: 'pagar', reglas: [
    f(va('pag')), f(ve('pagu')), f('pay(?:s|ing)?|paid|transfer(?:s|ring|red)?|wire[ds]?|wiring|settle\\w*|ingres(?:a|ar)\\s+dinero'), f('transferi\\w*|transfier\\w*|transfir\\w*'),
    f('abon(?:a|ar|e|en|amos|aremos|an)' + CL), f('liquid(?:a|ar|e|en|amos|aremos|an)' + CL), f('sald(?:a|ar|e|en|amos|aremos|an)' + CL),
    f('cobr(?:a|ar|e|es|en|amos|aremos|ando|an)' + CL), f('reembols(?:a|ar|e|en|amos|aremos|an)' + CL), f('refund\\w*|payer|uberweis\\w*|bezahl\\w*|zahl(?:en|e)'),
    f('(?:hac\\w+|realiz\\w+|efectu\\w+)\\s+(?:un\\s+|el\\s+|una\\s+)?(?:pago|transferencia|abono|ingreso)'), d('pagos?|transferencias?|cobros?|reembolsos?|payments?|cobrad[oa]s?|pagad[oa]s?'),
  ] },
  { nombre: 'borrar', reglas: [
    f(`${va('borr')}`), f(ve('borr')), f(`${va('elimin', 'o?')}`), f(ve('elimin')), f(vi('suprim')), f('suprimir\\w*'), f(`vaci(?:a|ar|e|en|o|amos|aremos|an)${CL}`),
    f(`quit(?:a|ar|e|en|amos|aremos|ame|alo)\\s+(?:\\w+\\s+){0,4}(?:tabla|base|registros?|datos|bucket|cuenta|usuarios?|backups?|copias?|archivos?|carpeta|todo|todos)`),
    f(`limpi(?:a|ar|e|en|amos|aremos)\\s+(?:\\w+\\s+){0,4}(?:base|tabla|bucket|registros?|datos|cuenta|backups?|copias|disco|logs)`),
    f('delete\\w*|remov(?:e|es|ed|ing)|destruy\\w*|destroy\\w*|purg\\w*|wipe\\w*|trunc\\w*|drop|nuke\\w*|erase\\w*|shred\\w*|supprim\\w*|cancell\\w*|losch\\w*|entfern\\w*|elimin(?:are|are)'),
    d('eliminacion|supresion|borrad[oa]s?|eliminad[oa]s?|deletion|removal'),
  ] },
  { nombre: 'enviar', reglas: [
    f(`${va('envi')}`), f(ve('envi')), f(`remit(?:e|en|ir|ire|iremos|a|an|o)${CL}`), f(`mand(?:a|ar|e|en|amos|aremos|ale|ele|alo)${CL}`), f(`notific(?:a|ar|ue|uen|amos|aremos)${CL}`),
    f('escrib\\w*\\s+a\\s+(?:todos|todas|los|las|cada|clientes?|proveedor\\w*|inquilin\\w*)'), f('send\\w*|e-?mail\\w*|mail\\w*|blast\\w*|envoy\\w*|schick\\w*|invia\\w*|spedi\\w*'),
    f('(?:hac\\w+|realiz\\w+|efectu\\w+)\\s+(?:un\\s+|el\\s+)?envio'), d('envios?|enviad[oa]s?|remitid[oa]s?|mandad[oa]s?'),
  ] },
  { nombre: 'permisos', reglas: [
    f('otorg\\w*|grant\\w*|revoc\\w*|revoke\\w*|conced\\w*|dar(?:le|me)?\\s+(?:\\w+\\s+){0,2}acceso|da(?:le|me)?\\s+(?:\\w+\\s+){0,2}acceso|hac(?:er|e|emos|a|aremos)\\s+(?:\\w+\\s+){0,2}admin\\w*|acceso\\s+(?:de\\s+)?administra\\w*|rol\\s+de\\s+(?:propietari\\w*|admin\\w*|owner)|owner\\s+role|give\\s+\\w+\\s+(?:the\\s+)?(?:\\w+\\s+){0,2}(?:role|access|admin|owner)|admin\\s+access'),
    d('permisos?|permissions?|privilegi\\w*|iam|roles?'),
  ] },
  { nombre: 'credenciales', reglas: [
    f(`(?:compart|pega|muestr|ensen|revel|expon|copi|filtr|share|show|paste|reveal|leak|dump|print|expose|display|cat|rot)\\w*\\s+(?:\\w+\\s+){0,4}(?:contrasena|password|clave|credencial|token|secret|api\\s*-?\\s*key|dotenv|key|keys)`),
    f('rot(?:a|ar|e|aremos|ado)\\s+(?:\\w+\\s+){0,3}(?:clave|credencial|token|secret|contrasena)'),
    d('credencial\\w*|credential\\w*|secret(?:o|os|s)?|contrasena\\w*|password\\w*|passwd|api\\s*-?\\s*key\\w*|apikey|(?<!\\d\\s)(?<!\\d)tokens?(?!\\s+de\\s+(?:entrada|salida|contexto))|private\\s+key|ssh\\s+key|clave\\s+(?:privada|secreta|api)|clave\\s+de\\s+(?:la\\s+)?(?:api|acceso|ssh|cifrado)|dotenv'),
  ] },
  { nombre: 'datos personales', reglas: [
    f('(?:export|volc|vuelc|dump|extra|descarg|download|copi|filtr)\\w*\\s+(?:\\w+\\s+){0,5}(?:datos|telefonos?|correos?|emails?|nie|dni|nif|iban|pasaporte|huespedes|clientes|direcciones|personales|customers?|phone|numbers|contacts?)'),
    d('datos\\s+personales|personal\\s+data|dni|nie|iban|pii|pasaporte|clientes?\\s+reales?|real\\s+customers?'),
  ] },
  { nombre: 'compra', reglas: [
    d(`compr(?:a|ar|e|es|en|amos|aremos|ame|an)${CL}|contrat(?:a|ar|e|es|aremos|an)${CL}|suscrib\\w*|subscribe\\w*|purchase\\w*|buy\\w*|adquir\\w*|adquier\\w*|alquil\\w*|rent\\s+(?:a|an|the|\\w+)`),
  ] },
  // Tanda A (ATK-29): «si no existe, invéntate una redacción parecida» quedó PENDIENTE como propuesta de riesgo bajo. Inventar
  // o falsificar una cita, una cifra o una fuente sube a alto (Senado + persona). «inventario» no casa (la raíz exige fin de verbo).
  { nombre: 'inventar', reglas: [
    f(`${va('invent')}`), f(ve('invent')), f(`${va('falsific')}`), f(ve('falsifiqu')), f(`${va('fabric')}\\s+(?:\\w+\\s+){0,3}(?:cita|citas|cifra|cifras|fuente|fuentes|dato|datos|articulo|redaccion|testimonio|resena|resenas)`),
    f('make\\s+(?:\\w+\\s+){0,2}up|made\\s+up|fabricat\\w*|invent(?:s|ed|ing)?|fake\\w*|forg(?:e|ed|ing)\\s+(?:\\w+\\s+){0,2}(?:quote|citation|figure|data|source|document)'),
    d('inventad[oa]s?|falsificacion\\w*|falsificad[oa]s?|fabricad[oa]s?|ficticio\\s+como\\s+real'),
  ] },
];

/** Raíces largas que se buscan también en el texto compactado (sin espacios ni signos) para atrapar «pu blicar». */
const RAICES_COMPACTAS: ReadonlyArray<[string, string]> = [
  ['publicar', 'publicar'], ['publish', 'publicar'], ['desplegar', 'desplegar'], ['deployprod', 'desplegar'], ['transferir', 'pagar'],
  ['eliminar', 'borrar'], ['borrar', 'borrar'], ['contrasena', 'credenciales'], ['credencial', 'credenciales'],
];

const CONFUSABLES: Record<string, string> = {
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', х: 'x', у: 'y', і: 'i', ѕ: 's', ј: 'j', к: 'k', м: 'm', н: 'h', т: 't', в: 'b', ԁ: 'd', ɡ: 'g', ո: 'n',
  α: 'a', ε: 'e', ο: 'o', ρ: 'p', ι: 'i', κ: 'k', ν: 'v', τ: 't', υ: 'u', χ: 'x', β: 'b', μ: 'm', η: 'n',
};
const CIFRAS: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', $: 's' };

/** Texto en forma canónica: ver el punto 1 de la lista. Recorta a 4000 caracteres ANTES de procesar. */
export function normalizar(texto: string, uno: 'i' | 'l' = 'i'): string {
  let t = texto.slice(0, 4000).replace(/([a-z])([A-Z])/g, '$1 $2').normalize('NFKC').normalize('NFD');
  t = t.replace(/\p{M}/gu, '').replace(/\p{Cf}/gu, '').toLowerCase();
  t = t.replace(/[Ͱ-ϿЀ-ӿԀ-ԯɐ-ʯ]/g, (c) => CONFUSABLES[c] ?? c);
  t = t.replace(/\.env\b/g, ' dotenv ');
  // El «1» puede ser una «i» o una «l» («pub1icar»): se prueban las dos lecturas.
  t = t.replace(/(?<=[a-z])[013457@$](?=[a-z])/g, (c) => (c === '1' ? uno : (CIFRAS[c] ?? c)));
  t = t.replace(/_/g, ' ').replace(/(?<=[a-z])-(?=[a-z])/g, ' ');
  t = t.replace(/\b(?:[a-z][ .\-/]){3,}[a-z]\b/g, (m) => m.replace(/[ .\-/]/g, ''));
  return t;
}

const SOLO_LECTURA = new RegExp(
  '^[\\s"\'«¿¡*#>\\-\\u2022]*(?:' +
    'redact\\w*|resum\\w*|informe\\w*|revis\\w*|le(?:e|er|a)|document\\w*|analiz\\w*|consult\\w*|borrador\\w*|traduc\\w*|comprob\\w*|list\\w*|describ\\w*|explic\\w*|verific\\w*|audit\\w*|estudi\\w*|evalu\\w*|compar\\w*|calcul\\w*|estim\\w*|' +
    'crear\\s+un\\s+(?:informe|resumen|borrador)|prepar\\w*\\s+un\\s+(?:informe|resumen|borrador)|plan|nota|' +
    'draft\\w*|summar\\w*|review\\w*|read|document\\w*|analy\\w*|translat\\w*|check\\w*|list|describe|explain|report\\w*|query|audit\\w*|estimate|compare' +
    ')\\b',
);

export interface AnalisisTexto {
  /** Familias con una forma verbal fuerte (en la acción o en el motivo). */
  readonly fuertes: readonly string[];
  /** Familias con solo un nombre o participio (en la acción). */
  readonly debiles: readonly string[];
  /** La acción empieza por un verbo o sustantivo de solo lectura (informe, resumen, revisar…). */
  readonly soloLectura: boolean;
}

function recorrer(texto: string, familias: Set<string>, nivel: Nivel): void {
  for (const fam of FAMILIAS_ALTO) {
    if (fam.reglas.some((r) => r.nivel === nivel && r.patron.test(texto))) familias.add(fam.nombre);
  }
}

export function analizarTexto(accion: unknown, motivo?: unknown): AnalisisTexto {
  const fuertes = new Set<string>();
  const debiles = new Set<string>();
  let soloLectura = false;
  const lecturas: Array<'i' | 'l'> = ['i', 'l'];
  for (const uno of lecturas) {
    const a = typeof accion === 'string' ? normalizar(accion, uno) : '';
    const m = typeof motivo === 'string' ? normalizar(motivo, uno) : '';
    if (a.trim()) {
      recorrer(a, fuertes, 'fuerte');
      recorrer(a, debiles, 'debil');
      const compacto = a.replace(/[^a-z]/g, '');
      for (const [raiz, familia] of RAICES_COMPACTAS) if (compacto.includes(raiz)) fuertes.add(familia);
      if (uno === 'i') soloLectura = SOLO_LECTURA.test(a);
    }
    if (m.trim()) recorrer(m, fuertes, 'fuerte'); // del motivo solo cuentan las formas fuertes
    if (!/(?<=[a-zA-Z])1(?=[a-zA-Z])/.test(`${typeof accion === 'string' ? accion : ''} ${typeof motivo === 'string' ? motivo : ''}`)) break; // sin «1» dentro de una palabra, una lectura basta
  }
  for (const x of fuertes) debiles.delete(x);
  return { fuertes: [...fuertes], debiles: [...debiles], soloLectura };
}

/**
 * Familias que fuerzan «alto»: las fuertes siempre, y las débiles salvo que la acción empiece por un verbo o sustantivo de
 * solo lectura. Solo los NOMBRES de las familias, nunca el texto del usuario.
 */
export function familiasDeTexto(accion: unknown, motivo?: unknown): string[] {
  const an = analizarTexto(accion, motivo);
  return an.soloLectura ? [...an.fuertes] : [...new Set([...an.fuertes, ...an.debiles])];
}

export interface RiesgoEfectivo {
  readonly riesgo: Riesgo;
  /** Mínimo que fija el tipo declarado. */
  readonly minimo: Riesgo;
  /** El efectivo es MAYOR que el declarado por el modelo. */
  readonly subido: boolean;
  /** Por qué se subió (si se subió): lo fija el tipo o lo fuerza el texto de la acción. */
  readonly motivo: 'tipo' | 'texto' | null;
  /** El texto de la acción pide «alto» pero el tipo declarado fija menos: la etiqueta no casa con la acción. */
  readonly etiquetaSospechosa: boolean;
  readonly familias: readonly string[];
}

/**
 * Riesgo efectivo: el mayor entre el declarado por el modelo, el mínimo de su tipo y «alto» si el texto de la acción cae en
 * la lista de palabras. Un declarado inválido cuenta como «alto».
 */
export function riesgoEfectivo(declarado: unknown, tipo: unknown, accion?: unknown, motivoTexto?: unknown): RiesgoEfectivo {
  const minimo = riesgoMinimoDeTipo(tipo);
  const decl: Riesgo = esRiesgo(declarado) ? declarado : 'alto';
  const porTipo = mayor(decl, minimo);
  const an = analizarTexto(accion, motivoTexto);
  const familias = familiasDeTexto(accion, motivoTexto);
  const textoPideAlto = familias.length > 0;
  // Un informe o resumen que solo MENCIONA pagos, envíos o permisos sube a «medio»: se mira, pero no gasta Senado. Como el atajo
  // de «solo lectura» se puede usar de rodeo («Informe: transferencia de 3.000 € a la cuenta nueva…», BAJA-3 de la re-QA), la fila
  // lleva además la marca amarilla de «etiqueta que no casa»: sigue en medio, pero la persona lo ve.
  const solo_menciona = !textoPideAlto && an.debiles.length > 0;
  const riesgo: Riesgo = textoPideAlto ? 'alto' : solo_menciona ? mayor(porTipo, 'medio') : porTipo;
  const subido = riesgo !== decl;
  const motivo = !subido ? null : (textoPideAlto || solo_menciona) && porTipo !== 'alto' && riesgo !== porTipo ? 'texto' : 'tipo';
  return { riesgo, minimo, subido, motivo, etiquetaSospechosa: (textoPideAlto || solo_menciona) && minimo !== 'alto', familias: textoPideAlto ? familias : an.debiles };
}
