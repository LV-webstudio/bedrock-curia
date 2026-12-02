#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# Despliegue guiado de Shania IA - Bedrock Curia. LO LANZA UNA PERSONA, con su propio perfil de AWS.
# Ningún agente de IA debe ejecutarlo.
#
#   AWS_PROFILE=curia-deploy ./scripts/desplegar.sh
#
# Qué hace, en este orden:
#   1. Comprobaciones previas de SOLO LECTURA (identidad, región, roles, límite de permisos, modelos).
#   2. cdk bootstrap (solo si CDKToolkit no existe), con la política curia-cfn-exec.
#   3. cdk diff + cdk deploy, pila a pila: Datos, Herramientas, Gasto (el freno de gasto antes que el agente), Pasarela, Agente, Evaluación.
# Pide una confirmación escrita ANTES de cada paso que cambie algo. Cualquier otra respuesta para el script.
#
# Variables opcionales: CDK_BIN (por defecto «npx cdk»), REGION (solo eu-central-1).

set -euo pipefail

REGION="eu-central-1"
CDK_BIN="${CDK_BIN:-npx cdk}"
POLITICA_CFN="curia-cfn-exec"
LIMITE="curia-limite"
# Orden de despliegue: id de la pila en el CDK -> nombre de la pila en CloudFormation
PILAS=(CuriaDatos CuriaHerramientas CuriaGasto CuriaPasarela CuriaAgente CuriaEvaluacion)
ROLES_RUN=(
  leer-s3 proponer senado citar-corpus elegir-modelo guion imagen subtitular
  interceptor freno evaluador gateway agente eval-online
)

parar() { echo "PARADO: $*" >&2; exit 1; }

confirmar() {
  local texto="$1" respuesta
  echo
  echo ">>> ${texto}"
  read -r -p "    Escribe SI en mayúsculas para continuar (otra cosa cancela): " respuesta
  [[ "${respuesta}" == "SI" ]] || parar "cancelado por la persona operadora; no se ha cambiado nada más."
}

echo "=== Shania IA - Bedrock Curia · despliegue guiado ==="

# ---------------------------------------------------------------- 1. Solo lectura
echo
echo "[1/3] Comprobaciones previas (solo lectura)"

IDENTIDAD="$(aws sts get-caller-identity --query Arn --output text)" || parar "no se pudo leer la identidad (¿sesión caducada?)."
CUENTA="$(aws sts get-caller-identity --query Account --output text)"
[[ -n "${CUENTA}" ]] || parar "sin identificador de cuenta."
case "${IDENTIDAD}" in
  *:root) parar "estás usando el usuario RAÍZ de la cuenta. Usa el perfil de despliegue (rol curia-deploy)." ;;
esac
echo "  identidad: ${IDENTIDAD}"

REGION_ACTUAL="${AWS_REGION:-${AWS_DEFAULT_REGION:-$(aws configure get region 2>/dev/null || true)}}"
[[ "${REGION_ACTUAL}" == "${REGION}" ]] || parar "la región del perfil es «${REGION_ACTUAL:-ninguna}»; debe ser ${REGION}."
echo "  región: ${REGION}"

aws iam get-policy --policy-arn "arn:aws:iam::${CUENTA}:policy/${LIMITE}" >/dev/null 2>&1 \
  || parar "no existe la política ${LIMITE} (límite de permisos)."
aws iam get-policy --policy-arn "arn:aws:iam::${CUENTA}:policy/${POLITICA_CFN}" >/dev/null 2>&1 \
  || parar "no existe la política ${POLITICA_CFN} (permisos de CloudFormation para el bootstrap)."
echo "  políticas ${LIMITE} y ${POLITICA_CFN}: existen"

for r in "${ROLES_RUN[@]}"; do
  aws iam get-role --role-name "curia-run-${r}" >/dev/null 2>&1 \
    || parar "falta el rol curia-run-${r}. Los 14 roles se crean ANTES de desplegar (docs/ROLES-PARA-OPERADORA.md)."
done
echo "  roles curia-run-*: los ${#ROLES_RUN[@]} existen"

aws bedrock list-foundation-models --region "${REGION}" --by-provider amazon --query "modelSummaries[?contains(modelId,'nova')].modelId" --output text \
  | grep -q nova || parar "no se ven modelos Amazon Nova en ${REGION} con este perfil."
echo "  modelos Amazon Nova: visibles en ${REGION}"

echo "  créditos y saldo: compruébalos tú en https://console.aws.amazon.com/billing/home#/credits"
echo "  Presupuesto «curia-80» con su acción de bloqueo: debe existir ANTES de seguir (ver docs)."

export CDK_DEFAULT_ACCOUNT="${CUENTA}"
export CDK_DEFAULT_REGION="${REGION}"

# ---------------------------------------------------------------- 2. Bootstrap
echo
echo "[2/3] Bootstrap de CDK"
if aws cloudformation describe-stacks --region "${REGION}" --stack-name CDKToolkit >/dev/null 2>&1; then
  echo "  CDKToolkit ya existe: no se vuelve a hacer el bootstrap."
else
  confirmar "CAMBIA ALGO: cdk bootstrap en ${REGION} con --cloudformation-execution-policies ${POLITICA_CFN}"
  ${CDK_BIN} bootstrap \
    --cloudformation-execution-policies "arn:aws:iam::${CUENTA}:policy/${POLITICA_CFN}" \
    "aws://${CUENTA}/${REGION}"
fi

# ---------------------------------------------------------------- 3. Pila a pila
echo
echo "[3/3] Pilas, una a una (diff, confirmación y despliegue)"
for pila in "${PILAS[@]}"; do
  echo
  echo "---- ${pila} ----"
  ${CDK_BIN} diff "${pila}" || true   # diff devuelve 1 si hay cambios: es normal
  confirmar "CAMBIA ALGO: cdk deploy ${pila}"
  ${CDK_BIN} deploy "${pila}" --require-approval broadening
done

echo
echo "Listo. Siguiente paso: scripts/probar-director.sh (prueba de humo)."
echo "Para borrarlo todo: scripts/borrar-todo.sh"
