# Contributing

Thanks for your interest. This is a hackathon demo, so the bar is: small, tested, and **no real data, keys or account IDs**.

## Before you open a pull request
```bash
npm ci
npx tsc --noEmit
npx jest
npm run test:cedar
bash scripts/pruebas-guiones.sh
```
All must pass. A new Cedar rule needs at least one `allow` and one `deny` case in `pruebas-cedar/casos.json`, and every case must carry **only** `context.input` (that is all the Gateway sends).

## Rules of the house
- No irreversible tool. The strongest thing the agent can do is *propose*.
- No AWS account ID (use `<ACCOUNT>`), no keys, no e-mail addresses, no customer or personal data. Synthetic data only.
- Roles are created by a person and imported; the CDK never creates `curia-run-*` roles.
- Never run `scripts/desplegar.sh` or `scripts/borrar-todo.sh` from automation or as the account root.
- Keep commit authorship as yourself; do not add secrets to history (we do not rewrite history to hide a leak: report it, see SECURITY.md).

## Style
TypeScript strict, short comments that say *why*, SPDX header (`Apache-2.0`) on new files.

By contributing you agree your work is licensed under Apache-2.0.
