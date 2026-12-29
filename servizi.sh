#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"
[[ "$PWD" =~ ^/[a-zA-Z0-9_./-]+$ && $EUID -ne 0 ]] || exit 1
sys="$HOME/.config/systemd/user"
apps="$HOME/.local/share/applications"
mkdir -p "$sys" "$apps" "$HOME/.local/share/uculu-switcher"
cat > "$sys/uculu-switcher.service" <<EOF
[Unit]
Description=StreamTurn Uculu - pannello locale per il profilo Ivan
PartOf=graphical-session.target
After=graphical-session-pre.target
StartLimitIntervalSec=300
StartLimitBurst=4
[Service]
Type=simple
UMask=0077
WorkingDirectory=$PWD
ExecStart=/usr/bin/bash $PWD/start.sh service
Restart=on-failure
RestartSec=20
TimeoutStopSec=30
KillMode=mixed
LogRateLimitIntervalSec=60
LogRateLimitBurst=30
[Install]
WantedBy=graphical-session.target
EOF
cat > "$sys/uculu-manutenzione.service" <<EOF
[Unit]
Description=Controllo risorse e pulizia dei temporanei di StreamTurn
[Service]
Type=oneshot
UMask=0077
Nice=15
WorkingDirectory=$PWD
ExecStart=$PWD/runtime/bin/node $PWD/maintenance.mjs
EOF
cat > "$sys/uculu-manutenzione.timer" <<EOF
[Unit]
Description=Controllo orario della VPS
[Timer]
OnCalendar=hourly
Persistent=true
[Install]
WantedBy=timers.target
EOF
cat > "$apps/uculu-switcher.desktop" <<EOF
[Desktop Entry]
Name=StreamTurn
Comment=Collega le API di Twitch e Kick e gestisci le schede nel profilo Ivan
Exec=/usr/bin/bash $PWD/start.sh menu
Terminal=true
Type=Application
Icon=preferences-system
Categories=Network;
EOF
cat > "$apps/uculu-pannello.desktop" <<EOF
[Desktop Entry]
Name=StreamTurn Pannello
Comment=Apri il pannello nel profilo Ivan di Google Chrome
Exec=/usr/bin/bash $PWD/start.sh dashboard
Terminal=false
Type=Application
Icon=utilities-system-monitor
Categories=Network;
EOF

# Il collegamento è disponibile solo per l'installazione locale già gestita da questo utente.
n8n="$HOME/.local/share/switcher-n8n/app/node_modules/n8n/bin/n8n"
unit="$sys/uculu-n8n.service"
editor="$apps/uculu-n8n.desktop"
if [[ -f "$n8n" && -O "$n8n" && ! -L "$n8n" &&
      -f "$unit" && -O "$unit" && ! -L "$unit" &&
      ! -L "$editor" && ( ! -e "$editor" || ( -f "$editor" && -O "$editor" ) ) ]]; then
  cat > "$editor" <<EOF
[Desktop Entry]
Name=n8n Uculu
Comment=Apri le automazioni locali nel profilo Ivan di Google Chrome
Exec=/usr/bin/bash $PWD/start.sh editor
Terminal=false
Type=Application
Icon=network-server
Categories=Network;
EOF
fi

systemctl --user daemon-reload
systemctl --user enable --now uculu-manutenzione.timer uculu-switcher.service
systemctl --user start uculu-manutenzione.service
