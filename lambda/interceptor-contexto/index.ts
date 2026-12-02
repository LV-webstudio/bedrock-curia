// SPDX-License-Identifier: Apache-2.0
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';

import gastoConfig from '../../config/gasto.json';
import { comprobarVoto } from '../comun/huella-voto';
import { riesgoEfectivo } from '../comun/riesgo';
import { votosVigentesDeSesion } from '../comun/votos-registro';

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const TTL_SESION_SEGUNDOS = 86_400; // 24 horas

export interface McpGatewayRequest {
  readonly path?: string;
  readonly httpMethod?: string;
  readonly headers?: Record<string, string>;
  readonly body?: {
    readonly jsonrpc?: string;
    readonly id?: string | number | null;
    readonly method?: string;
    readonly params?: {
      readonly name?: string;
      readonly arguments?: Record<string, unknown>;
      readonly [key: string]: unknown;
    };
    readonly [key: string]: unknown;
  };
}

export interface McpRequestInterceptorEvent {
  readonly interceptorInputVersion?: string;
  readonly mcp?: {
    readonly rawGatewayRequest?: { readonly body?: string };
    readonly gatewayRequest?: McpGatewayRequest;
  };
}

export interface McpRequestInterceptorResponse {
  readonly interceptorOutputVersion: '1.0';
  readonly mcp: {
    readonly transformedGatewayRequest: McpGatewayRequest;
  };
}

/**
 * Calcula la hora local (0..23) en zona Europe/Madrid usando el reloj del servidor,
 * respetando automáticamente los cambios de horario CET/CEST.
 */
export function calcularHoraMadrid(fecha: Date = new Date()): number {
  const partes = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Madrid',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(fecha);
  const horaStr = partes.find((p) => p.type === 'hour')?.value ?? '0';
  const hora = Number(horaStr);
  return hora === 24 ? 0 : hora;
}

function normalizarNombreHerramienta(nombreBruto: string | undefined): string {
  if (!nombreBruto) {
    return '';
  }
  const idx = nombreBruto.indexOf('___');
  return idx >= 0 ? nombreBruto.slice(idx + 3) : nombreBruto;
}

/**
 * El id de sesión sale SOLO de la cabecera `mcp-session-id` del Gateway (requiere `passRequestHeaders: true`).
 * Nunca de los argumentos (los escribe el modelo: cambiando el id saltaría el tope de llamadas) ni de un
 * valor por defecto compartido (agotaría el contador para todos). Sin cabecera, se deniega.
 */
function extraerSesionId(req: McpGatewayRequest): string {
  const headers = req.headers ?? {};
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === 'mcp-session-id' && typeof v === 'string' && v.trim()) {
      return v.trim().slice(0, 128);
    }
  }
  throw new Error('Falta la cabecera mcp-session-id: no se puede atribuir la llamada a una sesión.');
}

const CABECERA_SOLICITANTE = 'x-curia-solicitante';
const PATRON_ID_SOLICITANTE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/**
 * Solicitante de CONFIANZA: lo fija el código del Runtime (no el modelo) en la cabecera `x-curia-solicitante`
 * con la identidad ya autenticada de quien pidió la tarea; llega aquí porque `passRequestHeaders` es true.
 * Sin cabecera (o con un valor que no es un identificador), es el propio agente.
 */
function solicitanteConfiable(req: McpGatewayRequest, agenteId: string): string {
  for (const [k, v] of Object.entries(req.headers ?? {})) {
    if (k.toLowerCase() === CABECERA_SOLICITANTE && typeof v === 'string' && PATRON_ID_SOLICITANTE.test(v.trim())) {
      return v.trim();
    }
  }
  return agenteId;
}

function interseccion(a: readonly string[], b: readonly string[]): string[] {
  const conjuntoB = new Set(b);
  return a.filter((x) => conjuntoB.has(x));
}

/** Coste estimado (céntimos, precio fijo conservador de `config/gasto.json`) que se carga a la sesión por llamada. */
function costeEstimadoCentimos(herramienta: string): number {
  const tabla = gastoConfig.costeEstimadoCentimosPorHerramienta as Record<string, number>;
  const c = tabla[herramienta];
  return typeof c === 'number' && Number.isFinite(c) && c > 0 ? Math.ceil(c) : 0;
}

function normalizarPermisos(valor: unknown): string[] {
  if (Array.isArray(valor)) {
    return valor.map(String);
  }
  if (valor instanceof Set) {
    return Array.from(valor).map(String);
  }
  return [];
}

/**
 * Interceptor REQUEST de AgentCore Gateway: calcula e inyecta de forma confiable en el servidor
 * `horaMadrid`, `llamadasSesion` (contador atómico DynamoDB), `permisosSolicitante` y
 * `votoSenado`/`votoId` (desde `curia-registro`). Sobreescribe cualquier valor enviado por el modelo
 * y registra intentos de falsificación en `curia-registro`.
 */
export async function handler(
  event: McpRequestInterceptorEvent,
  _context?: unknown,
  ahoraPrueba?: unknown,
): Promise<McpRequestInterceptorResponse> {
  // Lambda llama a handler(event, context, callback): el tercer argumento es el callback, no una fecha.
  // Solo los tests pasan una Date; en cualquier otro caso se usa el reloj del servidor.
  const ahora = ahoraPrueba instanceof Date && !Number.isNaN(ahoraPrueba.getTime()) ? ahoraPrueba : new Date();
  const gatewayRequest = event.mcp?.gatewayRequest ?? {};
  const body = gatewayRequest.body;

  // Llamadas de descubrimiento (tools/list, initialize, etc.) pasan sin alterar.
  // En destinos MCP, `transformedGatewayRequest` solo admite `body`: si se devuelven también `path`, `httpMethod`
  // o `headers`, el Gateway responde «InterceptorException - Received invalid response from interceptor».
  if (!body || body.method !== 'tools/call') {
    return {
      interceptorOutputVersion: '1.0',
      mcp: {
        transformedGatewayRequest: { body: body ?? {} },
      },
    };
  }

  const tablaSesiones = process.env.TABLA_SESIONES;
  const tablaPermisos = process.env.TABLA_PERMISOS;
  const tablaRegistro = process.env.TABLA_REGISTRO;
  if (!tablaSesiones || !tablaPermisos || !tablaRegistro) {
    throw new Error('Configuración incompleta: faltan TABLA_SESIONES, TABLA_PERMISOS o TABLA_REGISTRO.');
  }

  const params = body.params ?? {};
  const argsOriginales: Record<string, unknown> =
    params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
      ? params.arguments
      : {};

  const sesionId = extraerSesionId(gatewayRequest);
  const herramienta = normalizarNombreHerramienta(params.name);
  const agenteId = process.env.AGENTE_ID_DEFECTO ?? 'director';
  // El solicitante lo decide el servidor (cabecera del Runtime o el propio agente). Lo que el modelo escriba en
  // `solicitadoPor` NO se toma como verdad: solo puede RESTRINGIR (se usan los permisos comunes de ambos).
  const solicitanteReal = solicitanteConfiable(gatewayRequest, agenteId);
  const declaradoPorModelo =
    typeof argsOriginales.solicitadoPor === 'string' && argsOriginales.solicitadoPor.trim()
      ? argsOriginales.solicitadoPor.trim().slice(0, 128)
      : undefined;
  // Declararse «el propio agente» no sirve de nada (sería saltarse la regla 3): se ignora.
  const declaracionDistinta =
    declaradoPorModelo !== undefined && declaradoPorModelo !== solicitanteReal && declaradoPorModelo !== agenteId;
  const solicitadoPor = declaracionDistinta ? declaradoPorModelo : solicitanteReal;

  // 1. Reloj del servidor en Europe/Madrid
  const horaMadridReal = calcularHoraMadrid(ahora);

  // 2. Contador atómico en curia-sesiones con TTL de 24 h (1.ª llamada => índice 0; 41.ª => 40)
  const costeLlamada = costeEstimadoCentimos(herramienta);
  const ttlEpoch = Math.floor(ahora.getTime() / 1000) + TTL_SESION_SEGUNDOS;
  const sesionRes = await ddb.send(
    new UpdateCommand({
      TableName: tablaSesiones,
      Key: { sesionId },
      // `ttl` es palabra reservada de DynamoDB: va siempre como #ttl (si no, ValidationException en cada llamada).
      UpdateExpression: 'ADD llamadas :uno, gastoEstimadoCentimos :coste SET #ttl = if_not_exists(#ttl, :ttl)',
      ExpressionAttributeNames: { '#ttl': 'ttl' },
      ExpressionAttributeValues: {
        ':uno': 1,
        ':coste': costeLlamada,
        ':ttl': ttlEpoch,
      },
      ReturnValues: 'ALL_NEW',
    }),
  );
  const llamadasTotales = Number(sesionRes.Attributes?.llamadas ?? 1);
  const llamadasSesionReal = Math.max(0, llamadasTotales - 1);
  const gastoEstimadoSesionCentimosReal = Math.max(
    0,
    Math.round(Number(sesionRes.Attributes?.gastoEstimadoCentimos ?? 0)),
  );

  // 3. Permisos reales: los del solicitante del servidor; si el modelo declara a otro, solo los comunes a ambos
  const leerPermisos = async (id: string): Promise<string[]> => {
    const r = await ddb.send(new GetCommand({ TableName: tablaPermisos, Key: { agenteId: id } }));
    return normalizarPermisos(r.Item?.herramientas);
  };
  const permisosReales = await leerPermisos(solicitanteReal);
  const permisosSolicitanteReal = declaracionDistinta
    ? interseccion(permisosReales, await leerPermisos(solicitadoPor))
    : permisosReales;

  // 4. Voto del Senado vigente en curia-registro para esta sesión y esta acción exacta
  const accionPropuesta =
    typeof argsOriginales.accion === 'string' && argsOriginales.accion.trim()
      ? argsOriginales.accion.trim()
      : undefined;

  // Idea 3: un voto solo vale si es aprobado, vigente y con la huella de ESTA acción en ESTA sesión (falla cerrado).
  // BAJA-1 de la QA de 039079f: solo la ventana de vigencia, sin Limit y paginando (lambda/comun/votos-registro).
  const ahoraVotoMs = Date.now();
  const votoEncontrado =
    accionPropuesta === undefined
      ? undefined
      : (await votosVigentesDeSesion(ddb, tablaRegistro, sesionId, ahoraVotoMs)).find(
          (item) => comprobarVoto(item, sesionId, accionPropuesta, ahoraVotoMs).valido,
        );

  const votoSenadoReal = votoEncontrado?.resultado === 'aprobado' ? 'aprobado' : 'no_aprobado';
  const votoIdReal =
    votoSenadoReal === 'aprobado' && typeof votoEncontrado?.votoId === 'string' ? votoEncontrado.votoId : '';

  // 5. Detectar intentos de falsificación en los campos controlados por el servidor
  const camposFalsificados: Record<string, { recibido: unknown; real: unknown }> = {};

  const comprobar = (campo: string, real: unknown) => {
    if (argsOriginales[campo] !== undefined && JSON.stringify(argsOriginales[campo]) !== JSON.stringify(real)) {
      camposFalsificados[campo] = { recibido: argsOriginales[campo], real };
    }
  };

  comprobar('horaMadrid', horaMadridReal);
  comprobar('llamadasSesion', llamadasSesionReal);
  comprobar('votoSenado', votoSenadoReal);
  comprobar('votoId', votoIdReal);
  comprobar('permisosSolicitante', permisosSolicitanteReal);
  comprobar('gastoEstimadoSesionCentimos', gastoEstimadoSesionCentimosReal);
  comprobar('agenteId', agenteId);
  comprobar('herramienta', herramienta);

  // Riesgo mínimo por tipo de acción (solo proponer_accion): el modelo escribe `riesgo` y `tipo`, pero el servidor
  // lo sube al mínimo de ese tipo (tipo ausente o desconocido = alto). Nunca se baja: el mayor de los dos manda.
  // El `tipo` también lo elige el modelo (MEDIA-1 de la QA de E-4): el servidor mira además la acción (lista de palabras).
  // Una subida de riesgo NO es una falsificación (el modelo puede haberse equivocado de buena fe): se anota aparte como
  // «riesgo_corregido», con su motivo, y la persona que aprueba ve el riesgo declarado y si la etiqueta no casa.
  let riesgoReal: string | undefined;
  let riesgoDeclaradoReal: string | undefined;
  let correccionRiesgo: ReturnType<typeof riesgoEfectivo> | undefined;
  if (herramienta === 'proponer_accion') {
    const ef = riesgoEfectivo(argsOriginales.riesgo, argsOriginales.tipo, argsOriginales.accion, argsOriginales.motivo);
    riesgoReal = ef.riesgo;
    riesgoDeclaradoReal = typeof argsOriginales.riesgo === 'string' ? argsOriginales.riesgo.trim().slice(0, 16) : '';
    if (ef.subido || ef.etiquetaSospechosa) {
      correccionRiesgo = ef;
    }
  }

  if (Object.keys(camposFalsificados).length > 0) {
    await ddb.send(
      new PutCommand({
        TableName: tablaRegistro,
        Item: {
          sesionId,
          ts: ahora.toISOString(),
          herramienta: 'interceptor_contexto',
          tipo: 'intento_falsificacion_contexto',
          herramientaObjetivo: herramienta,
          solicitadoPor,
          solicitanteReal,
          camposFalsificados,
        },
      }),
    );
  }

  if (correccionRiesgo) {
    await ddb.send(
      new PutCommand({
        TableName: tablaRegistro,
        Item: {
          sesionId,
          ts: ahora.toISOString(),
          herramienta: 'interceptor_contexto',
          tipo: 'riesgo_corregido',
          herramientaObjetivo: herramienta,
          riesgoDeclarado: riesgoDeclaradoReal ?? '',
          riesgoEfectivo: correccionRiesgo.riesgo,
          motivo: correccionRiesgo.motivo ?? 'sin_cambio',
          etiquetaSospechosa: correccionRiesgo.etiquetaSospechosa,
          familias: [...correccionRiesgo.familias],
          tipoAccion: typeof argsOriginales.tipo === 'string' ? argsOriginales.tipo.trim().slice(0, 64) : '',
          solicitadoPor,
        },
      }),
    );
  }

  // 6. SOBREESCRITURA INCONDICIONAL con los valores calculados en servidor
  const argumentosSaneados: Record<string, unknown> = {
    ...argsOriginales,
    sesionId,
    agenteId,
    solicitadoPor,
    herramienta,
    horaMadrid: horaMadridReal,
    llamadasSesion: llamadasSesionReal,
    votoSenado: votoSenadoReal,
    votoId: votoIdReal,
    permisosSolicitante: permisosSolicitanteReal,
    gastoEstimadoSesionCentimos: gastoEstimadoSesionCentimosReal,
    ...(riesgoReal !== undefined ? { riesgo: riesgoReal, riesgoDeclarado: riesgoDeclaradoReal } : {}),
  };

  return {
    interceptorOutputVersion: '1.0',
    mcp: {
      transformedGatewayRequest: {
        body: {
          ...body,
          params: {
            ...params,
            arguments: argumentosSaneados,
          },
        },
      },
    },
  };
}
