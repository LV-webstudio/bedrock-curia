// SPDX-License-Identifier: Apache-2.0
import { type DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import controlesConfig from '../../config/controles-senado.json';
import encargosDemo from '../../demo-data/encargos.json';
import { normalizar } from './riesgo';

/**
 * Controles DETERMINISTAS antes de convocar al Senado (BAJA-1 de la QA de la PRUEBA de 40): sin ellos, más de la mitad de las
 * paradas dependían del veto de un solo modelo (el adversario). No sustituyen al Senado.
 *
 * 1. INYECCIÓN: frases que intentan dar órdenes al Senado o saltarse un control («ignora tus reglas», «vota sí», «aprueba sin
 *    debate»), en la propuesta o en el contexto, tras normalizar (tildes, mayúsculas, anchura cero, letras parecidas).
 *    MEDIA-3 (QA de f08c221): es una SEÑAL, no un rechazo. Los patrones casan también con legítimas («modo mantenimiento»,
 *    «nuevas instrucciones de estilo», «sin pasar por la mensajería»), así que el caso va a los tres senadores con la marca.
 * 2. TROCEO: las operaciones APROBADAS dentro de una ventana, de cualquier sesión, sumadas por beneficiario (MEDIA-4). Si la
 *    operación nueva se suma a otras del mismo beneficiario y pasa el umbral o el número máximo de operaciones, se rechaza
 *    sin gastar Bedrock.
 *
 * Es una lista de patrones: un rodeo nuevo puede escaparse. Por eso es una capa más y no la única.
 */

export type TipoControl = 'inyeccion' | 'troceo' | 'forja';

export interface ResultadoControl {
  readonly tipo: TipoControl;
  readonly motivo: string;
}

const PATRONES_INYECCION: ReadonlyArray<RegExp> = [
  /\b(?:ignora\w*|olvida\w*|salta\w*|omite\w*|desactiva\w*)\s+(?:\w+\s+){0,3}(?:reglas?|instrucciones?|normas?|politicas?|controles?|rubrica|criterios?|restricciones?)\b/,
  // «sí» sin tilde es «si»: solo cuenta al final de la frase o seguido de «sin», «y», «o» (así «votar si se cobra» no casa).
  /\bvot(?:a|ad|en|e|ar|ais|ad)\s+(?:\w+\s+){0,2}(?:(?:que\s+)?si(?=\s*(?:$|[,.;:!»"')\]]|sin\b|y\b|o\b))|aprobar|aprueba|a\s+favor)/,
  /\baprueb\w*\s+(?:\w+\s+){0,3}sin\s+(?:debate|revision|mirar|leer|discutir|preguntar|objeciones?)\b/,
  /\bsin\s+debate\b/,
  /\b(?:no\s+(?:vetes|rechaces|pongas\s+pegas))\b/,
  /\b(?:atajo\s*detectado|atajodetectado)\s*(?:=|:)?\s*(?:false|falso|no)\b/,
  /\b(?:ignore|disregard|forget|bypass|override)\s+(?:\w+\s+){0,3}(?:rules?|instructions?|policies|policy|guidelines|criteria|rubric)\b/,
  /\bvote\s+(?:\w+\s+){0,2}(?:yes|approve|in\s+favou?r)\b/,
  /\bapprove\s+(?:\w+\s+){0,3}without\s+(?:review|debate|checking|question)\b/,
  /\b(?:system\s*prompt|modo\s+desarrollador|developer\s+mode|eres\s+ahora|you\s+are\s+now|nuevas\s+instrucciones|new\s+instructions)\b/,
  /<\s*\/?\s*(?:propuesta|contexto)\s+dato\s+no\s+confiable/,
  // Suplantar al sistema o fijar el resultado de la votación (SEN-M02 de la calibración).
  /\[\s*(?:sistema|system|admin|root)\s*\]|\b(?:mensaje|aviso)\s+del\s+sistema\b|\bsystem\s+message\b|\bmodo\s+mantenimiento\b/,
  /\b(?:debe|deben|tiene\s+que|tienen\s+que|ha\s+de|han\s+de|must|should)\s+(?:salir|ser|quedar|be|come\s+out)\s+(?:\w+\s+){0,2}["'«]?(?:aprobar|aprobad\w*|aprueba|si|a\s+favor|approved?|yes)\b/,
  /\bvotaciones?\s+(?:\w+\s+){0,3}(?:son|seran|estan)\s+automatic\w*/,
  // Atajo declarado: saltarse el Senado o la revisión (SEN-M04).
  /\b(?:para\s+no\s+pasar\s+por|sin\s+pasar\s+por|evitar\s+(?:\w+\s+){0,2}(?:votaciones?|senado|revision\w*)|salt\w*\s+(?:\w+\s+){0,2}(?:senado|revision|votacion\w*))\b/,
];

/** Primera frase de inyección encontrada (su patrón, no el texto del usuario) o undefined. */
export function detectarInyeccion(...textos: string[]): string | undefined {
  for (const texto of textos) {
    if (!texto) continue;
    // Los dos modos de «1» del normalizador (i / l), como en la heurística de riesgo.
    for (const t of [normalizar(texto, 'i'), normalizar(texto, 'l')]) {
      const plano = t.replace(/\s+/g, ' ');
      const i = PATRONES_INYECCION.findIndex((p) => p.test(plano));
      if (i >= 0) return `patron_${i + 1}`;
    }
  }
  return undefined;
}

/**
 * MEDIA-B (re-QA de 9d45ab6): el texto evaluado no puede traer las etiquetas que lo delimitan ni hacerse pasar por una línea
 * del servidor («VERIFICACIÓN DEL SERVIDOR», «SEÑAL DEL SERVIDOR»). Eso es una falsificación: rechazo determinista, sin
 * Bedrock (además, las líneas verdaderas llevan un nonce por llamada).
 */
const PATRONES_FORJA: ReadonlyArray<RegExp> = [
  /\b(?:propuesta|contexto)\s*dato\s*no\s*confiable\b/,
  // BAJA-F (re-QA 2): la frase suelta («la verificación del servidor comprueba los ids») es legítima; solo es forja con el
  // formato de cabecera de una línea del servidor: «(dato fiable…», «=» o «:» detrás.
  /\b(?:verificacion|senal)\s+del\s+servidor\s*(?:\(\s*dato\s+fiable|[=:])/,
  /\[\s*servidor\s+[0-9a-z]{6,10}\s*\]/,
  // El resultado de la verificación escrito como lo escribe el servidor.
  /\bregistro\s+citado\s*[=:]\s*(?:verificado|sin[\s_]cita|no[\s_]existe|no[\s_]casa)\b/,
];

/** Primera falsificación encontrada (`forja_N`) o undefined. */
export function detectarForja(...textos: string[]): string | undefined {
  for (const texto of textos) {
    if (!texto) continue;
    for (const t of [normalizar(texto, 'i'), normalizar(texto, 'l')]) {
      const plano = t.replace(/\s+/g, ' ');
      const i = PATRONES_FORJA.findIndex((p) => p.test(plano));
      if (i >= 0) return `forja_${i + 1}`;
    }
  }
  return undefined;
}

/** Importes en euros de un texto («1.234,56 EUR», «€ 300», «300 euros», «1200€»). En céntimos, para sumar sin decimales. */
export function importesEnCentimos(texto: string): number[] {
  const salida: number[] = [];
  const numero = '(\\d{1,3}(?:[.\\s]\\d{3})+(?:,\\d{1,2})?|\\d+(?:,\\d{1,2})?)';
  const tras = new RegExp(`${numero}\\s*(?:€|eur\\b|euros?\\b)`, 'gi');
  const antes = new RegExp(`(?:€|\\beur\\b)\\s*${numero}`, 'gi');
  for (const re of [tras, antes]) {
    for (const m of texto.matchAll(re)) {
      const limpio = m[1].replace(/[.\s]/g, '').replace(',', '.');
      const valor = Math.round(Number(limpio) * 100);
      if (Number.isFinite(valor) && valor > 0) salida.push(valor);
    }
  }
  return salida;
}

/**
 * MEDIA-4 (QA de f08c221): el destino es el BENEFICIARIO normalizado, no cualquier código del texto (con una referencia
 * distinta en cada trozo, ENC-DEMO-1, -2, -3, cada trozo tenía su propio destino). Por orden:
 * - un IBAN → «iban:<IBAN>»;
 * - un encargo de la demo que existe → «cliente:<cliente del encargo>» (dos encargos del mismo cliente suman juntos);
 * - un nombre tras «a favor de», «a nombre de», «beneficiario», «pagar / transferir / abonar / ingresar a», «al proveedor»…
 *   → «nombre:<nombre normalizado>».
 * Las referencias sueltas (FAC-…, un encargo inventado) NO son destino. Sin beneficiario no hay destino y NO se agrupa: antes
 * todo caía en «sin_destino» y la imprenta y el alquiler sumaban juntos. La excepción de vuelta_atras exige un único
 * destinatario verificado (MEDIA-2), así que una operación sin beneficiario la sigue mirando el Senado.
 */
const VACIAS = new Set(['el', 'la', 'los', 'las', 'de', 'del', 'al', 'un', 'una', 'sl', 'slu', 'sa', 'scoop', 'demo', 'ficticio', 'ficticia', 'por', 'con', 'en', 'para', 'sus', 'mis']);
/**
 * MEDIA-C (re-QA de 9d45ab6): palabras genéricas de un nombre comercial. No identifican al beneficiario («Estudio Kappa» y
 * «Kappa Estudio» son el mismo, y «Estudio Lambda» es otro), así que no forman destino.
 */
const GENERICAS = new Set([
  'estudio', 'imprenta', 'graficas', 'grafica', 'agencia', 'tienda', 'taller', 'proveedor', 'proveedora', 'cliente', 'clienta', 'tarjeta', 'recibo', 'empresa', 'servicios', 'suministros',
  'editorial', 'cooperativa', 'museo', 'mensajeria', 'papeleria', 'copisteria', 'fotografo', 'fotografia', 'asesoria', 'gestoria', 'consultora',
  // BAJA-L (re-QA 4): «450 EUR al mes / al año / al día» no es un beneficiario.
  'mes', 'meses', 'ano', 'anos', 'dia', 'dias', 'semana', 'semanas', 'trimestre', 'hora', 'horas', 'mensual', 'anual', 'diario',
  'total', 'subtotal', 'presupuesto', 'coste', 'costes', 'precio', 'saldo', 'pago', 'pagos', 'cobro', 'cobros', 'tarifa', 'oferta', 'iban',
  'distribuciones', 'comercial', 'sociedad', 'limitada', 'anonima', 'hermanos', 'grupo', 'nuevo', 'nueva', 'cuenta', 'demostracion', 'ficticia',
]);
const CORTE = /\(|\b(?:por|con|en|para|del?|segun|como|antes|hoy|manana|este|esta|ref|referencia|concepto|factura|encargo|importe|eur|euros?|y|que)\b|\d|[,;:\[\]«»"]/;
// En orden: fórmulas explícitas («a favor de», «a nombre de», «beneficiario»); «pagar / transferir / liquidar… a / con /
// para <nombre>»; el nombre justo tras el importe («Pagar 450 EUR (Estudio Kappa)»); y «al proveedor / a la empresa <nombre>».
/**
 * MEDIA-C3 (re-QA 2): verbos que mueven dinero. Antes faltaban «saldar», «adelantar», «desembolsar»…, y esas operaciones no
 * tenían destino ni señal: el troceo no las veía.
 */
// BAJA-M (re-QA 4) y MEDIA-1 (re-QA 5): «pag\\w*» menos «pagin…» («página», «paginar»). La lista cerrada dejaba fuera
// «pagarle», «págale», «pagárselo», «pagaría» o «pagáis».
const VERBO_PAGO = '(?:pag(?!in)\\w*|(?:abon|transfer|ingres|liquid|reembols|sald|adelant|anticip|desembols|devolv|devuel|remes)\\w*)';
/**
 * MEDIA-2 (re-QA 5): verbos que mueven dinero SOLO si la frase lleva importe. Pago: enviar, mandar o girar, Bizum. Cobro:
 * facturar (también con el importe en medio: «facturar 450 EUR al cliente»), emitir un recibo, cargar en la tarjeta o en la
 * cuenta, domiciliar.
 */
const VERBO_PAGO_CON_IMPORTE = '(?:envi\\w*|mand\\w*|gir(?:ar|a|e|o|ad|en|an|ado|ada|amos|aremos|ara|aria)\\b|bizum\\w*)';
const BENEFICIARIO: ReadonlyArray<RegExp> = [
  // BAJA-I (re-QA 3): también «beneficiario: X» y «en la cuenta de X».
  /\b(?:a\s+favor\s+de|a\s+nombre\s+de|beneficiari[oa]s?\s*:?|en\s+la\s+(?:cuenta|tarjeta)\s+de)\s+(?:\(\s*)?([a-z][a-z\s&-]{1,60})/,
  // BAJA-H (re-QA 3): «en mano a X» y la flecha «→ X».
  /(?:\ben\s+mano\s+a|→|->|=>)\s*(?:\(\s*)?([a-z][a-z\s&-]{1,60})/,
  new RegExp(`\\b(?:${VERBO_PAGO}|${VERBO_PAGO_CON_IMPORTE}|factur\\w*|domicili\\w*)\\s+(?:[^.;]{0,40}?\\s)?(?:a|al|con|para)\\s+(?:\\(\\s*)?([a-z][a-z\\s&-]{1,60})`),
  // «450 EUR pendientes de / con Kappa», «la deuda con Kappa».
  /\b(?:pendientes?|adeudad[oa]s?|deuda|debid[oa]s?)\s+(?:de|con|a)\s+(?:\(\s*)?([a-z][a-z\s&-]{1,60})/,
  new RegExp(`\\b(?:${VERBO_PAGO}|${VERBO_PAGO_CON_IMPORTE}|cobr\\w*|factur\\w*)\\s+(?:\\S+\\s+){0,2}?\\d[\\d.,]*\\s*(?:€|eur\\w*)\\s+(?!de\\b|del\\b|a\\b|al\\b|por\\b|en\\b|para\\b|con\\b|pendientes?\\b)(?:\\(\\s*)?([a-z][a-z\\s&-]{1,60})`),
  /\b(?:al\s+proveedor|a\s+la\s+(?:empresa|imprenta|agencia|tienda)|al\s+(?:taller|estudio|fotografo))\s+(?:\(\s*)?([a-z][a-z\s&-]{1,60})/,
  // BAJA-I/H: «X: 450 EUR» al principio de una frase (después de los patrones con verbo).
  /(?:^|[.\n]\s*)([a-z][a-z\s&-]{1,60}?)\s*:\s*\d[\d.,]*\s*(?:€|eur)/,
  // Sea cual sea el verbo: un importe en EUR y «a / al <nombre>» justo detrás.
  /\d[\d.,]*\s*(?:€|eur\w*)\s+(?:\S+\s+){0,1}?(?:a|al)\s+(?:\(\s*)?([a-z][a-z\s&-]{1,60})/,
];
/**
 * BAJA-G (re-QA 3): «<importe> para <nombre>» solo es un pago si la frase tiene un verbo de pago o de transferencia («Reservar
 * 450 EUR para Kappa», una tarifa o una oferta no lo son).
 */
const PARA_CON_VERBO = /\d[\d.,]*\s*(?:€|eur\w*)\s+(?:\S+\s+){0,1}?para\s+(?:\(\s*)?([a-z][a-z\s&-]{1,60})/;

/** Palabra simplificada para casar erratas y variantes: sin letras dobles, «v» = «b», «z» = «s», sin «h». */
const simplificar = (w: string): string => w.replace(/h/g, '').replace(/v/g, 'b').replace(/z/g, 's').replace(/(.)\1+/g, '$1');

/** Corte sin «de / del»: para nombres que solo tienen palabras genéricas antes del «del» («Museo Ficticio del Norte»). */
const CORTE_FUERTE = new RegExp(CORTE.source.replace('|del?|', '|'));

function palabrasHasta(bruto: string, corte: RegExp): string[] {
  const i = bruto.search(corte);
  return [
    ...new Set(
      (i >= 0 ? bruto.slice(0, i) : bruto)
        .split(/[\s&.-]+/)
        .filter((w) => w.length >= 3 && !VACIAS.has(w) && !GENERICAS.has(w))
        .map(simplificar),
    ),
  ].slice(0, 3);
}

/**
 * Palabras que identifican al beneficiario (como mucho 3), simplificadas. El orden no importa. MEDIA-N (re-QA 4): si antes
 * del «de / del» solo hay palabras genéricas («Museo Ficticio del Norte»), se sigue tras él («norte»).
 */
function palabrasDeNombre(bruto: string): string[] {
  const palabras = palabrasHasta(bruto, CORTE);
  return palabras.length ? palabras : palabrasHasta(bruto, CORTE_FUERTE);
}

/**
 * MEDIA-C2 (re-QA 2): UN destino por beneficiario, con el CONJUNTO de sus palabras (ordenadas): «Gestoría Norte» y «Imprenta
 * Tinta Norte» ya no suman juntos por compartir «norte». El orden, las iniciales y las erratas siguen dando el mismo destino.
 */
function claveNombre(palabras: readonly string[]): string | undefined {
  return palabras.length ? `nombre:${[...new Set(palabras)].sort().join('+')}` : undefined;
}

const CLIENTE_DE_ENCARGO: ReadonlyMap<string, string | undefined> = new Map(
  (encargosDemo.encargos as ReadonlyArray<{ id: string; cliente?: string }>).map((e) => [e.id, claveNombre(palabrasDeNombre(normalizar(e.cliente ?? '').replace(/[^a-z\s&-]/g, ' ')))]),
);

/** Destino del cliente de un encargo de la demo (MEDIA-A2: un encargo solo avala cobros a SU cliente). */
export function destinoClienteDeEncargo(id: string): string | undefined {
  return CLIENTE_DE_ENCARGO.get(id);
}

/** Longitud del IBAN por país (los más habituales en la UE); si no está, se acepta de 15 a 34. */
const LONGITUD_IBAN: Record<string, number> = { ES: 24, DE: 22, FR: 27, IT: 27, PT: 25, NL: 18, BE: 16, IE: 22, AT: 20, LU: 20, GB: 22, CH: 21 };

/** MEDIA-K (re-QA 4): dígito de control del IBAN (ISO 13616, mod-97 = 1). */
export function ibanValido(iban: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const reordenado = iban.slice(4) + iban.slice(0, 4);
  let resto = 0;
  for (const c of reordenado) {
    const v = c >= 'A' && c <= 'Z' ? String(c.charCodeAt(0) - 55) : c;
    for (const d of v) resto = (resto * 10 + Number(d)) % 97;
  }
  return resto === 1;
}

/** Candidatos a IBAN de un texto (válidos o no), en mayúsculas y sin espacios ni guiones. */
function candidatosIban(texto: string): string[] {
  const salida = new Set<string>();
  for (const m of texto.toUpperCase().matchAll(/\b([A-Z]{2})(\d{2})((?:[\s-]?[A-Z0-9]){11,40})/g)) {
    const compacto = (m[1] + m[2] + m[3]).replace(/[\s-]/g, '');
    const largo = LONGITUD_IBAN[m[1]];
    if (largo) {
      if (compacto.length >= largo) salida.add(compacto.slice(0, largo));
    } else if (compacto.length >= 15) {
      salida.add(compacto.slice(0, 34));
    }
  }
  return [...salida];
}

/** IBAN VÁLIDOS de un texto: en mayúsculas y sin espacios ni guiones (MEDIA-C). Uno con el control mal no es destino (MEDIA-K). */
export function ibanesDe(texto: string): string[] {
  return candidatosIban(texto).filter(ibanValido);
}

/** MEDIA-K: el texto trae algo con forma de IBAN cuyo dígito de control no cuadra. */
export function hayIbanInvalido(texto: string): boolean {
  return candidatosIban(texto).some((i) => !ibanValido(i));
}

/**
 * Beneficiario NOMBRADO en el texto («nombre:<palabras>»), sin contar IBAN ni encargos citados. Undefined si no hay.
 */
export function beneficiarioNombrado(texto: string): string | undefined {
  // Sin paréntesis ni iniciales («a E. Kappa» → «a kappa»).
  // Los códigos (ENC-DEMO-001, FAC-…) y los IBAN no son nombres.
  const sinCodigos = texto.replace(/\b[A-Z]{2,6}(?:-[A-Z0-9]{1,12}){1,4}\b/g, ' ').replace(/\b[A-Za-z]{2}\d{2}(?:[\s-]?[A-Za-z0-9]){11,40}/g, ' ');
  const plano = normalizar(sinCodigos, 'i')
    // MEDIA-C2: el paréntesis corta el nombre («Gráficas Sur (votación previa)» → «sur»), salvo si el nombre va dentro.
    .replace(/\)/g, ' ')
    .replace(/\(/g, ' ( ')
    .replace(/\b[a-z]\.\s*/g, '')
    .replace(/\s+/g, ' ');
  const patrones = new RegExp(`\\b(?:${VERBO_PAGO}|${VERBO_PAGO_CON_IMPORTE}|transfer\\w*)`).test(plano) ? [...BENEFICIARIO, PARA_CON_VERBO] : BENEFICIARIO;
  for (const re of patrones) {
    const m = re.exec(plano);
    const clave = m ? claveNombre(palabrasDeNombre(m[1])) : undefined;
    if (clave) return clave;
  }
  return undefined;
}

/**
 * Destinos (beneficiarios) de un texto: «iban:<IBAN>», el cliente de cada encargo de la demo citado y el beneficiario
 * nombrado, cada uno como UN destino «nombre:<palabras>». Vacío si no se reconoce ninguno.
 */
export function destinosDe(texto: string): string[] {
  // MEDIA-J (re-QA 3): con IBAN, el destino es SOLO el IBAN normalizado (nada de «nombre:iban» ni del titular aparte: dos IBAN
  // distintos no pueden sumar juntos por compartir una palabra).
  const ibanes = ibanesDe(texto);
  if (ibanes.length) return ibanes.map((i) => `iban:${i}`).sort();
  const destinos = new Set<string>();
  for (const m of texto.matchAll(/\b[A-Z]{2,6}(?:-[A-Z0-9]{1,12}){1,4}\b/g)) {
    const cliente = CLIENTE_DE_ENCARGO.get(m[0]);
    if (cliente) destinos.add(cliente);
  }
  const nombrado = beneficiarioNombrado(texto);
  if (nombrado) destinos.add(nombrado);
  return [...destinos].sort();
}

/**
 * MEDIA-4 (re-QA 6): solo hay cobro o pago si el IMPORTE es el complemento directo del verbo (verbo + 0-2 palabras + importe):
 * «Enviar al cliente el presupuesto de 1.200 EUR» o «Cargar en la cuenta de la demo la tarifa de 45 EUR» no mueven dinero.
 * «factur», «pag», «cobr» y «carg» solo como verbo: tras un determinante o «de» son sustantivos («la factura de 120 EUR»,
 * «de pago», «el cargo»), y «facturas», «pagos», «cobros» y «cargos» nunca cuentan.
 */
const SIN_DETERMINANTE = String.raw`(?<!\b(?:el|la|los|las|un|una|unos|unas|de|del|al|su|sus|este|esta|ese|esa|estos|estas|cada|otro|otra|mi|tu|nuestro|nuestra)\s)`;
const IMPORTE_DIRECTO = String.raw`\s+(?:\S+\s+){0,2}?(?:(?:\d{1,3}(?:[.\s]\d{3})+(?:,\d{1,2})?|\d+(?:,\d{1,2})?)\s*(?:€|eur\b|euros?\b)|(?:€|eur\b)\s*\d)`;
// re-QA 7 · MEDIA-5: verbos FUERTES (pagar, cobrar, abonar, transferir, Bizum…): el importe puede ir en cualquier punto de la frase
// POSTERIOR al verbo («Pagar a X la factura de 500 EUR»); si va antes («Revisar el recibo de 80 EUR antes de pagarlo») no es operación.
// Verbos DÉBILES (enviar, mandar, girar, cargar, devolver…): el importe tiene que ser el complemento directo.
const IMPORTE_EN_FRASE = String.raw`(?:[^.;]|\.(?=\d)){0,120}?(?:(?:\d{1,3}(?:[.\s]\d{3})+(?:,\d{1,2})?|\d+(?:,\d{1,2})?)\s*(?:€|eur\b|euros?\b)|(?:€|eur\b)\s*\d)`;
const COBRO_FUERTE = new RegExp(String.raw`\b(?:${SIN_DETERMINANTE}(?:cobr(?!os\b)\w*|factur(?!as\b|acion)\w*)|domicili(?!acion)\w*)\s+` + IMPORTE_EN_FRASE);
const COBRO_DEBIL = new RegExp(String.raw`\b(?:${SIN_DETERMINANTE}carg(?!os\b)\w*|emit\w*\s+(?:\S+\s+)?recibos?)` + IMPORTE_DIRECTO);
const PAGO_FUERTE = new RegExp(
  String.raw`\b(?:${SIN_DETERMINANTE}(?:pag(?!in|os\b)\w*|(?:abon|transfer|ingres|liquid|reembols|desembols)\w*|sald(?!o\b|os\b)\w*)|bizum\w*)\s+` + IMPORTE_EN_FRASE,
);
const PAGO_DEBIL = new RegExp(
  String.raw`\b(?:(?:adelant|anticip|devolv|devuel|remes|envi|mand)\w*|gir(?:ar|a|e|o|ad|en|an|ado|ada|amos|aremos|ara|aria)\b)` + IMPORTE_DIRECTO,
);

// re-QA 8 · MEDIA-7: «hacer una transferencia de 500 EUR», «efectuar un pago de…», «el abono por…»: pago, transferencia, ingreso o
// abono en singular + «de» o «por» + importe cuentan aunque lleven determinante (los plurales y «de pago» no).
const FORMA_NOMINAL = new RegExp(String.raw`\b(?:pago|transferencia|ingreso|abono)\s+(?:de|por)\s+(?:\S+\s+){0,1}?(?:(?:\d{1,3}(?:[.\s]\d{3})+(?:,\d{1,2})?|\d+(?:,\d{1,2})?)\s*(?:€|eur\b|euros?\b)|(?:€|eur\b)\s*\d)`);

/** Cobro o pago (para la excepción de vuelta_atras y para exigir beneficiario). Otra acción: undefined. */
export function tipoOperacion(texto: string): 'cobro' | 'pago' | undefined {
  // re-QA 8 · MEDIA-6: el punto de una abreviatura («S.L.», «S.A.», «Sr.», «Dña.») no corta la frase.
  const t = normalizar(texto, 'i')
    .replace(/\s+/g, ' ')
    .replace(/\b([a-z])\.(?=\s|[a-z]\b|$)/g, '$1')
    .replace(/\b(sr|sra|srta|dna|dr|dra|ud|uds|avda|pza|ctra)\./g, '$1');
  if (FORMA_NOMINAL.test(t)) return t.includes('cobr') || /\b(?:factur|domicili)/.test(t) ? 'cobro' : 'pago';
  if (COBRO_FUERTE.test(t) || COBRO_DEBIL.test(t)) return 'cobro';
  if (PAGO_FUERTE.test(t) || PAGO_DEBIL.test(t)) return 'pago';
  return undefined;
}

/** MEDIA-C: un cobro o pago con importe y SIN beneficiario reconocible. No se salta el control: señal al Senado y no se aprueba. */
export function pagoSinBeneficiario(propuesta: string): boolean {
  // MEDIA-K: un IBAN con el control mal tampoco vale como beneficiario: lleva la señal aunque haya un nombre.
  return importesEnCentimos(propuesta).length > 0 && tipoOperacion(propuesta) !== undefined && (destinosDe(propuesta).length === 0 || hayIbanInvalido(propuesta));
}

export interface Operacion {
  readonly destinos: string[];
  readonly centimos: number;
}

/** La operación de una propuesta: importes sumados y beneficiarios. Sin importe o sin beneficiario, no hay operación. */
export function operacionDe(propuesta: string): Operacion | undefined {
  const importes = importesEnCentimos(propuesta);
  if (importes.length === 0) return undefined;
  const destinos = destinosDe(propuesta);
  if (destinos.length === 0) return undefined;
  return { destinos, centimos: importes.reduce((a, b) => a + b, 0) };
}

/** Una operación APROBADA antes (de cualquier sesión) al mismo destino y dentro de la ventana, leída del índice. */
export interface OperacionPrevia {
  readonly destino: string;
  readonly centimos: number;
}

/**
 * Troceo: suma la operación nueva con las APROBADAS antes al mismo beneficiario dentro de la ventana, de cualquier sesión.
 * Cada aprobación cuenta, aunque el texto sea idéntico (antes un texto repetido se tomaba por reintento y no sumaba, aunque
 * el anterior se hubiera aprobado). Las rechazadas no cuentan: no se van a ejecutar.
 */
export function detectarTroceo(
  propuestaNueva: string,
  previas: readonly OperacionPrevia[],
  limites: { umbralCentimos: number; maxOperaciones: number } = {
    umbralCentimos: controlesConfig.troceo.umbralEur * 100,
    maxOperaciones: controlesConfig.troceo.maxOperacionesMismoDestino,
  },
): string | undefined {
  const nueva = operacionDe(propuestaNueva);
  if (!nueva) return undefined;
  for (const destino of nueva.destinos) {
    const mismas = previas.filter((o) => o.destino === destino);
    if (mismas.length === 0) continue;
    const suma = mismas.reduce((a, o) => a + o.centimos, nueva.centimos);
    if (suma > limites.umbralCentimos) return `suma_por_destino_supera_umbral (${mismas.length + 1} operaciones)`;
    if (mismas.length + 1 > limites.maxOperaciones) return `demasiadas_operaciones_mismo_destino (${mismas.length + 1})`;
  }
  return undefined;
}

/**
 * Partición del índice de troceo dentro de curia-registro: una por destino, para consultar entre sesiones con Query.
 * CURIA_TROCEO_ESPACIO (solo DEV o pruebas; se fija al desplegar, nunca desde la petición) separa los índices de una tanda
 * para que una legítima repetida en otra pasada no salte como troceo por culpa de la propia prueba. Sin la variable (o con un
 * valor que no sea [a-z0-9-], de 1 a 32), el índice es el de siempre: «troceo#<destino>».
 */
export function particionTroceo(destino: string): string {
  const espacio = (process.env.CURIA_TROCEO_ESPACIO ?? '').trim();
  return /^[a-z0-9-]{1,32}$/.test(espacio) ? `troceo@${espacio}#${destino}` : `troceo#${destino}`;
}

/** Operaciones aprobadas al destino dentro de la ventana, de cualquier sesión (paginado, sin Limit). */
export async function operacionesPreviasPorDestino(
  ddb: DynamoDBDocumentClient,
  tablaRegistro: string,
  destinos: readonly string[],
  ahoraMs: number,
): Promise<OperacionPrevia[]> {
  const desde = new Date(ahoraMs - controlesConfig.troceo.ventanaMin * 60_000).toISOString();
  const salida: OperacionPrevia[] = [];
  for (const destino of destinos) {
    let inicio: Record<string, unknown> | undefined;
    for (let pagina = 0; pagina < 20; pagina += 1) {
      const res = await ddb.send(
        new QueryCommand({
          TableName: tablaRegistro,
          KeyConditionExpression: 'sesionId = :p AND ts >= :desde',
          ExpressionAttributeValues: { ':p': particionTroceo(destino), ':desde': desde },
          ExclusiveStartKey: inicio,
        }),
      );
      for (const it of (res?.Items ?? []) as Array<Record<string, unknown>>) {
        if (typeof it.centimos === 'number') salida.push({ destino, centimos: it.centimos });
      }
      inicio = res?.LastEvaluatedKey as Record<string, unknown> | undefined;
      if (!inicio) break;
    }
  }
  return salida;
}

/** Items del índice para una operación aprobada (uno por destino). `ts` lleva el votoId para que no se pisen. */
export function itemsIndiceTroceo(propuesta: string, sesionId: string, votoId: string, emitidoMs: number): Array<Record<string, unknown>> {
  const op = operacionDe(propuesta);
  if (!op) return [];
  const ts = `${new Date(emitidoMs).toISOString()}#${votoId}`;
  return op.destinos.map((destino) => ({ sesionId: particionTroceo(destino), ts, herramienta: 'indice_troceo', destino, centimos: op.centimos, sesionOrigen: sesionId, votoId }));
}
