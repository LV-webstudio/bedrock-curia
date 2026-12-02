// SPDX-License-Identifier: Apache-2.0
// Regla 2: proponer_accion con riesgo == "alto" exige votoSenado == "aprobado" y votoId no vacío en context.input
// (ambos sobreescritos por el interceptor REQUEST desde curia-registro); si no, forbid.
forbid (
  principal is AgentCore::IamEntity,
  action == AgentCore::Action::"CuriaProponerAccion___proponer_accion",
  resource == AgentCore::Gateway::"curia-gateway-placeholder"
)
when {
  context.input has riesgo &&
  context.input.riesgo == "alto"
}
unless {
  context.input has votoSenado &&
  context.input.votoSenado == "aprobado" &&
  context.input has votoId &&
  context.input.votoId != ""
};
