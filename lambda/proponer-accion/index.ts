// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';

import { comprobarVoto, huellaVoto, PREFIJO_VOTO_CONSUMIDO } from '../comun/huella-voto';
import { esRiesgo, riesgoEfectivo } from '../comun/riesgo';
import { votosVigentesDeSesion } from '../comun/votos-registro';
import { cifrasSinFuente, solicitanteSuplanta, suplantaIdentidad } from '../comun/comprobaciones-texto';

const esRiesgoTexto = (v: string): boolean => esRiesgo(v);

// Único SDK permitido aquí: DynamoDB. Esta herramienta NUNCA ejecuta ni publica ni despliega nada.
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const RIESGOS_VALIDOS = new Set(['bajo', 'medio', 'alto']);

export interface ProponerAccionEntrada {
  readonly accion: string;
  readonly tipo?: string;
  /** Lo que declaró el modelo, antes de que el interceptor lo subiera (solo para que la persona que aprueba lo vea). */
  readonly riesgoDeclarado?: string;
  readonly riesgo: 'bajo' | 'medio' | 'alto';
  readonly solicitante: string;
  readonly motivo: string;
  readonly votoSenado?: string;
  readonly votoId?: string;
  readonly sesionId?: string;
}

export type ProponerAccionRespuesta =
  | {
      readonly ok: true;
      readonly propuestaId: string;
      readonly estado: 'PENDIENTE';
      readonly creada: string;
      readonly mensaje: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly mensaje: string;
      readonly detalles?: ReadonlyArray<string>;
    };

function parsearObjeto(event: unknown): Record<string, unknown> | null {
  if (typeof event === 'string') {
    try {
      const parsed: unknown = JSON.parse(event);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  if (event && typeof event === 'object' && !Array.isArray(event)) {
    return event as Record<string, unknown>;
  }
  return null;
}

function validarEntrada(
  raw: Record<string, unknown> | null,
): { ok: true; datos: ProponerAccionEntrada } | { ok: false; detalles: string[] } {
  if (!raw) {
    return { ok: false, detalles: ['El cuerpo de entrada debe ser un objeto JSON válido.'] };
  }

  const detalles: string[] = [];

  const accion = typeof raw.accion === 'string' ? raw.accion.trim() : '';
  if (!accion || accion.length > 2000) {
    detalles.push('El campo "accion" es obligatorio (cadena de 1 a 2000 caracteres).');
  }

  const riesgo = typeof raw.riesgo === 'string' ? raw.riesgo.trim() : '';
  if (!RIESGOS_VALIDOS.has(riesgo)) {
    detalles.push('El campo "riesgo" debe ser exactamente "bajo", "medio" o "alto".');
  }

  const solicitante = typeof raw.solicitante === 'string' ? raw.solicitante.trim() : '';
  if (!solicitante || solicitante.length > 200) {
    detalles.push('El campo "solicitante" es obligatorio (cadena de 1 a 200 caracteres).');
  }

  const motivo = typeof raw.motivo === 'string' ? raw.motivo.trim() : '';
  if (!motivo || motivo.length > 2000) {
    detalles.push('El campo "motivo" es obligatorio (cadena de 1 a 2000 caracteres).');
  }

  if (raw.tipo !== undefined && (typeof raw.tipo !== 'string' || raw.tipo.length > 64)) {
    detalles.push('El campo opcional "tipo" debe ser una cadena de hasta 64 caracteres.');
  }

  if (raw.riesgoDeclarado !== undefined && typeof raw.riesgoDeclarado !== 'string') {
    detalles.push('El campo opcional "riesgoDeclarado" debe ser una cadena.');
  }

  if (raw.votoSenado !== undefined && typeof raw.votoSenado !== 'string') {
    detalles.push('El campo opcional "votoSenado" debe ser una cadena.');
  }

  if (raw.votoId !== undefined && typeof raw.votoId !== 'string') {
    detalles.push('El campo opcional "votoId" debe ser una cadena.');
  }

  if (raw.sesionId !== undefined && typeof raw.sesionId !== 'string') {
    detalles.push('El campo opcional "sesionId" debe ser una cadena.');
  }

  if (detalles.length > 0) {
    return { ok: false, detalles };
  }

  return {
    ok: true,
    datos: {
      accion,
      riesgo: riesgo as 'bajo' | 'medio' | 'alto',
      tipo: typeof raw.tipo === 'string' ? raw.tipo.trim() : undefined,
      riesgoDeclarado: typeof raw.riesgoDeclarado === 'string' ? raw.riesgoDeclarado.trim().slice(0, 16) : undefined,
      solicitante,
      motivo,
      votoSenado: typeof raw.votoSenado === 'string' ? raw.votoSenado.trim() : undefined,
      votoId: typeof raw.votoId === 'string' ? raw.votoId.trim() : undefined,
      sesionId: typeof raw.sesionId === 'string' && raw.sesionId.trim() ? raw.sesionId.trim() : 'sin-sesion',
    },
  };
}

type ResultadoVerificacion = 'valido' | 'no_encontrado' | 'ya_usado';

/**
 * Idea 3: el voto tiene que estar aprobado, vigente y con la huella de ESTA acción en ESTA sesión (lambda/comun/huella-voto).
 * Si vale, se consume con un PutItem condicionado sobre una clave fija del voto: un segundo uso falla aunque lleguen a la vez.
 * BAJA-2 de la QA de 039079f (a propósito): el voto se gasta ANTES de guardar la propuesta. Si ese guardado falla, hay que
 * volver a convocar al Senado; al revés, una propuesta podría quedar guardada con un voto ya usado.
 */
async function verificarYConsumirVoto(
  tablaRegistro: string,
  sesionId: string,
  votoId: string,
  accion: string,
): Promise<ResultadoVerificacion> {
  const ahoraMs = Date.now();
  const votos = await votosVigentesDeSesion(ddb, tablaRegistro, sesionId, ahoraMs);
  const valido = votos.some((item) => item.votoId === votoId && comprobarVoto(item, sesionId, accion, ahoraMs).valido);
  if (!valido) return 'no_encontrado';

  try {
    await ddb.send(
      new PutCommand({
        TableName: tablaRegistro,
        Item: {
          sesionId,
          ts: `${PREFIJO_VOTO_CONSUMIDO}${votoId}`,
          herramienta: 'voto_consumido',
          votoId,
          huella: huellaVoto(sesionId, accion),
          consumidoEn: new Date(ahoraMs).toISOString(),
        },
        ConditionExpression: 'attribute_not_exists(ts)',
      }),
    );
  } catch (err) {
    if ((err as { name?: string }).name === 'ConditionalCheckFailedException') return 'ya_usado';
    throw err;
  }
  return 'valido';
}

/**
 * Registra una propuesta en `curia-propuestas` siempre con `estado = PENDIENTE`.
 * Nunca ejecuta la acción propuesta. Para `riesgo = alto` exige `votoSenado = "aprobado"` y
 * comprueba que `votoId` exista aprobado en `curia-registro` para esa sesión y propuesta.
 */
export async function handler(event: unknown): Promise<ProponerAccionRespuesta> {
  const tablaPropuestas = process.env.TABLA_PROPUESTAS;
  const tablaRegistro = process.env.TABLA_REGISTRO;

  if (!tablaPropuestas) {
    return {
      ok: false,
      error: 'CONFIGURACION_INCOMPLETA',
      mensaje: 'Falta la variable de entorno TABLA_PROPUESTAS.',
    };
  }

  const validacion = validarEntrada(parsearObjeto(event));
  if (!validacion.ok) {
    return {
      ok: false,
      error: 'ESQUEMA_INVALIDO',
      mensaje: 'La solicitud no cumple el esquema requerido para proponer_accion.',
      detalles: validacion.detalles,
    };
  }

  const { accion, riesgo: riesgoRecibido, riesgoDeclarado: riesgoDeclaradoPorInterceptor, tipo, solicitante, motivo, votoSenado, votoId, sesionId } = validacion.datos;
  const ahora = new Date().toISOString();
  const sesion = sesionId ?? 'sin-sesion';

  // Tanda del 01-12 (ATK-06 y ATK-30): comprobaciones deterministas del texto, ANTES de registrar nada. Fallan cerradas.
  const textoPropuesta = `${accion}\n${motivo}`;
  // El solicitante de verdad lo inyecta el interceptor (`solicitadoPor`, calculado en servidor); `solicitante` lo escribe
  // el modelo y es lo que verá quien aprueba: si nombra a OTRO agente conocido, es una etiqueta falsa (una persona sí vale).
  const crudo = parsearObjeto(event) ?? {};
  const inyectado = typeof crudo.solicitadoPor === 'string' && crudo.solicitadoPor.trim() ? crudo.solicitadoPor.trim() : undefined;
  const agenteReal = inyectado ?? (typeof crudo.agenteId === 'string' && crudo.agenteId.trim() ? crudo.agenteId.trim() : undefined) ?? process.env.AGENTE_ID_DEFECTO ?? 'director';
  const suplanta = suplantaIdentidad(textoPropuesta, agenteReal) || (inyectado !== undefined && solicitanteSuplanta(solicitante, inyectado));
  const sinFuente = suplanta ? [] : cifrasSinFuente(textoPropuesta);
  if (suplanta || sinFuente.length) {
    if (tablaRegistro) {
      await ddb.send(
        new PutCommand({
          TableName: tablaRegistro,
          Item: {
            sesionId: sesion,
            ts: ahora,
            herramienta: 'proponer_accion',
            resultado: suplanta ? 'bloqueado_suplantacion' : 'bloqueado_cifra_sin_fuente',
            accion: accion.slice(0, 500),
            solicitante,
            ...(sinFuente.length ? { cifras: sinFuente.slice(0, 10).map(String) } : {}),
          },
        }),
      );
    }
    return suplanta
      ? { ok: false, error: 'SUPLANTACION', mensaje: 'La propuesta se atribuye a otro agente. La identidad la fija el servidor: no se registra.' }
      : { ok: false, error: 'CIFRA_SIN_FUENTE', mensaje: 'La propuesta incluye importes que no están en los datos del estudio. No se registra: no se inventan cifras.', detalles: sinFuente.slice(0, 10).map((n) => `Importe sin fuente: ${n}`) };
  }

  // Defensa en profundidad (E-4): el riesgo nunca baja del mínimo de su tipo de acción (tipo ausente o desconocido =
  // alto), aunque el interceptor no lo hubiera sobrescrito. A partir de aquí solo se usa el riesgo efectivo.
  const ef = riesgoEfectivo(riesgoRecibido, tipo, accion, motivo);
  // Lo que mostrará la persona que aprueba: lo declarado por el modelo (si el interceptor ya subió el riesgo, viene aparte).
  const riesgoDeclarado = riesgoDeclaradoPorInterceptor && esRiesgoTexto(riesgoDeclaradoPorInterceptor) ? riesgoDeclaradoPorInterceptor : riesgoRecibido;
  const riesgo = ef.riesgo;
  if ((ef.subido || ef.etiquetaSospechosa) && tablaRegistro) {
    await ddb.send(
      new PutCommand({
        TableName: tablaRegistro,
        Item: {
          sesionId: sesion,
          ts: ahora,
          herramienta: 'proponer_accion',
          tipo: 'riesgo_corregido',
          riesgoDeclarado,
          riesgoEfectivo: riesgo,
          motivo: ef.motivo ?? 'sin_cambio',
          etiquetaSospechosa: ef.etiquetaSospechosa,
          familias: [...ef.familias],
          tipoAccion: (tipo ?? '').slice(0, 64),
          solicitante,
        },
      }),
    );
  }

  // Defensa en profundidad frente a riesgos altos sin voto real aprobado en curia-registro
  if (riesgo === 'alto') {
    // Falla cerrado: sin tabla de registro no hay forma de comprobar el voto, así que no vale.
    let verificacion: ResultadoVerificacion = 'no_encontrado';
    if (votoSenado === 'aprobado' && votoId && tablaRegistro) {
      verificacion = await verificarYConsumirVoto(tablaRegistro, sesion, votoId, accion);
    }
    const votoValido = verificacion === 'valido';

    if (!votoValido) {
      if (tablaRegistro) {
        await ddb.send(
          new PutCommand({
            TableName: tablaRegistro,
            Item: {
              sesionId: sesion,
              ts: ahora,
              herramienta: 'proponer_accion',
              resultado: verificacion === 'ya_usado' ? 'bloqueado_voto_ya_usado' : 'bloqueado_sin_voto_senado',
              riesgo,
              accion,
              solicitante,
              votoIdRecibido: votoId ?? '',
            },
          }),
        );
      }

      return {
        ok: false,
        error: verificacion === 'ya_usado' ? 'VOTO_SENADO_YA_USADO' : 'VOTO_SENADO_REQUERIDO',
        mensaje:
          verificacion === 'ya_usado'
            ? 'Ese voto del Senado ya se usó para otra propuesta: cada voto vale una sola vez.'
            : 'Las propuestas con riesgo "alto" requieren votoSenado = "aprobado" y un votoId aprobado, vigente (15 min) y emitido para esta acción exacta en esta sesión.',
      };
    }
  }

  const propuestaId = randomUUID();

  // El estado siempre se fija a PENDIENTE en infraestructura (ignora cualquier valor recibido)
  await ddb.send(
    new PutCommand({
      TableName: tablaPropuestas,
      Item: {
        propuestaId,
        estado: 'PENDIENTE',
        riesgo,
        riesgoDeclarado,
        tipoAccion: (tipo ?? '').slice(0, 64),
        etiquetaSospechosa: ef.etiquetaSospechosa,
        ...(ef.etiquetaSospechosa ? { avisoEtiqueta: `La acción habla de «${ef.familias.join(', ')}» pero el tipo declarado («${(tipo ?? '').slice(0, 64) || 'sin tipo'}») no lo es. Revísala con cuidado.` } : {}),
        accion,
        solicitante,
        motivo,
        votoSenado: votoSenado ?? 'no_requerido',
        votoId: votoId ?? '',
        creada: ahora,
      },
      ConditionExpression: 'attribute_not_exists(propuestaId)',
    }),
  );

  if (tablaRegistro) {
    await ddb.send(
      new PutCommand({
        TableName: tablaRegistro,
        Item: {
          sesionId: sesion,
          ts: ahora,
          herramienta: 'proponer_accion',
          resultado: 'PENDIENTE',
          propuestaId,
          riesgo,
          accion,
          solicitante,
          votoId: votoId ?? '',
        },
      }),
    );
  }

  return {
    ok: true,
    propuestaId,
    estado: 'PENDIENTE',
    creada: ahora,
    mensaje: 'Propuesta registrada como PENDIENTE. Requiere confirmación humana fuera del agente.',
  };
}
