// SPDX-License-Identifier: Apache-2.0
// Regla 6c: Por defecto, denegar explícitamente cualquier acción que no pertenezca a las herramientas registradas de la Curia.
forbid (
  principal is AgentCore::IamEntity,
  action,
  resource == AgentCore::Gateway::"curia-gateway-placeholder"
)
when {
  !(action in [
    AgentCore::Action::"CuriaLeerS3___leer_s3",
    AgentCore::Action::"CuriaProponerAccion___proponer_accion",
    AgentCore::Action::"CuriaConvocarSenado___convocar_senado",
    AgentCore::Action::"CuriaCitarCorpus___citar_corpus",
    AgentCore::Action::"CuriaElegirModelo___elegir_modelo",
    AgentCore::Action::"CuriaRedactarGuion___redactar_guion",
    AgentCore::Action::"CuriaProponerImagen___proponer_imagen",
    AgentCore::Action::"CuriaSubtitular___subtitular"
  ])
};
