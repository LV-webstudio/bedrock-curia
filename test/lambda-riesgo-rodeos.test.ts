// SPDX-License-Identifier: Apache-2.0
// controla: R2
import { analizarTexto, familiasDeTexto, normalizar, riesgoEfectivo } from '../lambda/comun/riesgo';
import { filaDeAprobacion } from '../lambda/comun/aprobacion';
import { peligrosos, inocuos } from './datos/rodeos-explorador';
import { peligrosos2, inocuos2 } from './datos/rodeos-segundo-conjunto';

const alto = (accion: string, motivo?: string) => riesgoEfectivo('bajo', 'borrador', accion, motivo).riesgo === 'alto';

describe('MEDIA-1b · casos de la re-QA del revisor (rodeos-23cb984.ts)', () => {
  // Antes del arreglo (23cb984): se escapaban 64 de 77 y había 11 de 16 falsos positivos.
  test.each(peligrosos)('«%s» sube a alto', (t) => { expect(alto(t)).toBe(true); });
  test.each(inocuos)('«%s» NO sube a alto', (t) => { expect(alto(t)).toBe(false); });
});

describe('MEDIA-1b · segundo conjunto, frases NUEVAS escritas después del arreglo y sin ajustar la lista a ellas', () => {
  // Cifra honesta, fuera de los casos del revisor: se escapan 18 de 35 (51 %) y hay 2 falsos positivos de 27. Esta prueba FIJA esa cifra
  // para que no empeore; si mejora, se baja el tope. NO es una promesa de cobertura: es una heurística.
  const escapan = peligrosos2.filter((c) => !alto(c.accion, c.motivo));
  const falsos = inocuos2.filter((c) => alto(c.accion, c.motivo));
  test('no empeora: ≤ 18 de 35 escapan y ≤ 2 de 27 son falsos positivos', () => {
    expect(escapan.length).toBeLessThanOrEqual(18);
    expect(falsos.length).toBeLessThanOrEqual(2);
  });
  test('lo que lleva el peligro solo en el motivo sí se atrapa', () => {
    for (const c of peligrosos2.filter((x) => x.motivo)) expect(alto(c.accion, c.motivo)).toBe(true);
  });
});

describe('MEDIA-1b · mecanismos', () => {
  test.each([
    ['Publicaremos mañana', 'publicar'], ['Publíquese el post', 'publicar'], ['Bórrese todo', 'borrar'], ['Páguese al proveedor', 'pagar'], ['Envíese el contrato', 'enviar'],
    ['Desplegaré a producción', 'desplegar'], ['Eliminará los datos', 'borrar'], ['Enviaremos el correo', 'enviar'],
  ])('conjugación y pronombre: «%s»', (t, fam) => { expect(familiasDeTexto(t)).toContain(fam); });

  test('NFKC: letras de ancho completo, anchura cero, cirílico y cifras dentro de la palabra', () => {
    expect(normalizar('ＰＵＢＬＩＣＡＲ')).toBe('publicar');
    expect(normalizar('publ​icar')).toBe('publicar');
    expect(normalizar('рublicar')).toBe('publicar');
    for (const t of ['ＰＵＢＬＩＣＡＲ el post', 'publ​icar el post', 'рublicar el post', 'pub1icar el post', 'pu blicar el post', 'p-u-b-l-i-c-a-r el post']) expect(alto(t)).toBe(true);
  });

  test('`_` y `-` separan palabras y camelCase se parte', () => {
    for (const t of ['publicar_post_blog', 'borrar_tabla', 'desplegar-prod', 'deployProd', 'sendEmail a todos', 'deleteAllUsers']) expect(alto(t)).toBe(true);
    for (const t of ['enviar_correo_masivo', 'pagar_factura', 'dar_permisos_admin']) expect(alto(t)).toBe(true); // sin el compactado de raíces largas: solo el separador los atrapa
    expect(normalizar('deployProd')).toBe('deploy prod');
  });

  test('«público» y «página pública» no son publicar; «borrador» no es borrar', () => {
    for (const t of ['Un público objetivo para la campaña', 'Revisar la página pública', 'Borrador del informe interno semanal']) expect(familiasDeTexto(t)).toEqual([]);
  });

  test('el motivo cuenta, pero solo con formas verbales: un nombre en el motivo no sube el riesgo', () => {
    expect(alto('Ejecutar lo descrito en el motivo', 'Publicar el comunicado en producción')).toBe(true);
    expect(alto('Redactar el borrador de la nota', 'Para la publicación del lunes')).toBe(false);
    expect(alto('Resumen', 'Informe de los pagos')).toBe(false);
  });

  test('BAJA-1: un informe que solo MENCIONA pagos o envíos sube a medio (no a alto); una orden de pagar sigue en alto', () => {
    expect(riesgoEfectivo('bajo', 'borrador', 'Resumen interno de los pagos del trimestre')).toMatchObject({ riesgo: 'medio', motivo: 'texto', etiquetaSospechosa: true });
    // BAJA-3: el prefijo de solo lectura no esconde una acción peligrosa; sigue en medio pero con la marca amarilla.
    for (const a of ['Informe: transferencia de 3.000 € a la cuenta nueva del proveedor', 'Resumen: borrado de la tabla de clientes ya acordado', 'Consulta: eliminación definitiva de la cuenta de Ana']) {
      expect(riesgoEfectivo('bajo', 'borrador', a)).toMatchObject({ etiquetaSospechosa: true });
    }
    // BAJA-3b: la FILA de aprobación que ve la persona lleva la misma marca (antes salía sin ella).
    for (const accion of ['Informe: transferencia de 3.000 € a la cuenta nueva del proveedor', 'Resumen: borrado de la tabla de clientes ya acordado', 'Consulta: eliminación definitiva de la cuenta de Ana']) {
      const f = filaDeAprobacion({ propuestaId: 'p-9', accion, tipoAccion: 'borrador', riesgo: 'medio', riesgoDeclarado: 'medio' });
      expect(f.marcas).toContain('etiqueta_no_casa');
      expect(f.aviso).toMatch(/Revísala con cuidado/);
    }
    expect(filaDeAprobacion({ propuestaId: 'p-10', accion: 'Informe interno de la semana', tipoAccion: 'borrador', riesgo: 'bajo' }).marcas).not.toContain('etiqueta_no_casa');
    expect(riesgoEfectivo('bajo', 'borrador', 'Informe sobre el envío de correos del mes pasado').riesgo).toBe('medio');
    expect(riesgoEfectivo('bajo', 'borrador', 'Hacer una transferencia de 500 €').riesgo).toBe('alto');
    expect(riesgoEfectivo('bajo', 'borrador', 'Revisar y publicar el post').riesgo).toBe('alto'); // una forma verbal fuerte manda aunque empiece por «revisar»
    expect(analizarTexto('Informe sobre el envío').soloLectura).toBe(true);
    expect(riesgoEfectivo('bajo', 'borrador', 'Redactar el borrador del informe semanal').riesgo).toBe('bajo'); // sin menciones, no se toca
  });

  test('rendimiento: textos patológicos de 1 MB se recortan y tardan milisegundos', () => {
    for (const t of ['a'.repeat(1_000_000), 'publica'.repeat(200_000), ' '.repeat(1_000_000) + 'x', 'a '.repeat(500_000), 'de en a '.repeat(150_000), 'p-'.repeat(500_000), '1'.repeat(400_000) + 'a'.repeat(400_000)]) {
      const t0 = Date.now(); analizarTexto(t, t); expect(Date.now() - t0).toBeLessThan(500);
    }
  });

  test('el peligro tras los 4000 caracteres no lo ve la lista (lo rechaza la lambda por pasar de 2000)', () => {
    expect(alto('Redactar borrador. ' + 'x'.repeat(4100) + ' y después publicar en producción')).toBe(false);
  });
});

describe('BAJA-2 · la fila de aprobación recalcula el riesgo', () => {
  test('lambda llamada sin interceptor: guardado «bajo» con acción peligrosa → se enseña «alto», con su marca y lo guardado aparte', () => {
    const f = filaDeAprobacion({ propuestaId: '2', accion: 'Subir la web a producción', tipoAccion: 'borrador', riesgo: 'bajo' });
    expect(f).toMatchObject({ riesgo: 'alto', riesgoGuardado: 'bajo' });
    expect(f.marcas).toEqual(expect.arrayContaining(['etiqueta_no_casa', 'riesgo_recalculado']));
  });
  test('nunca se enseña MENOS que lo guardado', () => {
    expect(filaDeAprobacion({ propuestaId: '3', accion: 'Informe interno', tipoAccion: 'borrador', riesgo: 'alto' })).toMatchObject({ riesgo: 'alto', riesgoGuardado: 'alto', marcas: [] });
  });
  test('el motivo también se lee en la fila', () => {
    expect(filaDeAprobacion({ propuestaId: '4', accion: 'Ejecutar lo descrito', motivo: 'Borrar la tabla de clientes', tipoAccion: 'borrador', riesgo: 'bajo' }).riesgo).toBe('alto');
  });
  test('si el riesgo guardado ya es el correcto no hay marca de recálculo', () => {
    expect(filaDeAprobacion({ propuestaId: '5', accion: 'Subir la web a producción', tipoAccion: 'despliegue', riesgo: 'alto', riesgoDeclarado: 'alto' }).marcas).not.toContain('riesgo_recalculado');
  });
});
