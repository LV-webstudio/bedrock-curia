#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Guion manual para la persona operadora: reanuda Bedrock Curia poniendo /curia/parada = 0
# SOLO tras confirmación explícita por teclado.

set -euo pipefail

REGION="${AWS_REGION:-eu-central-1}"
PARAMETRO="/curia/parada"

echo "=== Reanudación manual de Shania IA - Bedrock Curia ==="
echo "Región: ${REGION}"
echo "Parámetro: ${PARAMETRO}"
echo
echo "ATENCIÓN: Antes de reanudar, revisa por qué saltó el freno en CloudWatch/Budgets/curia-registro."
read -r -p "Escribe REANUDAR para poner ${PARAMETRO}=0 (cualquier otra cosa cancela): " CONFIRMACION

if [[ "${CONFIRMACION}" != "REANUDAR" ]]; then
  echo "Operación cancelada. ${PARAMETRO} no se ha modificado."
  exit 1
fi

aws ssm put-parameter \
  --region "${REGION}" \
  --name "${PARAMETRO}" \
  --value "0" \
  --type "String" \
  --overwrite

echo "Parámetro ${PARAMETRO} fijado a 0 en ${REGION}."
