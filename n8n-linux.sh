#!/usr/bin/env bash
# Installazione locale facoltativa di n8n per Ubuntu. Nessun servizio di sistema.
set -euo pipefail
umask 077

fail() { printf '%s\n' "$*" >&2; exit 1; }
usage() { fail "Uso: bash n8n-linux.sh install [--update] | start"; }

case "${1-}" in
  install) [[ $# == 1 || ( $# == 2 && $2 == --update ) ]] || usage ;;
  start) [[ $# == 1 ]] || usage ;;
  *) usage ;;
esac
(( EUID != 0 )) || fail "Esegui questo script con il tuo utente Ubuntu, senza sudo."
[[ ${HOME-} == /* && $HOME != / && -d $HOME && -O $HOME ]] || fail "Cartella personale non valida."
unset NODE_OPTIONS NODE_PATH
export PATH="$HOME/switcher-uculu/runtime/bin:$PATH"
node_bin=$(type -P node) || fail "Serve Node.js 24 LTS nel PATH."
[[ $node_bin == /* && $("$node_bin" --version) == v24.* ]] || fail "Serve Node.js 24.x nel PATH."
base="$HOME/.local/share/switcher-n8n"
app="$base/app"
data="$base/data"
cli="$app/node_modules/n8n/bin/n8n"
for dir in "$base" "$app" "$data"; do
  [[ ! -L $dir ]] || fail "La cartella di n8n non puo essere un collegamento simbolico."
  mkdir -p -- "$dir"
  [[ -O $dir ]] || fail "La cartella di n8n appartiene a un altro utente."
  chmod 700 -- "$dir"
done

# Mantiene il blocco durante l'installazione e finche il processo n8n resta attivo.
exec 9>"$base/.lock"
flock -n 9 || fail "n8n e gia attivo o in fase di installazione con questo utente."
if [[ $1 == install && -f $cli && ${2-} != --update ]]; then
  printf 'n8n e gia installato. Per avviarlo usa bash n8n-linux.sh start.\n'
  printf 'Per aggiornarlo, ferma n8n e fai un backup di %s/.n8n.\n' "$data"
  printf 'Poi esegui bash n8n-linux.sh install --update.\n'
  exit 0
fi
if [[ $1 == start && ! -f $cli ]]; then
  fail "Prima esegui bash n8n-linux.sh install."
fi

# Controlla le porte locali dell'editor e del broker. Non interrompe altri processi.
"$node_bin" - <<'NODE'
const net = require('node:net');
for (const port of [5678, 5679]) {
  const server = net.createServer();
  server.once('error', () => {
    console.error('Porta locale non disponibile', port, '- operazione interrotta.');
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => server.close());
}
NODE

# Non inoltrare le credenziali di Switcher ai pacchetti npm o ai workflow.
clean_env=(env -i "HOME=$HOME" "PATH=$PATH" "LANG=${LANG:-C.UTF-8}")
if [[ $1 == install ]]; then
  npm_bin=$(type -P npm) || fail "Serve npm nel PATH insieme a Node.js 24."
  [[ $npm_bin == /* ]] || fail "Usa un percorso assoluto per npm nel PATH."
  cd -- "$app"
  if [[ ! -f package.json ]]; then
    printf '%s\n' '{"name":"switcher-n8n","private":true}' >package.json
  fi
  printf 'Installazione di n8n nella cartella %s. Il download puo richiedere diversi minuti.\n' "$app"
  "${clean_env[@]}" "$npm_bin" install --global=false --prefix "$app" \
    --registry=https://registry.npmjs.org/ --save-exact --package-lock=true --no-fund --no-audit --loglevel=error n8n@2.50.9
  [[ -f $cli ]] || fail "Installazione incompleta. Controlla i messaggi di npm."
  "$node_bin" -e "console.log('Versione n8n installata', require('./node_modules/n8n/package.json').version)"
  printf 'Per avviare n8n usa bash n8n-linux.sh start.\n'
  exit 0
fi

# La cartella separata evita di caricare il file .env di Switcher.
cd -- "$data"
printf 'Attendi il messaggio di avvio e apri http://localhost:5678 in Chrome sulla VPS.\n'
printf 'Al primo accesso crea subito l’account proprietario. Per fermare n8n usa Ctrl+C.\n'
exec "${clean_env[@]}" \
  GENERIC_TIMEZONE=Europe/Rome TZ=Europe/Rome EXECUTIONS_DATA_PRUNE=true \
  EXECUTIONS_DATA_MAX_AGE=72 EXECUTIONS_DATA_PRUNE_MAX_COUNT=4500 \
  N8N_USER_FOLDER="$data" DB_TYPE=sqlite N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS=true \
  N8N_LISTEN_ADDRESS=127.0.0.1 N8N_PORT=5678 N8N_HOST=localhost N8N_PROTOCOL=http \
  N8N_EDITOR_BASE_URL=http://localhost:5678/ WEBHOOK_URL=http://localhost:5678/ \
  N8N_RUNNERS_BROKER_LISTEN_ADDRESS=127.0.0.1 N8N_RUNNERS_BROKER_PORT=5679 \
  N8N_RUNNERS_MODE=internal N8N_SECURE_COOKIE=true N8N_DIAGNOSTICS_ENABLED=false \
  N8N_BLOCK_ENV_ACCESS_IN_NODE=true N8N_BLOCK_FILE_ACCESS_TO_N8N_FILES=true \
  N8N_SSRF_PROTECTION_ENABLED=true N8N_SSRF_ALLOWED_IP_RANGES=127.0.0.1/32 \
  "$node_bin" "$cli" start
