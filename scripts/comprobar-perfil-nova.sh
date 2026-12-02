#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Guion de solo lectura para que la persona operadora compruebe en eu-central-1 las regiones reales
# del perfil eu.amazon.nova-lite-v1:0 y la cuota de concurrencia de Lambda.
set -euo pipefail

REGION="${AWS_REGION:-eu-central-1}"
PERFIL="eu.amazon.nova-lite-v1:0"

echo "=== 1. Perfil de inferencia ${PERFIL} en ${REGION} ==="
aws bedrock get-inference-profile \
  --inference-profile-identifier "${PERFIL}" \
  --region "${REGION}"

echo "=== 2. Modelos Amazon disponibles en ${REGION} ==="
aws bedrock list-foundation-models \
  --region "${REGION}" \
  --by-provider amazon \
  --query "modelSummaries[?contains(modelId, 'nova')].{modelId:modelId,status:modelLifecycle.status}" \
  --output table

echo "=== 3. Cuota de concurrencia de Lambda en ${REGION} ==="
aws service-quotas get-service-quota \
  --service-code lambda \
  --quota-code L-B99A9384 \
  --region "${REGION}"
