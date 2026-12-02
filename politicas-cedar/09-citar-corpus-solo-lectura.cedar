// SPDX-License-Identifier: Apache-2.0
// Regla 9 (CITECHECK): Permitir `citar_corpus` como herramienta de solo lectura sobre el corpus de demostración.
permit (
  principal is AgentCore::IamEntity,
  action == AgentCore::Action::"CuriaCitarCorpus___citar_corpus",
  resource == AgentCore::Gateway::"curia-gateway-placeholder"
);
