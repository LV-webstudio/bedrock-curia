#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Prueba en seco de desplegar.sh y borrar-todo.sh con un `aws` y un `cdk` FALSOS en el PATH:
# no se contacta con AWS. Comprueba: parada con la cuenta raíz, región, roles que faltan,
# confirmación antes de cada cambio, diff antes de cada deploy, el orden de las pilas y la doble confirmación.
set -uo pipefail

AQUI="$(cd "$(dirname "$0")" && pwd)"
# Identificador de cuenta FALSO, construido para que no aparezca literal en el repo
CUENTA_FALSA="$(printf '%s%s%s' 0000 0000 0000)"
export CUENTA_FALSA
TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT
mkdir -p "${TMP}/bin"
LOG="${TMP}/cdk.log"

cat > "${TMP}/bin/aws" <<'FAKE'
#!/usr/bin/env bash
args="$*"
case "${args}" in
  *"sts get-caller-identity"*"--query Arn"*) echo "${FAKE_ARN:-arn:aws:sts::${CUENTA_FALSA}:assumed-role/curia-deploy/prueba}" ;;
  *"sts get-caller-identity"*"--query Account"*) echo "${CUENTA_FALSA}" ;;
  *"configure get region"*) echo "${FAKE_REGION:-eu-central-1}" ;;
  *"iam get-role"*"${FAKE_ROL_FALTA:-__ninguno__}"*) exit 255 ;;
  *"iam get-role"*|*"iam get-policy"*) echo "{}" ;;
  *"bedrock list-foundation-models"*) echo "amazon.nova-lite-v1:0" ;;
  *"cloudformation describe-stacks"*) [[ "${FAKE_SIN_BOOTSTRAP:-0}" == "1" ]] && exit 255 || echo "{}" ;;
  *) echo "aws FALSO: orden no prevista: ${args}" >&2; exit 99 ;;
esac
FAKE
cat > "${TMP}/bin/cdk" <<'FAKE'
#!/usr/bin/env bash
echo "$*" >> "${CDK_LOG}"
[[ "$1" == "list" ]] && printf 'CuriaDatos\nCuriaHerramientas\n'
exit 0
FAKE
chmod +x "${TMP}/bin/aws" "${TMP}/bin/cdk"
export PATH="${TMP}/bin:${PATH}" CDK_BIN="cdk" CDK_LOG="${LOG}"
unset AWS_REGION AWS_DEFAULT_REGION

fallos=0
ok()  { echo "  OK   $1"; }
mal() { echo "  MAL  $1"; fallos=$((fallos + 1)); }
limpiar() { : > "${LOG}"; unset FAKE_ARN FAKE_REGION FAKE_ROL_FALTA FAKE_SIN_BOOTSTRAP; }

echo "desplegar.sh"
limpiar; export FAKE_ARN="arn:aws:iam::${CUENTA_FALSA}:root"
"${AQUI}/desplegar.sh" </dev/null >/dev/null 2>&1; rc=$?
[[ ${rc} -ne 0 && ! -s "${LOG}" ]] && ok "se para con la cuenta raíz y no llama a cdk" || mal "la raíz no se frena"

limpiar; export FAKE_REGION="us-east-1"
"${AQUI}/desplegar.sh" </dev/null >/dev/null 2>&1; rc=$?
[[ ${rc} -ne 0 && ! -s "${LOG}" ]] && ok "se para si la región no es eu-central-1" || mal "la región no se comprueba"

limpiar; export FAKE_ROL_FALTA="curia-run-freno"
"${AQUI}/desplegar.sh" </dev/null >/dev/null 2>&1; rc=$?
[[ ${rc} -ne 0 && ! -s "${LOG}" ]] && ok "se para si falta un rol curia-run-*" || mal "no detecta el rol que falta"

limpiar
printf 'no\n' | "${AQUI}/desplegar.sh" >/dev/null 2>&1; rc=$?
if [[ ${rc} -ne 0 ]] && ! grep -q '^deploy' "${LOG}" && grep -q '^diff CuriaDatos' "${LOG}"; then ok "muestra el diff y NO despliega sin confirmación"; else mal "despliega sin confirmar o sin diff"; fi

limpiar
printf 'SI\nSI\nSI\nSI\nSI\nSI\n' | "${AQUI}/desplegar.sh" >/dev/null 2>&1; rc=$?
orden="$(grep '^deploy' "${LOG}" | awk '{print $2}' | tr '\n' ' ')"
[[ ${rc} -eq 0 && "${orden}" == "CuriaDatos CuriaHerramientas CuriaGasto CuriaPasarela CuriaAgente CuriaEvaluacion " ]] \
  && ok "despliega en el orden Datos, Herramientas, Gasto, Pasarela, Agente, Evaluación" || mal "orden incorrecto: ${orden}"
awk '/^diff/{d=$2} /^deploy/{ if (d!=$2) bad=1 } END{exit bad}' "${LOG}" && ok "cada deploy va precedido de su diff" || mal "hay un deploy sin su diff"
! grep -q '^bootstrap' "${LOG}" && ok "no repite el bootstrap si CDKToolkit existe" || mal "repite el bootstrap"

limpiar; export FAKE_SIN_BOOTSTRAP=1
printf 'SI\nSI\nSI\nSI\nSI\nSI\nSI\n' | "${AQUI}/desplegar.sh" >/dev/null 2>&1
grep -q "^bootstrap --cloudformation-execution-policies arn:aws:iam::${CUENTA_FALSA}:policy/curia-cfn-exec aws://${CUENTA_FALSA}/eu-central-1" "${LOG}" \
  && ok "el bootstrap lleva la política curia-cfn-exec" || mal "bootstrap sin curia-cfn-exec"
[[ "$(grep -n '^bootstrap' "${LOG}" | cut -d: -f1)" -lt "$(grep -n '^deploy CuriaDatos' "${LOG}" | cut -d: -f1)" ]] && ok "el bootstrap va antes del primer deploy" || mal "bootstrap fuera de orden"

echo "borrar-todo.sh"
limpiar
printf 'borrar\n' | "${AQUI}/borrar-todo.sh" >/dev/null 2>&1; rc=$?
[[ ${rc} -ne 0 ]] && ! grep -q '^destroy' "${LOG}" && ok "no borra con la primera confirmación mala" || mal "borra sin confirmar"
limpiar
printf 'BORRAR TODO\nus-east-1\n' | "${AQUI}/borrar-todo.sh" >/dev/null 2>&1; rc=$?
[[ ${rc} -ne 0 ]] && ! grep -q '^destroy' "${LOG}" && ok "no borra con la segunda confirmación mala" || mal "borra con la 2.ª confirmación mala"
limpiar
printf 'BORRAR TODO\neu-central-1\n' | "${AQUI}/borrar-todo.sh" >/dev/null 2>&1; rc=$?
[[ ${rc} -eq 0 ]] && grep -q '^destroy --all' "${LOG}" && ok "borra con la doble confirmación correcta" || mal "no borra con las dos confirmaciones"
limpiar; export FAKE_ARN="arn:aws:iam::${CUENTA_FALSA}:root"
printf 'BORRAR TODO\neu-central-1\n' | "${AQUI}/borrar-todo.sh" >/dev/null 2>&1; rc=$?
[[ ${rc} -ne 0 && ! -s "${LOG}" ]] && ok "tampoco borra con la cuenta raíz" || mal "borra con la raíz"

echo
[[ ${fallos} -eq 0 ]] && echo "TODO BIEN" || { echo "FALLOS: ${fallos}"; exit 1; }
