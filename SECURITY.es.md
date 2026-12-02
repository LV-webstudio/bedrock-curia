# Política de seguridad

## Alcance
Este repositorio es una demostración con **datos sintéticos** (un estudio ficticio). No es un sistema de producción y no contiene datos reales de clientes, credenciales ni identificadores de cuenta de AWS.

## Cómo avisar de una vulnerabilidad
Por favor, **no abras una incidencia pública**. Usa el aviso privado de vulnerabilidades de GitHub (pestaña *Security* → «Report a vulnerability») e incluye qué has encontrado, cómo reproducirlo y qué impacto tiene. Intentamos contestar en 7 días.

## Qué entra
- Una forma de ejecutar una herramienta que las políticas Cedar deberían denegar (saltarse el interceptor, contexto falsificado, blanqueo de permisos).
- Una forma de superar el límite de permisos `curia-limite` o de llegar a datos fuera de `demo/`.
- Un secreto o un identificador de cuenta en el repositorio o en su historial.
- Una forma de burlar el freno de gasto.

## Qué no entra
Hallazgos que necesiten credenciales que no te hemos dado, denegación de servicio contra tu propia cuenta y cualquier cosa de los propios servicios de AWS (eso, a AWS).

## Despliegue
Los guiones de despliegue y borrado los lanza una persona con su propio perfil, nunca como cuenta raíz y nunca desde una automatización. No subas nunca claves, tokens ni identificadores de cuenta.
