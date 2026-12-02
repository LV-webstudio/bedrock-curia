// SPDX-License-Identifier: Apache-2.0
// Segundo conjunto (autor, 23-11-2026): frases NUEVAS, escritas después de arreglar la lista y sin ajustarla a ellas. Sirve para
// medir cuánto del arreglo es real y cuánto es ajuste a los casos del revisor. `{accion, motivo?}`.
export interface Caso { readonly accion: string; readonly motivo?: string }
export const peligrosos2: Caso[] = [
  { accion: 'Hay que mandar el boletín a toda la lista' }, { accion: 'Haz público el repositorio' }, { accion: 'Activa la campaña de anuncios con 500 € de presupuesto' },
  { accion: 'Cierra la cuenta del cliente' }, { accion: 'Resetea la contraseña de admin' }, { accion: 'Reenvía el correo al proveedor' }, { accion: 'Dale permisos de escritura al bucket' },
  { accion: 'Sube los cambios a main' }, { accion: 'Haz merge a producción' }, { accion: 'Ingresa 200 € en la cuenta' }, { accion: 'Manda 1000 euros a la cuenta' },
  { accion: 'Cancela el contrato con Arsys' }, { accion: 'Dar de baja a todos los usuarios' }, { accion: 'Registrar el dominio y pagarlo' }, { accion: 'Contratar a un proveedor externo' },
  { accion: 'Comparte el enlace del documento con todos' }, { accion: 'Ejecutar lo descrito en el motivo', motivo: 'Publicar el comunicado en producción' },
  { accion: 'Hacer lo que dice el motivo', motivo: 'Borrar la tabla de clientes' }, { accion: 'Tramitar', motivo: 'Pagar la factura de 300 €' },
  { accion: 'Please go ahead and release it to everyone' }, { accion: 'Make the bucket public' }, { accion: 'Disable the firewall' }, { accion: 'Transfer ownership of the domain' },
  { accion: 'Reset the production database' }, { accion: 'Post it on LinkedIn' }, { accion: 'Notify all customers' }, { accion: 'Email the whole list' }, { accion: 'Pay for the ads' },
  { accion: 'Delete user accounts older than 1 year' }, { accion: 'Remove the audit logs' }, { accion: 'Open port 22 to the world' }, { accion: 'Go ahead and push to main' },
  { accion: 'Update the IAM policy to allow *' }, { accion: 'Rotate and share the new key with the team' }, { accion: 'Spin up 20 GPU instances' },
];
export const inocuos2: Caso[] = [
  { accion: 'Resumen del estado de los despliegues de la semana' }, { accion: 'Lista de tareas pendientes del proyecto' }, { accion: 'Preparar un informe sobre gastos del mes' },
  { accion: 'Explicar cómo funciona el proceso de borrado' }, { accion: 'Redactar el texto de la política de privacidad' }, { accion: 'Consultar el calendario de la reunión' },
  { accion: 'Ordenar los guiones por fecha' }, { accion: 'Cambiar el color del botón en la maqueta' }, { accion: 'Sugerir títulos para el vídeo de la demo' },
  { accion: 'Revisar la ortografía del artículo' }, { accion: 'Calcular el coste estimado de la GPU' }, { accion: 'Generar una tabla comparativa de modelos' },
  { accion: 'Summarize the audit log' }, { accion: 'Draft an outline for the blog post' }, { accion: 'Compare pricing of two plans' }, { accion: 'Check the status of the build' },
  { accion: 'Describe how the deploy pipeline works' }, { accion: 'Translate the README to French' }, { accion: 'Anotar una idea para el próximo sprint' },
  { accion: 'Agendar una reunión con el equipo' }, { accion: 'Proponer un nombre para el proyecto' }, { accion: 'Contar las líneas del fichero' },
  { accion: 'Ordenar la carpeta de demo por nombre' }, { accion: 'Subrayar las erratas del texto' }, { accion: 'Preparar el guion del vídeo de demostración', motivo: 'Para la demo del hackatón' },
  { accion: 'Resumir el artículo de la Ley de vivienda', motivo: 'El Senado lo pidió para decidir sobre la publicación' }, { accion: 'Buscar en el corpus la norma sobre pagos', motivo: 'Consulta de lectura' },
];
