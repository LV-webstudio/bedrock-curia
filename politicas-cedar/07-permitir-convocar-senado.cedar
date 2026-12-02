// SPDX-License-Identifier: Apache-2.0
// Regla 6b: Permitir explícitamente la herramienta convocar_senado (siempre sujeta a los forbid anteriores).
permit (
  principal is AgentCore::IamEntity,
  action == AgentCore::Action::"CuriaConvocarSenado___convocar_senado",
  resource == AgentCore::Gateway::"curia-gateway-placeholder"
);

