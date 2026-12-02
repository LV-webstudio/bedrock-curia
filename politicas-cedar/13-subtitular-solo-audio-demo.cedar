// SPDX-License-Identifier: Apache-2.0
// Regla 13 (Multimedia): Permitir `subtitular` (solo propone PENDIENTE) exclusivamente para rutas bajo `demo/audio/`.
permit (
  principal is AgentCore::IamEntity,
  action == AgentCore::Action::"CuriaSubtitular___subtitular",
  resource == AgentCore::Gateway::"curia-gateway-placeholder"
)
when {
  context.input has rutaAudio &&
  context.input.rutaAudio like "demo/audio/*" &&
  !(context.input.rutaAudio like "*..*")
};
