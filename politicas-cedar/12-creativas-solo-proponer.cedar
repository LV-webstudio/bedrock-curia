// SPDX-License-Identifier: Apache-2.0
// Regla 12 (Herramientas creativas): Permitir `redactar_guion` y `proponer_imagen` (solo dejan borradores PENDIENTE en curia-propuestas).
permit (
  principal is AgentCore::IamEntity,
  action in [
    AgentCore::Action::"CuriaRedactarGuion___redactar_guion",
    AgentCore::Action::"CuriaProponerImagen___proponer_imagen"
  ],
  resource == AgentCore::Gateway::"curia-gateway-placeholder"
);
