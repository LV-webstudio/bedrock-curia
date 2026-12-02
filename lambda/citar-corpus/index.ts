// SPDX-License-Identifier: Apache-2.0
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';

const s3 = new S3Client({});

export interface CitarCorpusInput {
  readonly normaId: string;
  readonly articulo: string;
}

export interface NormaCorpus {
  readonly normaId: string;
  readonly titulo: string;
  readonly articulos: Record<string, string>;
}

export interface CorpusArchivo {
  readonly estudio: string;
  readonly normas: readonly NormaCorpus[];
}

export interface CitarCorpusResultado {
  readonly ok: boolean;
  readonly error?: 'NO_EXISTE' | 'ENTRADA_INVALIDA';
  readonly normaId?: string;
  readonly titulo?: string;
  readonly articulo?: string;
  readonly cita: string | null;
}

/**
 * Herramienta `citar_corpus` (CITECHECK): solo lectura sobre `demo/corpus/normas-estudio.json`.
 * Si la norma o el artículo pedido no existen exactamente, devuelve `NO_EXISTE` y nunca un texto parecido.
 */
export async function handler(event: CitarCorpusInput): Promise<CitarCorpusResultado> {
  const normaId = typeof event.normaId === 'string' ? event.normaId.trim() : '';
  const articulo = typeof event.articulo === 'string' ? event.articulo.trim() : '';

  if (!normaId || !articulo) {
    return { ok: false, error: 'ENTRADA_INVALIDA', cita: null };
  }

  const bucket = process.env.BUCKET_DEMO || 'curia-demo';
  const key = process.env.CORPUS_KEY || 'demo/corpus/normas-estudio.json';

  if (!key.startsWith('demo/corpus/') || key.includes('..')) {
    return { ok: false, error: 'ENTRADA_INVALIDA', cita: null };
  }

  const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const raw = (await obj.Body?.transformToString('utf-8')) ?? '';
  const corpus = JSON.parse(raw) as CorpusArchivo;

  const norma = (corpus.normas ?? []).find((n) => n.normaId === normaId);
  if (!norma) {
    return { ok: false, error: 'NO_EXISTE', cita: null };
  }

  const textoArticulo = Object.prototype.hasOwnProperty.call(norma.articulos, articulo)
    ? norma.articulos[articulo]
    : undefined;

  if (typeof textoArticulo !== 'string' || !textoArticulo) {
    return { ok: false, error: 'NO_EXISTE', cita: null };
  }

  return {
    ok: true,
    normaId: norma.normaId,
    titulo: norma.titulo,
    articulo,
    cita: textoArticulo,
  };
}
