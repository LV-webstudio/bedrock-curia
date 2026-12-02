// SPDX-License-Identifier: Apache-2.0
// Regla 4: Tope de llamadas por sesión (máximo 40 llamadas: índices 0..39 permitidos; >= 40 prohibido).
// El valor de context.input.llamadasSesion lo calcula e inyecta el interceptor desde curia-sesiones.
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
unless {
  context.input has llamadasSesion &&
  context.input.llamadasSesion >= 0 &&
  context.input.llamadasSesion < 40
};
