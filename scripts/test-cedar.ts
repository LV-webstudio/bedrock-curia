// SPDX-License-Identifier: Apache-2.0
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cedar from '@cedar-policy/cedar-wasm/nodejs';
import { generateSchema } from '@cedar-policy/mcp-schema-generator-wasm';

interface CasoCedar {
  readonly id: string;
  readonly regla: string;
  readonly descripcion: string;
  readonly esperado: 'allow' | 'deny';
  readonly action: string;
  readonly context: cedar.Context;
}

function cargarPoliticas(): Record<string, string> {
  const dir = path.join(__dirname, '..', 'politicas-cedar');
  const archivos = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.cedar'))
    .sort();

  const politicas: Record<string, string> = {};
  for (const archivo of archivos) {
    politicas[archivo] = fs.readFileSync(path.join(dir, archivo), 'utf8');
  }
  return politicas;
}

/**
 * Esquema Cedar GENERADO como lo hace AgentCore: con el generador abierto (`cedar-policy-mcp-schema-generator`)
 * a partir del inputSchema de cada herramienta del Gateway sintetizado (cdk.out/CuriaPasarela.template.json).
 * El esquema escrito a mano (schema.cedarschema.json) no basta: el 25-11 validaba y AgentCore rechazó la regla 03
 * porque `context.input` solo tiene los campos que DECLARA cada herramienta.
 */
const STUB_AGENTCORE = `namespace AgentCore {
@mcp_principal
entity IamEntity;
@mcp_resource
entity Gateway;
action "call_tool" appliesTo { principal: [IamEntity], resource: [Gateway] };
}
`;

const CLAVES_JSON_SCHEMA = new Set(['Type', 'Description', 'Properties', 'Required', 'Items', 'Enum']);

function aJsonSchema(o: unknown): unknown {
  if (Array.isArray(o)) {
    return o.map(aJsonSchema);
  }
  if (o && typeof o === 'object') {
    return Object.fromEntries(
      Object.entries(o as Record<string, unknown>).map(([k, v]) => [
        CLAVES_JSON_SCHEMA.has(k) ? k[0].toLowerCase() + k.slice(1) : k,
        aJsonSchema(v),
      ]),
    );
  }
  return o;
}

function esquemaGenerado(): cedar.SchemaJson<string> {
  const plantilla = path.join(__dirname, '..', 'cdk.out', 'CuriaPasarela.template.json');
  if (!fs.existsSync(plantilla)) {
    console.error(`Falta ${plantilla}: ejecuta antes «npx cdk synth --quiet» (npm run test:cedar ya lo hace).`);
    process.exit(1);
  }
  const t = JSON.parse(fs.readFileSync(plantilla, 'utf8')) as {
    Resources: Record<string, { Type: string; Properties: Record<string, any> }>;
  };
  const herramientas: Array<{ name: string; description: string; inputSchema: unknown }> = [];
  for (const r of Object.values(t.Resources)) {
    if (r.Type !== 'AWS::BedrockAgentCore::GatewayTarget') {
      continue;
    }
    const nombreTarget = String(r.Properties.Name);
    if (!/^[A-Za-z0-9]+$/.test(nombreTarget)) {
      console.error(`Nombre de target «${nombreTarget}» con caracteres no alfanuméricos: el generador de AgentCore no lo admite.`);
      process.exit(1);
    }
    for (const h of r.Properties.TargetConfiguration.Mcp.Lambda.ToolSchema.InlinePayload) {
      const is = h.InputSchema ?? {};
      herramientas.push({
        name: `${nombreTarget}___${h.Name}`,
        description: h.Description ?? h.Name,
        inputSchema: aJsonSchema({ type: 'object', properties: is.Properties ?? {}, required: is.Required ?? [] }),
      });
    }
  }
  const r = JSON.parse(
    generateSchema(STUB_AGENTCORE, JSON.stringify(herramientas), JSON.stringify({ objectsAsRecords: true })),
  ) as { isOk: boolean; error?: string; schemaJson: string };
  if (!r.isOk) {
    console.error('El generador de esquemas MCP rechazó las herramientas:', r.error);
    process.exit(1);
  }
  return JSON.parse(r.schemaJson) as cedar.SchemaJson<string>;
}

function validarContraEsquemaGenerado(mapaPoliticas: Record<string, string>): void {
  const schema = esquemaGenerado();
  const acciones = Object.keys((schema as any).AgentCore.actions).filter((a) => a !== 'call_tool').sort();
  console.log(`Esquema generado desde cdk.out: ${acciones.length} herramientas (${acciones.join(', ')}).`);

  // La regla 08 (denegar lo no registrado) debe listar exactamente las herramientas del Gateway.
  const regla08 = Object.entries(mapaPoliticas).find(([f]) => f.startsWith('08-'))?.[1] ?? '';
  const enRegla08 = [...regla08.matchAll(/AgentCore::Action::"([^"]+)"/g)].map((m) => m[1]).sort();
  if (JSON.stringify(enRegla08) !== JSON.stringify(acciones)) {
    console.error('La regla 08 no coincide con las herramientas del Gateway:', { enRegla08, acciones });
    process.exit(1);
  }

  let errores = 0;
  for (const [nombre, texto] of Object.entries(mapaPoliticas)) {
    // Cada política se crea por separado en AgentCore: se valida una a una.
    const res = cedar.validate({
      validationSettings: { mode: 'strict' },
      schema,
      policies: { staticPolicies: texto },
    });
    const mensajes =
      res.type === 'failure'
        ? res.errors.map((e) => e.message)
        : res.validationErrors.map((e) => e.error.message);
    if (mensajes.length > 0) {
      errores += 1;
      console.error(`  ${nombre}: ${mensajes.join(' | ')}`);
    }
  }
  if (errores > 0) {
    console.error(`Validación contra el esquema GENERADO: ${errores} reglas con errores (AgentCore las rechazaría).`);
    process.exit(1);
  }
  console.log(`Validación estricta contra el esquema GENERADO (como AgentCore): OK (${Object.keys(mapaPoliticas).length} reglas).`);
}

function main(): void {
  const dirPoliticas = path.join(__dirname, '..', 'politicas-cedar');
  const schema = JSON.parse(
    fs.readFileSync(path.join(dirPoliticas, 'schema.cedarschema.json'), 'utf8'),
  ) as cedar.SchemaJson<string>;
  const mapaPoliticas = cargarPoliticas();

  // 1. Parseo sintáctico de cada política por separado y del conjunto completo
  const todasComoTexto = Object.values(mapaPoliticas).join('\n\n');
  const parseRes = cedar.checkParsePolicySet({ staticPolicies: todasComoTexto });
  if (parseRes.type === 'failure') {
    console.error('Error de sintaxis en politicas-cedar/*.cedar:', JSON.stringify(parseRes.errors, null, 2));
    process.exit(1);
  }
  console.log(`Sintaxis Cedar verificada (${Object.keys(mapaPoliticas).length} ficheros .cedar).`);

  // 2. Validación estricta contra el esquema AgentCore
  const staticPoliciesRecord: Record<string, string> = {};
  for (const [nombre, texto] of Object.entries(mapaPoliticas)) {
    staticPoliciesRecord[nombre] = texto;
  }

  const valRes = cedar.validate({
    validationSettings: { mode: 'strict' },
    schema,
    policies: { staticPolicies: staticPoliciesRecord },
  });

  if (valRes.type === 'failure') {
    console.error('Fallo al validar contra schema.cedarschema.json:', JSON.stringify(valRes.errors, null, 2));
    process.exit(1);
  }
  if (valRes.validationErrors.length > 0) {
    console.error('Errores de validación Cedar:', JSON.stringify(valRes.validationErrors, null, 2));
    process.exit(1);
  }
  console.log('Validación estricta contra schema.cedarschema.json: OK (0 errores).');

  // 2b. Validación contra el esquema que genera AgentCore desde las herramientas del Gateway
  validarContraEsquemaGenerado(mapaPoliticas);

  // 3. Ejecución de casos de prueba
  const casosPath = path.join(__dirname, '..', 'pruebas-cedar', 'casos.json');
  const casos = JSON.parse(fs.readFileSync(casosPath, 'utf8')) as CasoCedar[];

  const principal: cedar.EntityUid = { type: 'AgentCore::IamEntity', id: 'curia-run-agente' };
  const resource: cedar.EntityUid = { type: 'AgentCore::Gateway', id: 'curia-gateway-placeholder' };
  const entities: cedar.Entities = [
    { uid: principal, attrs: {}, parents: [] },
    { uid: resource, attrs: {}, parents: [] },
  ];

  let fallos = 0;
  console.log('\nResultados de pruebas Cedar (@cedar-policy/cedar-wasm):');
  console.log('ID | Regla | Esperado | Obtenido | Estado | Políticas determinantes');
  console.log('---|---|---|---|---|---');

  for (const caso of casos) {
    const res = cedar.isAuthorized({
      principal,
      action: { type: 'AgentCore::Action', id: caso.action },
      resource,
      context: caso.context,
      schema,
      validateRequest: true,
      policies: { staticPolicies: staticPoliciesRecord },
      entities,
    });

    if (res.type === 'failure') {
      fallos += 1;
      console.log(`${caso.id} | ${caso.regla} | ${caso.esperado} | ERROR | FAIL | ${JSON.stringify(res.errors)}`);
      continue;
    }

    const obtenido = res.response.decision;
    const ok = obtenido === caso.esperado;
    if (!ok) {
      fallos += 1;
    }
    const razones = res.response.diagnostics.reason.join(', ') || '(ninguna; denegación por defecto)';
    console.log(
      `${caso.id} | ${caso.regla} | ${caso.esperado} | ${obtenido} | ${ok ? 'PASS' : 'FAIL'} | ${razones}`,
    );
  }

  console.log(`\nTotal casos Cedar: ${casos.length}, fallidos: ${fallos}.`);
  if (fallos > 0) {
    process.exit(1);
  }
}

main();

