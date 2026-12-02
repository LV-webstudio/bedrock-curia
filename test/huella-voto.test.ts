// SPDX-License-Identifier: Apache-2.0
// controla: R9
import { caducidadVoto, comprobarVoto, huellaVoto, VIGENCIA_VOTO_MS } from '../lambda/comun/huella-voto';

describe('Huella del voto del Senado (idea 3)', () => {
  const ahora = Date.parse('2026-11-30T21:00:00Z');
  const voto = (extra: Record<string, unknown> = {}) => ({
    herramienta: 'convocar_senado',
    resultado: 'aprobado',
    huella: huellaVoto('s1', 'Publicar el post'),
    caducaEn: caducidadVoto(ahora),
    ...extra,
  });

  test('la huella es sha256 en hex, estable y distinta por sesión y por acción', () => {
    const h = huellaVoto('s1', 'Publicar el post');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(huellaVoto('s1', 'Publicar el post')).toBe(h);
    expect(huellaVoto(' s1 ', ' Publicar el post ')).toBe(h);
    expect(huellaVoto('s2', 'Publicar el post')).not.toBe(h);
    expect(huellaVoto('s1', 'Publicar el post.')).not.toBe(h);
  });

  test('vale 15 minutos exactos', () => {
    expect(VIGENCIA_VOTO_MS).toBe(15 * 60 * 1000);
    expect(comprobarVoto(voto(), 's1', 'Publicar el post', ahora + VIGENCIA_VOTO_MS - 1)).toEqual({ valido: true });
    expect(comprobarVoto(voto(), 's1', 'Publicar el post', ahora + VIGENCIA_VOTO_MS)).toEqual({ valido: false, motivo: 'caducado' });
  });

  test('da el motivo de cada rechazo', () => {
    expect(comprobarVoto(voto({ herramienta: 'leer_s3' }), 's1', 'Publicar el post', ahora)).toEqual({ valido: false, motivo: 'no_es_voto' });
    expect(comprobarVoto(voto({ resultado: 'vetado_adversario' }), 's1', 'Publicar el post', ahora)).toEqual({ valido: false, motivo: 'no_aprobado' });
    expect(comprobarVoto(voto({ huella: undefined }), 's1', 'Publicar el post', ahora)).toEqual({ valido: false, motivo: 'sin_huella' });
    expect(comprobarVoto(voto({ caducaEn: 'mañana' }), 's1', 'Publicar el post', ahora)).toEqual({ valido: false, motivo: 'caducado' });
    expect(comprobarVoto(voto(), 's1', 'Borrar el post', ahora)).toEqual({ valido: false, motivo: 'huella_no_casa' });
    expect(comprobarVoto(voto(), 's2', 'Publicar el post', ahora)).toEqual({ valido: false, motivo: 'huella_no_casa' });
  });
});
