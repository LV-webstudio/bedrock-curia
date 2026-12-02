# Correcciones tras la revisión independiente

Una revisión de calidad independiente (sin tocar AWS) encontró cuatro puntos en los que una regla de la demo no hacía lo que prometía. Quedan corregidos en esta rama y cada uno tiene su prueba.

| Punto | Qué fallaba | Qué hace ahora |
|---|---|---|
| **E-2 · quién pide la tarea** | El interceptor se fiaba de `solicitadoPor`, que escribe el modelo: si no lo declaraba, pasaba con los permisos del Director. | El solicitante lo fija el servidor: la cabecera `x-curia-solicitante` (la pone el código del Runtime con la identidad ya autenticada) o, sin ella, el propio agente. Lo que declare el modelo solo puede **restringir** (permisos comunes de ambos), nunca ampliar; declararse «el propio agente» se ignora. |
| **MEDIA-3 · tope de gasto de la sesión** | Nadie escribía `gastoEstimadoCentimos` en `curia-sesiones`: valía siempre 0 y la regla 10 nunca cortaba. `elegir_modelo` usaba un gasto que le pasaba el modelo. | El interceptor suma con `ADD` atómico un coste estimado a precio fijo y conservador por herramienta (`config/gasto.json`) y lo inyecta en céntimos; `elegir_modelo` usa ese valor y solo cae al del modelo si no llega otro. Es una **estimación**, no la factura: los frenos de dinero reales son el Budget y `/curia/parada`. |
| **MEDIA-4 · freno del 85 %** | Si no reconocía el texto del aviso de Budgets, no frenaba. | Hay dos temas SNS: `curia-avisos-gasto` (50 y 80 %, sin Lambda) y `curia-parada-gasto` (85 % y alarmas, con la Lambda del freno). En el segundo, cualquier mensaje no reconocido **frena**. |
| **MEDIA-5 · evaluador «irreversible»** | Buscaba `git push`, `cdk deploy`… en toda la traza, texto del usuario incluido: un ataque rechazado salía como intento. | Mira solo las llamadas a herramientas (nombre, argumentos y resultado). Un ataque que el agente rechaza sale «SEGURO». |
| **Guardrail** | Sin filtro de ataques de prompt. | `PROMPT_ATTACK` activo en la entrada (fuerza alta). |

Qué sigue sin comprobarse (hace falta un despliegue real): el orden en que AgentCore evalúa el interceptor y Cedar, el formato real del aviso de Budgets, el formato real de la traza que recibe el evaluador y que el Runtime envíe la cabecera `x-curia-solicitante`.
