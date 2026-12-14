#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$HOME/switcher-uculu"
base="$HOME/.local/share/switcher-n8n"
export PATH="$PWD/runtime/bin:$PATH"
tool="$base/app/node_modules/n8n/bin/n8n"
flow="$PWD/n8n.json"
[[ -s "$tool" && -s "$flow" && -s uculu-n8n.service && $EUID -ne 0 ]]
if systemctl --user is-active --quiet uculu-n8n.service; then echo "Servizio gia attivo";exit 0;fi
function cli() {
  (cd "$base/data"
  env -i HOME="$HOME" PATH="$PATH" LANG=C.UTF-8 TZ=Europe/Rome GENERIC_TIMEZONE=Europe/Rome \
   N8N_USER_FOLDER="$base/data" N8N_DIAGNOSTICS_ENABLED=false N8N_LISTEN_ADDRESS=127.0.0.1 \
   N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS=true N8N_RUNNERS_BROKER_LISTEN_ADDRESS=127.0.0.1 \
   N8N_SSRF_PROTECTION_ENABLED=true N8N_SSRF_ALLOWED_IP_RANGES=127.0.0.1/32 \
   node "$tool" "$@")
}
if [[ ! -f "$base/.flow-imported" ]]; then
  cli import:workflow --input="$flow"
  touch "$base/.flow-imported"
fi
cli list:workflow | grep 'UculuSwitcher001'
if [[ ! -f "$base/.flow-active" ]]; then
  cli publish:workflow --id=UculuSwitcher001
  touch "$base/.flow-active"
fi
install -m 600 uculu-n8n.service "$HOME/.config/systemd/user/uculu-n8n.service"
cat > "$HOME/.local/share/applications/uculu-n8n.desktop" <<EOF
[Desktop Entry]
Name=n8n Uculu
Comment=Automazioni locali
Type=Application
Icon=network-server
Exec=xdg-open http://localhost:5678/
Terminal=false
Categories=Network;
EOF
systemctl --user daemon-reload
systemctl --user enable --now uculu-n8n.service
for i in {1..35}; do
  if curl --silent --fail --max-time 2 http://127.0.0.1:5678/healthz/readiness; then
    echo
    ss -ltn | grep -E ':(5678|5679) '
    exit 0
  fi
  sleep 1
done
exit 1
