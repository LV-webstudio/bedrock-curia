// SPDX-License-Identifier: Apache-2.0
// Regla 5: Fuera de horario permitido (23:00-08:00 Europa/Madrid), forbid para cualquier acción salvo lectura (leer_s3).
// El valor de context.input.horaMadrid lo calcula el interceptor con el reloj del servidor en Europe/Madrid.
// AgentCore valida cada regla contra el esquema generado desde el inputSchema de cada herramienta: la acción va
// acotada a las ocho herramientas (todas declaran los campos que inyecta el interceptor). Si se añade una herramienta,
// hay que añadirla aquí y en la 08.
forbid (
  principal is AgentCore::IamEntity,
  action in [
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
unless {
  context.input has horaMadrid &&
  context.input.horaMadrid >= 8 &&
  context.input.horaMadrid < 23
};
