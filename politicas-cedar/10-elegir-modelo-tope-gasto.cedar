// SPDX-License-Identifier: Apache-2.0
// Regla 10 (Tribunus): Permitir `elegir_modelo` solo si el gasto estimado de sesión inyectado por el interceptor es < 50 céntimos (0,50 USD).
permit (
  principal is AgentCore::IamEntity,
  action == AgentCore::Action::"CuriaElegirModelo___elegir_modelo",
  resource == AgentCore::Gateway::"curia-gateway-placeholder"
)
when {
  context.input has gastoEstimadoSesionCentimos &&
  context.input.gastoEstimadoSesionCentimos < 50
};
