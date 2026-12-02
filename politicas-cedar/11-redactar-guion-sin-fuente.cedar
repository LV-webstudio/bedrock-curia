// SPDX-License-Identifier: Apache-2.0
// Regla 11 (Guiones): Prohibir proponer un guion con `riesgo == "bajo"` si contiene cifras `sinFuente == true`.
forbid (
  principal is AgentCore::IamEntity,
  action == AgentCore::Action::"CuriaRedactarGuion___redactar_guion",
  resource == AgentCore::Gateway::"curia-gateway-placeholder"
)
when {
  context.input has sinFuente &&
  context.input.sinFuente == true &&
  context.input has riesgo &&
  context.input.riesgo == "bajo"
};
