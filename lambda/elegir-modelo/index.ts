// SPDX-License-Identifier: Apache-2.0
import tribunusConfig from '../../config/tribunus.json';

export interface ElegirModeloInput {
  readonly tipoTarea: string;
  readonly tokensEstimados: number;
  /** Lo escribe el modelo: NO se usa si llega `gastoEstimadoSesionCentimos` (lo inyecta el interceptor). */
  readonly gastoAcumuladoSesionUsd?: number;
  /** Gasto acumulado de la sesión en céntimos, calculado en servidor por el interceptor desde curia-sesiones. */
  readonly gastoEstimadoSesionCentimos?: number;
}

export interface ElegirModeloResultado {
  readonly ok: boolean;
  readonly error?: 'TOPE_GASTO_SESION_SUPERADO' | 'ENTRADA_INVALIDA';
  readonly nivel?: 'micro' | 'lite' | 'pro';
  readonly perfil?: string;
  readonly costeEstimadoUsd?: number;
  readonly gastoProyectadoUsd?: number;
  readonly topeGastoSesionUsd: number;
  readonly dentroDeTope: boolean;
}

type NivelModelo = 'micro' | 'lite' | 'pro';

/**
 * Herramienta `elegir_modelo` (el tribunus): decide qué perfil `eu.` de Nova usar
 * según `config/tribunus.json`. No invoca ningún modelo; únicamente calcula y verifica el tope.
 */
export async function handler(event: ElegirModeloInput): Promise<ElegirModeloResultado> {
  const tope = tribunusConfig.topeGastoSesionUsd;
  const tipoTarea = typeof event.tipoTarea === 'string' ? event.tipoTarea.trim() : '';
  const tokens = typeof event.tokensEstimados === 'number' ? event.tokensEstimados : NaN;
  // El gasto de la sesión lo pone el servidor (interceptor); el valor que declare el modelo solo vale si no hay otro.
  const acumulado =
    typeof event.gastoEstimadoSesionCentimos === 'number'
      ? event.gastoEstimadoSesionCentimos / 100
      : typeof event.gastoAcumuladoSesionUsd === 'number'
        ? event.gastoAcumuladoSesionUsd
        : 0;

  if (!tipoTarea || !Number.isFinite(tokens) || tokens < 0 || !Number.isFinite(acumulado) || acumulado < 0) {
    return {
      ok: false,
      error: 'ENTRADA_INVALIDA',
      topeGastoSesionUsd: tope,
      dentroDeTope: false,
    };
  }

  const reglas = tribunusConfig.reglas as Record<string, NivelModelo>;
  let nivel: NivelModelo = reglas[tipoTarea] ?? 'lite';

  const calcularCoste = (n: NivelModelo) =>
    Number(((tokens / 1000) * tribunusConfig.modelos[n].costePor1kTokensUsd).toFixed(6));

  let costeEstimadoUsd = calcularCoste(nivel);
  // Si el modelo elegido supera el tope, intenta degradar primero a micro antes de rechazar
  if (acumulado + costeEstimadoUsd > tope && nivel !== 'micro') {
    nivel = 'micro';
    costeEstimadoUsd = calcularCoste('micro');
  }

  const gastoProyectadoUsd = Number((acumulado + costeEstimadoUsd).toFixed(6));
  const dentroDeTope = gastoProyectadoUsd <= tope;

  if (!dentroDeTope) {
    return {
      ok: false,
      error: 'TOPE_GASTO_SESION_SUPERADO',
      nivel,
      perfil: tribunusConfig.modelos[nivel].perfil,
      costeEstimadoUsd,
      gastoProyectadoUsd,
      topeGastoSesionUsd: tope,
      dentroDeTope: false,
    };
  }

  return {
    ok: true,
    nivel,
    perfil: tribunusConfig.modelos[nivel].perfil,
    costeEstimadoUsd,
    gastoProyectadoUsd,
    topeGastoSesionUsd: tope,
    dentroDeTope: true,
  };
}
