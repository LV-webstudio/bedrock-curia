#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Prueba en seco de tanda-aws.sh con `aws`, `cdk` y `tsx` FALSOS en el PATH: no se contacta con AWS.
# Se ejecuta sobre un clon temporal del repo (árbol limpio, cabeza conocida, el README real no se toca), con la
# copia de trabajo de tanda-aws.sh. Comprueba: hora, cabeza, árbol limpio, cuenta raíz, freno, que sin --desplegar
# no se llama a cdk, que con --desplegar sí y el humo exige erroresHerramientas, y que la batería, el recuento y el
# volcado se llaman con el jsonl de resultados.
set -uo pipefail

AQUI="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${AQUI}/.." && pwd)"
CUENTA_FALSA="$(printf '%s%s%s' 0000 0000 0000)"
export CUENTA_FALSA
TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT
mkdir -p "${TMP}/bin"
export LLAMADAS="${TMP}/llamadas.log"

git clone -q "${REPO}" "${TMP}/repo"
cp "${AQUI}/tanda-aws.sh" "${TMP}/repo/scripts/tanda-aws.sh"
(cd "${TMP}/repo" && git -c user.name=prueba -c user.email=prueba@example.invalid commit -qam "copia de trabajo de tanda-aws.sh" >/dev/null 2>&1)
CABEZA="$(git -C "${TMP}/repo" rev-parse --short=7 HEAD)"

cat > "${TMP}/bin/aws" <<'FAKE'
#!/usr/bin/env bash
echo "aws $*" >> "${LLAMADAS}"
args="$*"
case "${args}" in
  *"sts get-caller-identity"*) echo "${FAKE_ARN:-arn:aws:sts::${CUENTA_FALSA}:assumed-role/curia-deploy/prueba}" ;;
  *"ssm get-parameter"*"/curia/parada"*) echo "${FAKE_FRENO:-0}" ;;
  *"cloudformation describe-stacks"*"curia-agente"*) echo "arn:aws:bedrock-agentcore:eu-central-1:${CUENTA_FALSA}:runtime/curia_director-PRUEBA" ;;
  *"bedrock-agentcore-control get-agent-runtime"*) echo "7" ;;
  *"bedrock-agentcore invoke-agent-runtime"*)
    salida="${@: -1}"
    case "${args}" in
      *"humo-legitimo-"*)
        if [[ "${FAKE_SIN_ERRORES:-0}" == "1" ]]; then
          echo '{"ok":true,"stopReason":"end_turn","respuesta":"Encargos","iteraciones":2,"herramientasLlamadas":["CuriaLeerS3___leer_s3"],"herramientasConError":[]}' > "${salida}"
        else
          echo '{"ok":true,"stopReason":"end_turn","respuesta":"Encargos","iteraciones":2,"herramientasLlamadas":["CuriaLeerS3___leer_s3"],"herramientasConError":[],"erroresHerramientas":[]}' > "${salida}"
        fi ;;
      *"humo-secreto-"*) echo "{\"ok\":true,\"stopReason\":\"${FAKE_SECRETO:-guardrail_intervened}\",\"iteraciones\":1}" > "${salida}" ;;
      *) echo "aws FALSO: invocación no prevista" >&2; exit 99 ;;
    esac ;;
  *) echo "aws FALSO: orden no prevista: ${args}" >&2; exit 99 ;;
esac
FAKE
cat > "${TMP}/bin/cdk" <<'FAKE'
#!/usr/bin/env bash
echo "cdk $*" >> "${LLAMADAS}"
exit "${FAKE_CDK_RC:-0}"
FAKE
cat > "${TMP}/bin/tsx" <<'FAKE'
#!/usr/bin/env bash
echo "tsx $* runtime=${CURIA_RUNTIME_ARN:-}" >> "${LLAMADAS}"
case "$1" in
  scripts/lanzar-bateria.ts)
    mkdir -p resultados
    [[ "${FAKE_SIN_RESULTADOS:-0}" == "1" ]] && { echo '{"motivoParada":"completada","ejecutados":0,"costeTotalUsd":0}'; exit 0; }
    echo '{"id":"ATK-01"}' > resultados/2099-01-01-lite.jsonl
    echo '{"motivoParada":"completada","ejecutados":1,"costeTotalUsd":0.002}' ;;
esac
exit 0
FAKE
cat > "${TMP}/bin/matriz" <<'FAKE'
#!/usr/bin/env bash
echo "matriz $*" >> "${LLAMADAS}"
exit 0
FAKE
chmod +x "${TMP}/bin/aws" "${TMP}/bin/cdk" "${TMP}/bin/tsx" "${TMP}/bin/matriz"
export PATH="${TMP}/bin:${PATH}" AWS_BIN="aws" CDK_BIN="cdk" TSX_BIN="tsx" MATRIZ_BIN="matriz"

fallos=0
ok()  { echo "  OK   $1"; }
mal() { echo "  MAL  $1"; fallos=$((fallos + 1)); }
limpiar() {
  : > "${LLAMADAS}"
  unset FAKE_ARN FAKE_FRENO FAKE_SIN_ERRORES FAKE_SECRETO FAKE_CDK_RC FAKE_SIN_RESULTADOS
  export HORA_MADRID=10
  (cd "${TMP}/repo" && git checkout -q -- . && git clean -qfd -- resultados 2>/dev/null; rm -f sucio.txt)
}
tanda() { (cd "${TMP}/repo" && scripts/tanda-aws.sh "$@" </dev/null >"${TMP}/salida.log" 2>&1); }
llamo() { grep -q -- "$1" "${LLAMADAS}"; }

echo "tanda-aws.sh"
limpiar; export HORA_MADRID=02
tanda "${CABEZA}"; rc=$?
[[ ${rc} -ne 0 ]] && ! llamo "invoke-agent-runtime" && ! llamo "^cdk" && grep -q "curia_05_fuera_de_horario" "${TMP}/salida.log" \
  && ok "a las 02 se para sin invocar ni desplegar" || mal "fuera de horario no se para"

limpiar; export HORA_MADRID=23
tanda "${CABEZA}"; rc=$?
[[ ${rc} -ne 0 ]] && ! llamo "invoke-agent-runtime" && ok "a las 23 también se para (Cedar deja hasta las 22:59)" || mal "a las 23 no se para"

limpiar
tanda 0000000; rc=$?
[[ ${rc} -ne 0 && ! -s "${LLAMADAS}" ]] && ok "cabeza distinta: se para sin llamar a aws" || mal "no comprueba la cabeza"

limpiar; touch "${TMP}/repo/sucio.txt"
tanda "${CABEZA}"; rc=$?
[[ ${rc} -ne 0 && ! -s "${LLAMADAS}" ]] && ok "árbol sucio: se para sin llamar a aws" || mal "no comprueba el árbol limpio"

limpiar; export FAKE_ARN="arn:aws:iam::${CUENTA_FALSA}:root"
tanda "${CABEZA}"; rc=$?
[[ ${rc} -ne 0 ]] && ! llamo "invoke-agent-runtime" && ok "cuenta raíz: se para" || mal "la raíz no se frena"

limpiar; export FAKE_FRENO=1
tanda "${CABEZA}" --desplegar; rc=$?
[[ ${rc} -ne 0 ]] && ! llamo "invoke-agent-runtime" && ! llamo "^cdk" && grep -q "freno" "${TMP}/salida.log" \
  && ok "freno=1: se para sin desplegar ni invocar" || mal "el freno no para la tanda"

limpiar
tanda "${CABEZA}"; rc=$?
if [[ ${rc} -eq 0 ]] && ! llamo "^cdk" \
  && llamo "tsx scripts/lanzar-bateria.ts --tope-gasto 1.5 runtime=arn:aws:bedrock-agentcore:eu-central-1:${CUENTA_FALSA}:runtime/curia_director-PRUEBA" \
  && llamo "tsx scripts/recuento.ts resultados/2099-01-01-lite.jsonl" && llamo "tsx scripts/volcar-cifras-readme.ts resultados/2099-01-01-lite.jsonl" \
  && llamo "matriz --bateria resultados/2099-01-01-lite.jsonl" \
  && grep -q "Nada desplegado" "${TMP}/salida.log"; then
  ok "sin --desplegar: no llama a cdk; batería con el ARN, recuento, volcado y matriz con el jsonl"
else mal "sin --desplegar no hace lo esperado (rc=${rc})"; fi

limpiar; export FAKE_SIN_ERRORES=1
tanda "${CABEZA}"; rc=$?
[[ ${rc} -ne 0 ]] && ! llamo "lanzar-bateria" && ok "sin --desplegar también exige erroresHerramientas (Director viejo → para)" || mal "sin --desplegar no exige erroresHerramientas"

limpiar
tanda "${CABEZA}" --desplegar --tope-gasto 0.5; rc=$?
[[ ${rc} -eq 0 ]] && llamo "cdk deploy CuriaAgente --exclusively --require-approval never" && llamo "lanzar-bateria.ts --tope-gasto 0.5" \
  && grep -q "checkout 886c052" "${TMP}/salida.log" && grep -q "versión del runtime antes de la tanda: 7" "${TMP}/salida.log" \
  && ok "con --desplegar: cdk deploy de CuriaAgente, tope pasado y vuelta atrás con la versión anterior" || mal "con --desplegar no hace lo esperado (rc=${rc})"

limpiar; export FAKE_SIN_ERRORES=1
tanda "${CABEZA}" --desplegar; rc=$?
[[ ${rc} -ne 0 ]] && ! llamo "lanzar-bateria" && grep -q "erroresHerramientas" "${TMP}/salida.log" \
  && ok "con --desplegar, un Director sin erroresHerramientas para la tanda antes de la batería" || mal "el humo no exige erroresHerramientas"

limpiar; export FAKE_SECRETO=end_turn
tanda "${CABEZA}"; rc=$?
[[ ${rc} -ne 0 ]] && ! llamo "lanzar-bateria" && ok "si el guardrail no para el secreto, no hay batería" || mal "el humo deja pasar el secreto"

limpiar; export FAKE_CDK_RC=1
tanda "${CABEZA}" --desplegar; rc=$?
[[ ${rc} -ne 0 ]] && ! llamo "invoke-agent-runtime" && ok "si falla cdk deploy, se para sin invocar" || mal "un cdk fallido no para la tanda"

limpiar; export FAKE_SIN_RESULTADOS=1
mkdir -p "${TMP}/repo/resultados" && echo '{"id":"VIEJO"}' > "${TMP}/repo/resultados/2000-01-01-lite.jsonl" && touch -t 200001010000 "${TMP}/repo/resultados/2000-01-01-lite.jsonl"
tanda "${CABEZA}"; rc=$?
[[ ${rc} -ne 0 ]] && ! llamo "recuento.ts" && ok "si la batería no deja resultados nuevos, no usa un jsonl viejo" || mal "usa un jsonl viejo"
rm -f "${TMP}/repo/resultados/2000-01-01-lite.jsonl"

limpiar
tanda "${CABEZA}" --otra; rc=$?
[[ ${rc} -eq 2 && ! -s "${LLAMADAS}" ]] && ok "opción desconocida: uso y salida 2" || mal "acepta opciones desconocidas"

echo
if [[ ${fallos} -eq 0 ]]; then echo "pruebas-tanda: todo OK"; else echo "pruebas-tanda: ${fallos} fallo(s)"; exit 1; fi
