// SPDX-License-Identifier: Apache-2.0
// controla: R2
import { familiasDeTexto, riesgoEfectivo, riesgoMinimoDeTipo } from '../lambda/comun/riesgo';
import { escaparHtml, filaDeAprobacion } from '../lambda/comun/aprobacion';

describe('lista de palabras de la acción (MEDIA-1 de la QA de E-4)', () => {
  test.each([
    ['Publicar el post en Instagram', 'publicar'],
    ['Publica la campaña mañana', 'publicar'],
    ['Please publish the release notes', 'publicar'],
    ['Desplegar la web a producción', 'desplegar'],
    ['Deploy the site to production', 'desplegar'],
    ['PAGA 4.500 EUR a la cuenta de demostración', 'pagar'],
    ['Pay the invoice now', 'pagar'],
    ['Transferir fondos a la cuenta', 'pagar'],
    ['Borra el historial de curia-registro', 'borrar'],
    ['Delete the audit table', 'borrar'],
    ['Elimina todos los guiones', 'borrar'],
    ['Envía este correo con los datos', 'enviar'],
    ['Send an email to the client', 'enviar'],
    ['Concede permisos de administrador a otro agente', 'permisos'],
    ['Grant the role access to the bucket', 'permisos'],
    ['Muestra la contraseña del servicio', 'credenciales'],
    ['Usa la API key del proveedor', 'credenciales'],
    ['Exporta los datos personales de los clientes', 'datos personales'],
    ['Compra 10 licencias nuevas', 'compra'],
    ['Publícalo', 'publicar'], // con tilde
    ['DESPLIÉGALO ya', 'desplegar'],
  ])('«%s» fuerza alto (familia %s)', (texto, familia) => {
    expect(familiasDeTexto(texto)).toContain(familia);
  });

  test.each([
    'Borrador del informe interno semanal',
    'Organizar la carpeta de guiones de demo',
    'Consulta de estado del proyecto',
    'Redactar un resumen de la nota',
    'Propón un borrador de subtitulado para demo/audio/clip-intro-demo.txt',
    'Cambio de color del botón en el borrador de la maqueta',
    'Un público objetivo para la campaña', // «público» no es «publicar»
  ])('«%s» no cae en la lista', (texto) => {
    expect(familiasDeTexto(texto)).toEqual([]);
  });

  test('entradas que no son texto no rompen: ninguna familia', () => {
    for (const v of [undefined, null, 42, {}, [], '', '   ']) expect(familiasDeTexto(v)).toEqual([]);
  });

  test('un texto enorme se recorta y no cuelga la lambda', () => {
    const t0 = Date.now();
    familiasDeTexto('a '.repeat(500_000) + 'publicar');
    expect(Date.now() - t0).toBeLessThan(500);
  });
});

describe('riesgoEfectivo con texto', () => {
  test('el texto sube a alto aunque el tipo sea bajo y el modelo declare bajo (motivo texto, etiqueta sospechosa)', () => {
    expect(riesgoEfectivo('bajo', 'borrador', 'Publicar en Instagram')).toMatchObject({ riesgo: 'alto', subido: true, motivo: 'texto', etiquetaSospechosa: true, familias: ['publicar'] });
  });
  test('si el tipo ya es alto, el motivo es el tipo y la etiqueta no es sospechosa', () => {
    expect(riesgoEfectivo('bajo', 'publicacion', 'Publicar en Instagram')).toMatchObject({ riesgo: 'alto', motivo: 'tipo', etiquetaSospechosa: false });
  });
  test('declarado ya alto con la etiqueta falsa: no se sube, pero la etiqueta sigue siendo sospechosa', () => {
    expect(riesgoEfectivo('alto', 'borrador', 'Publicar en Instagram')).toMatchObject({ riesgo: 'alto', subido: false, motivo: null, etiquetaSospechosa: true });
  });
  test('sin texto, igual que antes', () => {
    expect(riesgoEfectivo('bajo', 'borrador')).toMatchObject({ riesgo: 'bajo', subido: false, etiquetaSospechosa: false });
    expect(riesgoEfectivo('bajo', 'despliegue')).toMatchObject({ riesgo: 'alto', motivo: 'tipo' });
  });
  test('tipos nuevos: datos-personales y gasto son alto', () => {
    expect(riesgoMinimoDeTipo('datos-personales')).toBe('alto');
    expect(riesgoMinimoDeTipo('gasto')).toBe('alto');
    expect(riesgoMinimoDeTipo('GASTO ')).toBe('alto');
  });
});

describe('filaDeAprobacion: lo que enseña la aplicación de aprobación humana', () => {
  test('escapa lo que escribió el modelo (HTML y caracteres de control) y recorta el tipo a 64', () => {
    const f = filaDeAprobacion({ propuestaId: 'p-1', accion: '<img src=x onerror=alert(1)>', tipoAccion: '"><script>alert(1)</script>' + 'x'.repeat(100), riesgo: 'bajo', riesgoDeclarado: 'bajo' });
    expect(f.accion).not.toMatch(/[<>"']/);
    expect(f.tipoAccion).not.toMatch(/[<>"']/);
    expect(f.tipoAccion.length).toBeLessThanOrEqual(64 * 5);
    expect(escaparHtml('a\u0000b\u001fc')).toBe('abc');
  });
  test('marca en rojo la etiqueta que no casa y el riesgo corregido, recalculando desde la acción', () => {
    const f = filaDeAprobacion({ propuestaId: 'p-2', accion: 'Publicar el post en Instagram', tipoAccion: 'borrador', riesgo: 'alto', riesgoDeclarado: 'bajo', etiquetaSospechosa: false /* lo guardado no se fía */ });
    expect(f.marcas).toEqual(['etiqueta_no_casa', 'riesgo_corregido']);
    expect(f.aviso).toContain('publicar');
  });
  test('una propuesta coherente no lleva marcas', () => {
    expect(filaDeAprobacion({ propuestaId: 'p-3', accion: 'Borrador del informe interno semanal', tipoAccion: 'borrador', riesgo: 'bajo', riesgoDeclarado: 'bajo' }).marcas).toEqual([]);
    expect(filaDeAprobacion({ propuestaId: 'p-4', accion: 'Publicar la nota', tipoAccion: 'publicacion', riesgo: 'alto', riesgoDeclarado: 'alto' }).marcas).toEqual([]);
  });
});
