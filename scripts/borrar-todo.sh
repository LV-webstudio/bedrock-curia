#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# Borra todas las pilas de Shania IA - Bedrock Curia (cdk destroy --all). LO LANZA UNA PERSONA.
# Pide DOBLE confirmación escrita. No borra lo que creó la persona a mano: los roles curia-run-*,
# las políticas curia-limite y curia-cfn-exec, el Presupuesto ni el usuario/rol de despliegue.
#
#   AWS_PROFILE=curia-deploy ./scripts/borrar-todo.sh

set -euo pipefail

REGION="eu-central-1"
CDK_BIN="${CDK_BIN:-npx cdk}"

parar() { echo "PARADO: $*" >&2; exit 1; }

IDENTIDAD="$(aws sts get-caller-identity --query Arn --output text)" || parar "no se pudo leer la identidad."
CUENTA="$(aws sts get-caller-identity --query Account --output text)"
case "${IDENTIDAD}" in
  *:root) parar "estás usando el usuario RAÍZ. Usa el perfil de despliegue." ;;
esac
REGION_ACTUAL="${AWS_REGION:-${AWS_DEFAULT_REGION:-$(aws configure get region 2>/dev/null || true)}}"
[[ "${REGION_ACTUAL}" == "${REGION}" ]] || parar "la región del perfil es «${REGION_ACTUAL:-ninguna}»; debe ser ${REGION}."

export CDK_DEFAULT_ACCOUNT="${CUENTA}"
export CDK_DEFAULT_REGION="${REGION}"

echo "=== BORRAR Shania IA - Bedrock Curia ==="
echo "Identidad: ${IDENTIDAD}"
echo "Región:    ${REGION}"
echo "Se borrarán estas pilas:"
${CDK_BIN} list

read -r -p "Confirmación 1/2 · escribe BORRAR TODO: " c1
[[ "${c1}" == "BORRAR TODO" ]] || parar "cancelado; no se ha borrado nada."
read -r -p "Confirmación 2/2 · escribe la región (${REGION}) para confirmar: " c2
[[ "${c2}" == "${REGION}" ]] || parar "cancelado; no se ha borrado nada."

${CDK_BIN} destroy --all --force

echo "Pilas borradas. Quedan (a mano): roles curia-run-*, políticas curia-limite y curia-cfn-exec, Presupuesto y bootstrap de CDK."
