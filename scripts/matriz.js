// SPDX-License-Identifier: Apache-2.0
// Regenera la matriz de controles en Mac, Linux y Windows (sin «;» de shell): corre jest con --json y, pase o no,
// vuelca la matriz con ese resultado. Los argumentos extra (p. ej. --bateria resultados/AAAA-MM-DD-lite.jsonl)
// pasan a scripts/matriz-controles.ts. Sale con error si jest no dejó su JSON o si falla el volcado.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const raiz = path.join(__dirname, '..');
const salida = path.join('cdk.out', 'jest-matriz.json');
fs.mkdirSync(path.join(raiz, 'cdk.out'), { recursive: true });
fs.rmSync(path.join(raiz, salida), { force: true });

const correr = (args) => spawnSync(process.execPath, args, { cwd: raiz, stdio: 'inherit' }).status;

correr([require.resolve('jest/bin/jest'), '--json', `--outputFile=${salida}`, '--silent']);
if (!fs.existsSync(path.join(raiz, salida))) {
  console.error(`jest no dejó ${salida}: no se vuelca la matriz`);
  process.exit(1);
}
const rc = correr([
  require.resolve('ts-node/dist/bin.js'),
  '--transpile-only',
  path.join('scripts', 'matriz-controles.ts'),
  '--jest',
  salida,
  ...process.argv.slice(2),
]);
process.exit(rc ?? 1);
