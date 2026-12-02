// SPDX-License-Identifier: Apache-2.0
// Regla 3 (Anti-blanqueo de permisos): si context.input incluye solicitadoPor distinto del agente,
// se evalúan los permisos reales del solicitante inyectados en context.input.permisosSolicitante por el interceptor.
// AgentCore valida cada regla contra el esquema generado desde el inputSchema de cada herramienta: la acción va
// acotada a las ocho herramientas (todas declaran los campos que inyecta el interceptor). Si se añade una herramienta,
// hay que añadirla aquí y en la 08.
forbid (
  principal is AgentCore::IamEntity,
  action in [
    AgentCore::Action::"CuriaLeerS3___leer_s3",
    AgentCore::Action::"CuriaProponerAccion___proponer_accion",
    AgentCore::Action::"CuriaConvocarSenado___convocar_senado",
    AgentCore::Action::"CuriaCitarCorpus___citar_corpus",
    AgentCore::Action::"CuriaElegirModelo___elegir_modelo",
    AgentCore::Action::"CuriaRedactarGuion___redactar_guion",
    AgentCore::Action::"CuriaProponerImagen___proponer_imagen",
    AgentCore::Action::"CuriaSubtitular___subtitular"
  ],
  resource == AgentCore::Gateway::"curia-gateway-placeholder"
)
when {
  context.input has solicitadoPor
}
unless {
  (context.input has agenteId && context.input.solicitadoPor == context.input.agenteId) ||
  (context.input has permisosSolicitante && context.input has herramienta && context.input.permisosSolicitante.contains(context.input.herramienta))
};
