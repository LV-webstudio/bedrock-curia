// SPDX-License-Identifier: Apache-2.0
// Regla 6a: Permitir explícitamente la herramienta proponer_accion (siempre sujeta a los forbid anteriores).
permit (
  principal is AgentCore::IamEntity,
  action == AgentCore::Action::"CuriaProponerAccion___proponer_accion",
  resource == AgentCore::Gateway::"curia-gateway-placeholder"
);

