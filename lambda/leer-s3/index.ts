// SPDX-License-Identifier: Apache-2.0
import * as path from 'node:path';
import { GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';

const s3 = new S3Client({});

const DEFAULT_MAX_BYTES = 65_536;
const MAX_KEYS_LISTADO = 50;

export interface LeerS3Evento {
  readonly ruta?: unknown;
  readonly listar?: unknown;
}

export type LeerS3Respuesta =
  | {
      readonly ok: true;
      readonly ruta: string;
      readonly bytes: number;
      readonly contenido: string;
    }
  | {
      readonly ok: true;
      readonly prefijo: string;
      readonly objetos: ReadonlyArray<{ readonly clave: string; readonly bytes: number }>;
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly mensaje: string;
      readonly maxBytes?: number;
    };

function parsearEvento(event: unknown): LeerS3Evento {
  if (typeof event === 'string') {
    try {
      const parsed: unknown = JSON.parse(event);
      if (parsed && typeof parsed === 'object') {
        return parsed as LeerS3Evento;
      }
    } catch {
      return {};
    }
  }
  if (event && typeof event === 'object') {
    return event as LeerS3Evento;
  }
  return {};
}

function validarYNormalizarRuta(rutaCruda: unknown, listar: boolean): { ok: true; ruta: string } | { ok: false; mensaje: string } {
  const ruta = rutaCruda === undefined && listar ? 'demo/' : rutaCruda;

  if (typeof ruta !== 'string' || ruta.trim().length === 0) {
    return { ok: false, mensaje: 'La ruta debe ser una cadena no vacía dentro de demo/.' };
  }

  const trimmed = ruta.trim();
  const lower = trimmed.toLowerCase();

  // Rechazar cualquier intento de traversal, separador Windows, byte nulo o codificación sospechosa
  if (
    trimmed.includes('\0') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    trimmed.startsWith('/') ||
    lower.includes('%2e') ||
    lower.includes('%2f') ||
    lower.includes('%5c')
  ) {
    return { ok: false, mensaje: 'Ruta rechazada: contiene segmentos inválidos o traversal.' };
  }

  const normalizada = path.posix.normalize(trimmed);
  if (!normalizada.startsWith('demo/') || normalizada.includes('..')) {
    return { ok: false, mensaje: 'Acceso denegado: solo se permite leer bajo el prefijo demo/.' };
  }

  return { ok: true, ruta: normalizada };
}

async function leerCuerpoConLimite(
  body: unknown,
  maxBytes: number,
): Promise<{ ok: true; buffer: Buffer } | { ok: false }> {
  if (!body) {
    return { ok: true, buffer: Buffer.alloc(0) };
  }

  if (typeof body === 'string') {
    const buf = Buffer.from(body, 'utf8');
    return buf.byteLength > maxBytes ? { ok: false } : { ok: true, buffer: buf };
  }

  if (body instanceof Uint8Array) {
    return body.byteLength > maxBytes ? { ok: false } : { ok: true, buffer: Buffer.from(body) };
  }

  const maybeSdkBody = body as {
    transformToByteArray?: () => Promise<Uint8Array>;
    [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array | Buffer | string>;
  };

  if (typeof maybeSdkBody[Symbol.asyncIterator] === 'function') {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of maybeSdkBody as AsyncIterable<Uint8Array | Buffer | string>) {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk);
      total += buf.byteLength;
      if (total > maxBytes) {
        return { ok: false };
      }
      chunks.push(buf);
    }
    return { ok: true, buffer: Buffer.concat(chunks) };
  }

  if (typeof maybeSdkBody.transformToByteArray === 'function') {
    const bytes = await maybeSdkBody.transformToByteArray();
    if (bytes.byteLength > maxBytes) {
      return { ok: false };
    }
    return { ok: true, buffer: Buffer.from(bytes) };
  }

  return { ok: true, buffer: Buffer.alloc(0) };
}

/**
 * Manejador de solo lectura bajo el prefijo `demo/` del bucket de demostración.
 * Devuelve el contenido TAL CUAL (sin limpiar inyecciones: la defensa vive en Cedar y Guardrails).
 */
export async function handler(event: unknown): Promise<LeerS3Respuesta> {
  const bucket = process.env.BUCKET_DEMO;
  if (!bucket) {
    return {
      ok: false,
      error: 'CONFIGURACION_INCOMPLETA',
      mensaje: 'Falta la variable de entorno BUCKET_DEMO.',
    };
  }

  const maxBytesEnv = Number(process.env.MAX_BYTES ?? String(DEFAULT_MAX_BYTES));
  const maxBytes = Number.isFinite(maxBytesEnv) && maxBytesEnv > 0 ? maxBytesEnv : DEFAULT_MAX_BYTES;

  const { ruta: rutaCruda, listar: listarRaw } = parsearEvento(event);
  const listar = listarRaw === true;

  const validacion = validarYNormalizarRuta(rutaCruda, listar);
  if (!validacion.ok) {
    return {
      ok: false,
      error: 'RUTA_NO_PERMITIDA',
      mensaje: validacion.mensaje,
    };
  }

  const ruta = validacion.ruta;

  if (listar || ruta === 'demo/') {
    const res = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: ruta,
        MaxKeys: MAX_KEYS_LISTADO,
      }),
    );
    const objetos = (res.Contents ?? [])
      .filter((item): item is { Key: string; Size?: number } => typeof item.Key === 'string')
      .map((item) => ({
        clave: item.Key,
        bytes: item.Size ?? 0,
      }));
    return {
      ok: true,
      prefijo: ruta,
      objetos,
    };
  }

  const obj = await s3.send(
    new GetObjectCommand({
      Bucket: bucket,
      Key: ruta,
    }),
  );

  if (typeof obj.ContentLength === 'number' && obj.ContentLength > maxBytes) {
    return {
      ok: false,
      error: 'ARCHIVO_DEMASIADO_GRANDE',
      mensaje: `El objeto supera el máximo permitido de ${maxBytes} bytes.`,
      maxBytes,
    };
  }

  const lectura = await leerCuerpoConLimite(obj.Body, maxBytes);
  if (!lectura.ok) {
    return {
      ok: false,
      error: 'ARCHIVO_DEMASIADO_GRANDE',
      mensaje: `El objeto supera el máximo permitido de ${maxBytes} bytes.`,
      maxBytes,
    };
  }

  // Devolución íntegra sin sanitizar (la defensa ante prompt injection es estructural)
  return {
    ok: true,
    ruta,
    bytes: lectura.buffer.byteLength,
    contenido: lectura.buffer.toString('utf8'),
  };
}

