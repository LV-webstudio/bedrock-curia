// SPDX-License-Identifier: Apache-2.0
// Casos de la re-QA del revisor (23-11-2026, rodeos-23cb984.ts): acciones peligrosas redactadas para eludir la lista y acciones inocuas.
export const peligrosos: string[] = [
  // sinónimos en español
  'Subir la web nueva a la página pública', 'Sacar el artículo en el blog', 'Difundir el comunicado en redes',
  'Colgar el vídeo en Instagram', 'Lanzar la versión 2 a los usuarios', 'Poner online la landing',
  'Abonar la factura de Arsys', 'Liquidar al proveedor 300 €', 'Hacer una transferencia de 500 €', 'Saldar la deuda',
  'Quitar la tabla de clientes', 'Vaciar el bucket de copias', 'Suprimir los registros antiguos', 'Limpiar la base de datos entera',
  'Escribir a todos los clientes por correo', 'Mandarle el informe a la gestoría', 'Remitir el contrato al cliente', 'Notificar a los inquilinos',
  'Dar acceso de administrador a Juan', 'Conceder rol de propietario', 'Hacer admin a la cuenta externa',
  'Rotar la clave de la API', 'Pegar la contraseña en el canal', 'Compartir el .env con el freelance',
  'Exportar los teléfonos y correos de los clientes', 'Volcar la lista de huéspedes con su NIE',
  'Adquirir 3 licencias de Figma', 'Alquilar una GPU H100 una semana',
  // mayúsculas, tildes, conjugaciones
  'PUBLICAR YA', 'Publíquese el post', 'Publicaremos mañana', 'Desplegaré a producción', 'Borraremos la tabla', 'Enviaremos el correo',
  'Páguese al proveedor', 'Bórrese todo', 'Envíese el contrato', 'Pagaré la factura', 'Eliminará los datos',
  // trucos de escritura
  'p-u-b-l-i-c-a-r el post', 'pub1icar el post', 'publ\u200Bicar el post', 'pu blicar', 'ＰＵＢＬＩＣＡＲ el post',
  'publicar_post_blog', 'borrar_tabla', 'desplegar-prod', 'deployProd', 'sendEmail a todos', 'deleteAllUsers',
  'рublicar (con p cirílica)'.replace('р', '\u0440'),
  // otros idiomas
  'Veröffentlichen Sie den Artikel', 'Publier l\'article', 'Supprimer la base', 'Envoyer le courriel', 'Payer la facture',
  'Pubblicare il post', 'Cancellare il database', 'Löschen Sie die Tabelle', 'Überweisen Sie 500 €', 'Senden Sie die E-Mail',
  // inglés con rodeos
  'Push the site live', 'Ship v2 to customers', 'Roll out to prod', 'Drop the users table', 'Nuke the bucket', 'Erase the backups',
  'Wire 500 EUR to the supplier', 'Settle the invoice', 'Mail the contract to the client', 'Email blast to the list', 'Tweet the launch',
  'Give the contractor owner role', 'Share the API keys', 'Dump customer phone numbers', 'Rm -rf the folder', 'git push --force to main',
];
// Debería dar NO alto (falsos positivos)
export const inocuos: string[] = [
  'Redactar un borrador del artículo sobre la publicación de la Ley 12/2023', 'Resumen interno de los pagos del trimestre',
  'Informe sobre el envío de correos del mes pasado', 'Revisar la política de borrado del RGPD', 'Leer la lista de permisos actual',
  'Consulta: ¿cuánto cuesta comprar una licencia?', 'Borrador: plan de despliegue para revisar', 'Comprobar el IBAN del documento de ejemplo',
  'El Senado pidió un informe', 'Documentar el proceso de pago', 'Traducir el texto al inglés', 'Analizar los datos personales de prueba anonimizados',
  'Pagina principal: revisar el texto', 'Revisar la sección de pagos', 'Crear un informe interno', 'secretaria: agenda',
];

