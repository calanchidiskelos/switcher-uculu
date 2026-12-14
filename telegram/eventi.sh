#!/bin/bash
set -eu
cd -- "$(dirname -- "$0")"
flow=$("$HOME/switcher-uculu/runtime/bin/node" -p 'require(process.argv[1]).flow' ./setup-state.json)
[[ $flow =~ ^[a-f0-9]{24}$ ]] || exit 1
log="$HOME/.local/share/switcher-n8n/data/.n8n/n8nEventLog.log"
date
grep -F "$flow" "$log" | awk '
/n8n.workflow.started/ {n++; node="avvio"}
/n8n.node.started/ {
 if(/Ogni minuto/) node="timer"
 if(/Memoria avvisi/) node="tabella"
 if(/Ultimo controllo/) node="lettura"
 if(/Stato locale di Switcher/) node="stato"
 if(/Confronta con il controllo precedente/) node="confronto"
 if(/Salva stato avvisi/) node="scrittura"
 if(/Conferma salvataggio/) node="conferma"
 if(/Solo variazioni/) node="filtro"
 if(/Avvisa su Telegram/) node="invio Telegram"
}
/n8n.node.finished/ {
 if(/Salva stato avvisi/) saved++
 if(/Solo variazioni/) filtered++
 if(/Avvisa su Telegram/) messages++
}
/n8n.workflow.success/ {ok++;print "Ciclo completato fino a",node}
/n8n.workflow.failed|n8n.workflow.error/ {bad++;print "Errore durante",node}
END{print "Riusciti",ok+0,"Errori",bad+0,"Salvataggi",saved+0,"Confronti dopo rilettura",filtered+0,"Invii",messages+0}' | tail -7
