# Roles IAM previos para crear por la persona operadora (`curia-run-*`)

Todos los roles de ejecución de **Shania IA - Bedrock Curia** se crean manualmente antes del despliegue con:
- **Límite de permisos obligatorio (`PermissionsBoundary`):** `arn:aws:iam::<CUENTA>:policy/curia-limite`
- **Permisos iniciales:** ninguno (el CDK los importa con `iam.Role.fromRoleName(..., { mutable: true })` y añade únicamente los mínimos mediante `addToPrincipalPolicy`).

| Nombre del rol | Pila CDK | Servicio de confianza (Trust Policy) | Uso |
|---|---|---|---|
| `curia-run-leer-s3` | `curia-herramientas` | `lambda.amazonaws.com` | Lambda `curia-leer-s3` (solo lectura en `demo/`). |
| `curia-run-proponer` | `curia-herramientas` | `lambda.amazonaws.com` | Lambda `curia-proponer-accion` (solo `PutItem` en `curia-propuestas`/`curia-registro` y `Query` de `votoId`). |
| `curia-run-senado` | `curia-herramientas` | `lambda.amazonaws.com` | Lambda `curia-convocar-senado` (SSM `/curia/parada`, Nova Lite `eu.` y registro). |
| `curia-run-interceptor` | `curia-herramientas` | `lambda.amazonaws.com` (ver nota abajo) | Lambda `curia-interceptor-contexto` (interceptor `REQUEST` del Gateway). |
| `curia-run-gateway` | `curia-pasarela` | `bedrock-agentcore.amazonaws.com` | AgentCore Gateway (`curia-pasarela-gateway`), invoca las 4 Lambdas y evalúa el Policy Engine. |
| `curia-run-freno` | `curia-gasto` | `lambda.amazonaws.com` | Lambda `curia-freno-gasto` (pone `/curia/parada` = `1` al recibir aviso del 85 % o alarma CloudWatch). |
| `curia-run-citar-corpus` | `curia-herramientas` | `lambda.amazonaws.com` | Lambda `curia-citar-corpus` (solo lectura en `demo/corpus/*`). |
| `curia-run-elegir-modelo` | `curia-herramientas` | `lambda.amazonaws.com` | Lambda `curia-elegir-modelo` (tribunus: decisión pura según `config/tribunus.json`). |
| `curia-run-guion` | `curia-herramientas` | `lambda.amazonaws.com` | Lambda `curia-redactar-guion` (solo `PutItem` PENDIENTE en `curia-propuestas` + `Query` en `curia-registro`). |
| `curia-run-imagen` | `curia-herramientas` | `lambda.amazonaws.com` | Lambda `curia-proponer-imagen` (esqueleto sin activar; solo `PutItem` PENDIENTE en `curia-propuestas`). |
| `curia-run-subtitular` | `curia-herramientas` | `lambda.amazonaws.com` | Lambda `curia-subtitular` (solo `PutItem` PENDIENTE en `curia-propuestas` para `demo/audio/`). |
| `curia-run-evaluador` | `curia-evaluacion` | `lambda.amazonaws.com` | Lambda `curia-evaluador-irreversible` (evaluador de código sobre trazas). |
| `curia-run-eval-online` | `curia-evaluacion` | `bedrock-agentcore.amazonaws.com` | Configuración de evaluación online (`OnlineEvaluationConfig`) en AgentCore Evaluations. |
| `curia-run-agente` | `curia-agente` | `bedrock-agentcore.amazonaws.com` con `aws:SourceAccount` + `aws:SourceArn` (ver `politicas/trust-curia-run-agente.json`) | AgentCore Runtime del Director (`curia_director`). |

> **Nota técnica importante sobre `curia-run-interceptor`:** aunque el encargo C1 menciona la confianza `bedrock-agentcore.amazonaws.com` en el apartado del interceptor, `interceptor_contexto` es una **función AWS Lambda** invocada por el Gateway (quien ya usa `curia-run-gateway` con confianza `bedrock-agentcore.amazonaws.com` y permiso `lambda:InvokeFunction`). En AWS, el rol de ejecución (`Role`) de una función Lambda debe confiar en **`lambda.amazonaws.com`** (o AWS rechazará `CreateFunction` al intentar desplegar). Si se desea restringir quién invoca la función, el control está en el `lambda:InvokeFunction` de `curia-run-gateway` y en la política de recurso de la Lambda.
