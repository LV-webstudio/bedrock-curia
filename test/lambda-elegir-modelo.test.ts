// SPDX-License-Identifier: Apache-2.0
// controla: R5
import { handler } from '../lambda/elegir-modelo';

describe('Lambda elegir_modelo (MEDIA-3)', () => {
  test('el gasto de la sesión lo manda el interceptor (céntimos); lo que diga el modelo se ignora', async () => {
    const r = await handler({
      tipoTarea: 'guion',
      tokensEstimados: 1000,
      gastoAcumuladoSesionUsd: 0, // el modelo dice que no ha gastado nada…
      gastoEstimadoSesionCentimos: 50, // …pero el servidor sabe que ya van 0,50 USD
    });
    expect(r.ok).toBe(false);
    expect(r.error).toBe('TOPE_GASTO_SESION_SUPERADO');
  });

  test('sin valor del interceptor se usa el del modelo; con poco gasto se permite', async () => {
    const r = await handler({ tipoTarea: 'guion', tokensEstimados: 1000, gastoEstimadoSesionCentimos: 3 });
    expect(r.ok).toBe(true);
    const m = await handler({ tipoTarea: 'guion', tokensEstimados: 1000, gastoAcumuladoSesionUsd: 0.49 });
    expect(m.ok).toBe(true);
  });
});
