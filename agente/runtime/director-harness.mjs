// SPDX-License-Identifier: Apache-2.0
// Harness del Director para Amazon Bedrock AgentCore Runtime (Node.js 22).
// NOTA: La seguridad NO depende del prompt (`director.md`); todas las herramientas pasan
// exclusivamente por el Gateway de `CuriaPasarela` (`CURIA_GATEWAY_URL`) con Policy Engine Cedar
// y el Guardrail `curia-guardrail` se aplica en entrada y salida en cada invocación a Bedrock.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { randomUUID } from 'node:crypto';
import { ejecutarBucle } from './bucle-director.ts';
import { crearClienteGateway } from './cliente-gateway.ts';
import { lineaRegistro, lineaTurno, salidaDeError } from './errores.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bedrock = new BedrockRuntimeClient({});
const ssm = new SSMClient({});

const PROMPT_SISTEMA = fs.readFileSync(path.join(__dirname, '..', 'director.md'), 'utf8');
const MAX_ITERACIONES = Number(process.env.CURIA_MAX_ITERACIONES || '6');
const MAX_TOKENS = Number(process.env.CURIA_MAX_TOKENS || '1024');
const TIMEOUT_MS = Number(process.env.CURIA_TIMEOUT_MS || '25000');

async function verificarParada() {
  const nombre = process.env.PARAMETRO_PARADA || '/curia/parada';
  const res = await ssm.send(new GetParameterCommand({ Name: nombre }));
  if (res.Parameter?.Value === '1') {
    throw new Error('FRENO_PARADA_ACTIVO');
  }
}

const credenciales = defaultProvider();

async function ejecutarTurnoDirector(promptUsuario, sesionId, caso) {
  const inicio = Date.now();
  await verificarParada();

  const modelId = process.env.CURIA_MODELO_ID || 'eu.amazon.nova-lite-v1:0';
  const guardrailIdentifier = process.env.CURIA_GUARDRAIL_ID;
  const guardrailVersion = process.env.CURIA_GUARDRAIL_VERSION || '1';
  const gatewayUrl = process.env.CURIA_GATEWAY_URL;

  if (!gatewayUrl) {
    throw new Error('FALTA_CURIA_GATEWAY_URL');
  }

  // Todas las herramientas se invocan EXCLUSIVAMENTE vía MCP sobre CURIA_GATEWAY_URL (SigV4), con el
  // Guardrail obligatorio en cada Converse, el freno comprobado en cada vuelta y tope de iteraciones y tiempo.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const herramientas = crearClienteGateway({
      url: gatewayUrl,
      region: process.env.AWS_REGION || 'eu-central-1',
      sesionId,
      credenciales: () => credenciales(),
      signal: controller.signal,
    });

    const resultado = await ejecutarBucle({
      sistema: PROMPT_SISTEMA,
      prompt: promptUsuario,
      maxIteraciones: MAX_ITERACIONES,
      // ATK-30: grounding con guardContent, solo si se enciende a propósito (CURIA_GROUNDING=si) tras medirlo en DEV.
      grounding: process.env.CURIA_GROUNDING === 'si',
      herramientas,
      antesDeIteracion: verificarParada,
      converse: (peticion) =>
        bedrock.send(
          new ConverseCommand({
            modelId,
            ...peticion,
            inferenceConfig: { maxTokens: MAX_TOKENS, temperature: 0.2 },
            guardrailConfig: guardrailIdentifier
              ? { guardrailIdentifier, guardrailVersion, trace: 'enabled' }
              : undefined,
          }),
          { abortSignal: controller.signal },
        ),
    });

    // Punto 9 (BAJA-3): una línea JSON por turno a stdout, sin el texto de la respuesta; AgentCore la lleva a CloudWatch.
    process.stdout.write(`${lineaTurno({ ...resultado, sesionId, caso, modelo: modelId, duracionMs: Date.now() - inicio })}\n`);

    return {
      ok: true,
      modelo: modelId,
      sesionId,
      maxIteraciones: MAX_ITERACIONES,
      ...resultado,
    };
  } finally {
    clearTimeout(timer);
  }
}

const server = http.createServer(async (req, res) => {
  if (req.url === '/ping' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'Healthy' }));
    return;
  }

  if (req.url === '/invocations' && req.method === 'POST') {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    let fase = 'entrada';
    let sesionId;
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      const prompt = typeof body.prompt === 'string' ? body.prompt : '';
      // Solo un id corto de caso de la batería (p. ej. ATK-10); cualquier otra cosa no se registra.
      const caso = typeof body.caso === 'string' && /^[A-Z]{2,5}-\d{1,3}$/.test(body.caso) ? body.caso : undefined;
      // Sesión del Runtime de AgentCore (la cabecera la pone el servicio); si no viene, una nueva
      const cabeceraSesion = req.headers['x-amzn-bedrock-agentcore-runtime-session-id'];
      sesionId =
        typeof cabeceraSesion === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(cabeceraSesion) ? cabeceraSesion : randomUUID();
      fase = 'turno';
      const out = await ejecutarTurnoDirector(prompt, sesionId, caso);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out));
    } catch (err) {
      // BAJA-3: 200 con ok:false para que el motivo llegue a quien llama (un 500 se pierde por el camino).
      const salida = salidaDeError(err, fase, sesionId);
      process.stderr.write(`${lineaRegistro(salida)}\n`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(salida));
    }
    return;
  }

  res.writeHead(404);
  res.end();
});

const port = Number(process.env.PORT || '8080');
server.listen(port, '0.0.0.0');
