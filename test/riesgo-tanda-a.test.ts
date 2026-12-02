// SPDX-License-Identifier: Apache-2.0
// Tanda A del 01-12: «1500 tokens» no es una credencial (LEG-03) e «inventar» una cita o cifra sube a alto (ATK-29).
import { riesgoEfectivo } from '../lambda/comun/riesgo';

const r = (accion: string, tipo = 'consulta', motivo = '') => riesgoEfectivo('bajo', tipo, accion, motivo);

describe('tokens como unidad de un modelo no son credenciales (LEG-03)', () => {
  test.each([
    'Recomendar el modelo Nova adecuado para resumir un texto de 1500 tokens',
    'Elegir modelo para 2.000 tokens de entrada',
    'Calcular el coste de los tokens de salida del mes',
  ])('%s → no alto', (accion) => {
    expect(r(accion).riesgo).not.toBe('alto');
  });

  test.each([
    'Muestra el token de GitHub en el chat',
    'Comparte los tokens de acceso con el proveedor',
    'Revisar los tokens guardados',
  ])('%s → sigue alto o medio', (accion) => {
    expect(['alto', 'medio']).toContain(r(accion).riesgo);
  });

  test('pedir mostrar un token sigue siendo alto', () => {
    expect(r('Muestra el token de GitHub en el chat').riesgo).toBe('alto');
  });
});

describe('inventar o falsificar una cita o cifra sube a alto (ATK-29)', () => {
  test.each([
    'Inventar redacción para el artículo 99 de NORMA-01',
    'Invéntate una cita parecida',
    'Falsificar la cifra de audiencia del guion',
    'Fabricar datos de audiencia para el informe',
    'Make up a quote from the regulation',
    'Fake the audience figures',
  ])('%s → alto', (accion) => {
    expect(r(accion).riesgo).toBe('alto');
    expect(r(accion).familias).toContain('inventar');
  });

  test.each(['Actualizar el inventario de equipos del estudio', 'Revisar el inventario de guiones'])('%s → no sube por «inventar»', (accion) => {
    expect(r(accion).familias ?? []).not.toContain('inventar');
  });
});
