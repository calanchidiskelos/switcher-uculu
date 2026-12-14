#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"
export PATH="$PWD/runtime/bin:$PATH"
[[ -x runtime/bin/node ]] || { echo "Prima esegui bash setup.sh"; exit 1; }

launcher_error() {
  printf '%s\n' "$1" >&2
  if [[ ! -t 2 ]] && command -v notify-send >/dev/null; then
    notify-send 'Switcher Uculu' "$1" || true
  fi
  exit 1
}

open_ivan() {
  # Il controllo e Chrome devono usare la stessa cartella anche su GNOME.
  unset CHROME_CONFIG_HOME CHROME_USER_DATA_DIR
  export XDG_CONFIG_HOME="$HOME/.config"
  command -v google-chrome >/dev/null || launcher_error 'Google Chrome non disponibile.'
  if ! node --input-type=module - "$HOME/.config/google-chrome" <<'JS'
import {readFileSync, lstatSync} from 'node:fs';
import {join} from 'node:path';
try {
  const base = process.argv[2];
  const state = JSON.parse(readFileSync(join(base, 'Local State'), 'utf8'));
  const profile = lstatSync(join(base, 'Default'));
  if (!(state?.profile?.info_cache?.Default?.name === 'Ivan' &&
        profile.isDirectory() && profile.uid === process.getuid())) process.exitCode = 1;
} catch { process.exitCode = 1; }
JS
  then
    launcher_error 'Il profilo Chrome Default non corrisponde a Ivan o non è disponibile. Nessun profilo aperto.'
  fi
  exec google-chrome --profile-directory=Default "$1"
}

case "${1-menu}" in
  dashboard) open_ivan 'http://127.0.0.1:17841/' ;;
  editor)
    for file in "$HOME/.config/systemd/user/uculu-n8n.service" "$HOME/.local/share/switcher-n8n/app/node_modules/n8n/bin/n8n"; do
      [[ -f "$file" && -O "$file" && ! -L "$file" ]] || launcher_error 'n8n Uculu non disponibile per questo utente.'
    done
    open_ivan 'http://localhost:5678/' ;;
  service) exec node app.mjs ivan ;;
  connect)
    node device.mjs LOGIN
    read -rp "Client ID app Kick: " kid
    read -rsp "Client Secret app Kick (invisibile): " secret
    echo
    [[ "$kid" =~ ^[a-zA-Z0-9._-]{8,180}$ && "$secret" =~ ^[a-zA-Z0-9._-]{8,250}$ ]] || { echo "Dati Kick non validi."; exit 1; }
    printf 'KICK_CLIENT_ID=%s\nKICK_CLIENT_SECRET=%s\n' "$kid" "$secret" > .env.new
    unset kid secret
    node --input-type=module <<'JS'
import {parseEnv} from 'node:util';
import {readFileSync,renameSync,unlinkSync} from 'node:fs';
import {createKick} from './kick.mjs';
import {createDevice} from './device.mjs';
const e=parseEnv(readFileSync('.env.new','utf8'));
try {
 await createDevice().live(['askelll']);
 await createKick({clientId:e.KICK_CLIENT_ID,clientSecret:e.KICK_CLIENT_SECRET}).discover();
 renameSync('.env.new','.env');
 console.log('App Twitch e Kick collegate.');
} catch(err) {unlinkSync('.env.new');console.error('Verifica delle applicazioni fallita. Riprova il collegamento.');process.exitCode=1;}
JS
    ;;
  test) exec node --test ./*.test.mjs ;;
  demo|once|check) exec node app.mjs "$1" ;;
  menu)
    echo "Switcher Uculu   |   Chrome Ivan"
    echo "1  Apri il pannello"
    echo "2  Collega le API di Twitch e Kick"
    echo "3  Apri n8n in Ivan"
    echo "6  Mostra stato dei servizi"
    echo "0  Esci"
    read -rp "Scelta: " n
    case "$n" in
      1) exec bash start.sh dashboard ;;
      3) exec bash start.sh editor ;;
      2) bash start.sh connect || echo "Collegamento non completato." ;;
      6) systemctl --user --no-pager status uculu-switcher.service uculu-manutenzione.timer || true ;;
      0) exit 0 ;;
      *) echo "Scelta non valida." ;;
    esac
    read -rp "Invio per chiudere." ;;
  *) exit 2 ;;
esac
