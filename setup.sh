#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"
(( EUID != 0 )) || { echo "Usa l'utente grafico, senza sudo."; exit 1; }
[[ $(uname -m) == x86_64 ]] || { echo "Richiesto Ubuntu x86_64."; exit 1; }
command -v google-chrome >/dev/null || { echo 'Serve Google Chrome.'; exit 1; }
if [[ ! -x runtime/bin/node ]]; then
  file=node-v24.24.0-linux-x64.tar.xz
  curl -fsSL --proto '=https' --proto-redir '=https' --max-time 180 "https://nodejs.org/dist/v24.24.0/$file" -o "$file"
  echo "e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17  $file" | sha256sum -c -
  mkdir -p runtime
  tar -xJf "$file" --no-same-owner -C runtime --strip-components=1
fi
export PATH="$PWD/runtime/bin:$PATH"
node --version
if [[ ! -f node_modules/playwright-core/package.json ]]; then
  npm ci --ignore-scripts --no-fund --registry=https://registry.npmjs.org/
fi
node --test ./*.test.mjs
node app.mjs check
node app.mjs once
if [[ -n "${XDG_RUNTIME_DIR:-}" && -S "$XDG_RUNTIME_DIR/bus" ]]; then
  bash servizi.sh
else
  echo "Dal Terminale del desktop esegui bash servizi.sh per attivare il pannello."
fi
echo 'Test completati. Nessun accesso automatico agli account esistenti.'
