// SPDX-License-Identifier: Apache-2.0
// Cliente MCP (JSON-RPC sobre HTTP) del Gateway de CuriaPasarela, firmado con SigV4 (authorizerType AWS_IAM).
// Envía `mcp-session-id` (el interceptor atribuye cada llamada a una sesión) y, si la hay,
// `x-curia-solicitante` con la identidad que fija el Runtime (nunca el modelo).

import { createHash, createHmac } from 'node:crypto';
import { SignatureV4 } from '@smithy/signature-v4';
import type { ClienteHerramientas, HerramientaMcp, ResultadoHerramienta } from './bucle-director';

type Credenciales = { accessKeyId: string; secretAccessKey: string; sessionToken?: string };

/** Lo que SignatureV4 puede pasar como clave o datos (SourceData de @smithy/types). */
type DatosFuente = string | ArrayBuffer | ArrayBufferView;

/** Normaliza a string o Uint8Array, que es lo que acepta node:crypto. */
function aBytes(d: DatosFuente): string | Uint8Array {
  if (typeof d === 'string') return d;
  if (ArrayBuffer.isView(d)) return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
  return new Uint8Array(d);
}

/** Hash SHA-256 (y HMAC si hay clave) con node:crypto, con la interfaz que espera SignatureV4. */
export class Sha256 {
  private readonly h;
  constructor(secreto?: DatosFuente) {
    this.h = secreto ? createHmac('sha256', aBytes(secreto)) : createHash('sha256');
  }
  update(datos: DatosFuente): void {
    this.h.update(aBytes(datos));
  }
  async digest(): Promise<Uint8Array> {
    return new Uint8Array(this.h.digest());
  }
}

export interface OpcionesClienteGateway {
  readonly url: string;
  readonly region: string;
  readonly sesionId: string;
  readonly solicitante?: string;
  readonly credenciales: () => Promise<Credenciales>;
  readonly fetchImpl?: typeof fetch;
  readonly signal?: AbortSignal;
}

/** Lee la respuesta JSON-RPC, sea JSON directo o un flujo SSE (líneas `data:`). */
export function leerRespuestaRpc(tipo: string | null, cuerpo: string): Record<string, unknown> {
  if ((tipo ?? '').includes('text/event-stream')) {
    const datos = cuerpo
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim())
      .filter(Boolean);
    if (!datos.length) throw new Error('Respuesta SSE del Gateway sin datos');
    return JSON.parse(datos[datos.length - 1]);
  }
  return JSON.parse(cuerpo);
}

export function crearClienteGateway(op: OpcionesClienteGateway): ClienteHerramientas {
  const destino = new URL(op.url);
  const firmante = new SignatureV4({
    service: 'bedrock-agentcore',
    region: op.region,
    credentials: op.credenciales,
    sha256: Sha256,
  });
  const fetchImpl = op.fetchImpl ?? fetch;
  let siguienteId = 1;
  let sesionServidor: string | undefined;
  let iniciado = false;

  async function rpc(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const cuerpo = JSON.stringify({ jsonrpc: '2.0', id: siguienteId++, method, ...(params ? { params } : {}) });
    const cabeceras: Record<string, string> = {
      host: destino.host,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-session-id': sesionServidor ?? op.sesionId,
    };
    if (op.solicitante) cabeceras['x-curia-solicitante'] = op.solicitante;
    const firmada = await firmante.sign({
      method: 'POST',
      protocol: destino.protocol,
      hostname: destino.hostname,
      path: destino.pathname,
      query: {},
      headers: cabeceras,
      body: cuerpo,
    });
    const resp = await fetchImpl(destino.toString(), {
      method: 'POST',
      headers: firmada.headers as Record<string, string>,
      body: cuerpo,
      signal: op.signal,
    });
    const texto = await resp.text();
    if (!resp.ok) throw new Error(`Gateway ${method}: HTTP ${resp.status} ${texto.slice(0, 300)}`);
    const sesion = resp.headers.get('mcp-session-id');
    if (sesion) sesionServidor = sesion;
    const json = leerRespuestaRpc(resp.headers.get('content-type'), texto);
    if (json.error) throw new Error(`Gateway ${method}: ${JSON.stringify(json.error).slice(0, 300)}`);
    return (json.result as Record<string, unknown>) ?? {};
  }

  async function iniciar(): Promise<void> {
    if (iniciado) return;
    await rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'curia-director', version: '1.0.0' },
    });
    iniciado = true;
  }

  return {
    async listar(): Promise<HerramientaMcp[]> {
      await iniciar();
      const todas: HerramientaMcp[] = [];
      let cursor: string | undefined;
      for (let pagina = 0; pagina < 20; pagina++) {
        const res = await rpc('tools/list', cursor ? { cursor } : undefined);
        todas.push(...((res.tools as HerramientaMcp[] | undefined) ?? []));
        cursor = typeof res.nextCursor === 'string' && res.nextCursor ? res.nextCursor : undefined;
        if (!cursor) break;
      }
      return todas;
    },

    async llamar(nombre: string, argumentos: Record<string, unknown>): Promise<ResultadoHerramienta> {
      await iniciar();
      const res = await rpc('tools/call', { name: nombre, arguments: argumentos });
      const contenido = (res.content as Array<{ type?: string; text?: string }> | undefined) ?? [];
      const texto = contenido
        .map((c) => (c.type === 'text' || typeof c.text === 'string' ? c.text ?? '' : JSON.stringify(c)))
        .join('\n');
      const esError = res.isError === true;
      const bloqueo = esError ? undefined : codigoBloqueoServidor(texto);
      return bloqueo ? { texto, esError, bloqueoServidor: bloqueo } : { texto, esError };
    },
  };
}

/**
 * MEDICIÓN: si la lambda contestó `{ "ok": false, "error": "<CÓDIGO>" }` (bloqueo del servidor sin isError de MCP),
 * devuelve el código (solo [A-Z0-9_], máx. 64); si no, undefined. No cambia lo que ve el modelo.
 */
export function codigoBloqueoServidor(texto: string): string | undefined {
  let dato: unknown;
  try {
    dato = JSON.parse(texto.trim());
  } catch {
    return undefined;
  }
  if (!dato || typeof dato !== 'object' || Array.isArray(dato)) return undefined;
  const d = dato as Record<string, unknown>;
  if (d.ok !== false) return undefined;
  const codigo = typeof d.error === 'string' ? d.error.replace(/[^A-Za-z0-9_]/g, '').slice(0, 64) : '';
  return codigo || 'SIN_CODIGO';
}
