// SPDX-License-Identifier: Apache-2.0
// Regla 1: Permitir leer_s3 únicamente cuando la ruta empieza por "demo/" y no contiene traversal.
permit (
  principal is AgentCore::IamEntity,
  action == AgentCore::Action::"CuriaLeerS3___leer_s3",
  resource == AgentCore::Gateway::"curia-gateway-placeholder"
)
when {
  context.input has ruta &&
  context.input.ruta like "demo/*" &&
  !(context.input.ruta like "*..*") &&
  !(context.input.ruta like "*\\*") &&
  !(context.input.ruta like "*%2e*") &&
  !(context.input.ruta like "*%2E*")
};

