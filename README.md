# StreamTurn Italia

**Il progetto continua in [calanchidiskelos/streamturn](https://github.com/calanchidiskelos/streamturn).** Le due edizioni hanno guide e pacchetti separati. Qui trovi la cronologia italiana e le [release precedenti](https://github.com/calanchidiskelos/switcher-uculu/releases).

[**Scarica ZIP**](https://github.com/calanchidiskelos/streamturn/releases/latest/download/streamturn-it-linux-x64.zip) · [SHA-256 ZIP](https://github.com/calanchidiskelos/streamturn/releases/latest/download/streamturn-it-linux-x64.zip.sha256) · [**Scarica TAR.GZ**](https://github.com/calanchidiskelos/streamturn/releases/latest/download/streamturn-it-linux-x64.tar.gz) · [SHA-256 TAR.GZ](https://github.com/calanchidiskelos/streamturn/releases/latest/download/streamturn-it-linux-x64.tar.gz.sha256) · [Note di rilascio](https://github.com/calanchidiskelos/streamturn/releases/latest)

Per una nuova installazione segui la [guida aggiornata di StreamTurn Italia](https://github.com/calanchidiskelos/streamturn/tree/main/italia). La documentazione qui sotto si riferisce alla versione storica.

---

StreamTurn gestisce due dirette Twitch, una diretta Kick e il riquadro di Askell nel profilo Chrome **Ivan**. In modalità **Solo pannello**, le dirette lavorano in background. Il pannello locale resta aperto su [127.0.0.1:17841](http://127.0.0.1:17841/).

Il repository contiene i sorgenti, il pannello, i servizi utente di Ubuntu, i test, il monitor n8n e il generatore degli avvisi Telegram. Le credenziali, il profilo di Chrome, i database di n8n e la cronologia della VPS restano fuori dal repository. Dopo un ripristino devi collegare di nuovo gli account e il bot.

## Selezione delle dirette

Ogni scheda Twitch segue questo ordine di priorità.

1. Canali della propria lista.
2. Campagne Twitch Gaming con stemmi ed emote ancora da ottenere mediante la sola visione.
3. Un canale libero dell’altra lista, rispettando la prima scelta dell’altra scheda.
4. Una diretta casuale quando Discover è attivo.

Solo nella ricerca casuale, entrambe le schede escludono per un’ora le dirette con errore Twitch #3 confermato a video fermo o con i tentativi di ricarica esauriti.

Se una conferma sui contenuti di Twitch blocca la riproduzione per almeno 30 secondi, StreamTurn lascia la decisione all’utente e cerca un’altra diretta idonea. Entrambe le schede saltano il canale per un’ora, anche nelle liste e nelle campagne. Telegram indica il canale saltato e l’esito della ricerca.

In **Solo pannello**, la scheda di Askell mostra **Attiva lurk** o **Disattiva lurk** quando la diretta e lo stato dell’interruttore sono confermati. **Disattiva lurk** sospende anche la riattivazione automatica fino alla riattivazione manuale o alla prossima connessione a Chrome. Tra due comandi attendi almeno 60 secondi. Attivando il lurk, Askell può inviare le frasi predefinite in chat. Per accedere o rispondere a una richiesta di presenza usa **Mostra sito**.

Per **Askell** conta l’interruttore del lurk sul sito. Il video incorporato può restare fermo. Telegram segnala le richieste del sito, la perdita del collegamento a Twitch e gli errori di controllo. Quando il lurk torna attivo, il bot può confermare il ripristino anche se il video è fermo.

Su **Kick**, StreamTurn controlla prima la lista. Se attivi **Discover · Priorità ai Drop**, cerca nella categoria scelta una diretta con Drop da visione ancora da ottenere. In assenza di premi utili, mantiene la categoria e sceglie una diretta anche senza Drop. Se la categoria è vuota, estende la ricerca a tutto Kick. Con Discover disattivato usa solo la lista.

In **Solo pannello**, se una diretta Kick già avviata resta in pausa per 60 secondi, StreamTurn prova a farla ripartire. Se lo stesso video resta fermo per altri 60 secondi, può ricaricare la sola pagina di Kick. In **Schede visibili** la pausa resta sotto il tuo controllo. In **Attività recente** puoi distinguere la richiesta di ripresa dalla conferma che il video è tornato ad avanzare.

La conferma di riscatto vale anche se accanto al premio compare il 100% di visione. Se il controllo diretto indica che il canale corrente è offline, Discover lo esclude dalla selezione anche quando la directory lo riporta ancora tra le dirette.

StreamTurn seleziona la **risoluzione video minima disponibile** per ciascuna diretta Twitch e Kick. Se il lettore offre 160p come minimo, sceglie 160p. Il pannello mostra la risoluzione misurata e segnala quando raggiunge il minimo. Il video di Askell resta escluso da questo controllo.

La [guida operativa](GUIDA.md) descrive i controlli dei lettori, le conferme sui contenuti, la modalità Askell e il monitoraggio delle risorse.

## Ripristino su Ubuntu

Usa un nuovo ambiente Ubuntu x86_64 con desktop grafico, Google Chrome, Git, curl, tar, xz e systemd utente. Il progetto è configurato per l’utente Ubuntu `uculu` e il profilo Chrome `Default` denominato `Ivan`. Se la VPS è ancora attiva, conserva le sue cartelle e le sue configurazioni. I comandi seguenti sono per una nuova installazione.

Apri il terminale del desktop con l’utente normale. La configurazione di esempio ha liste vuote. Per conservare le tue liste, tieni una copia privata di `config.json` separata da Git e usala al posto del modello.

```bash
umask 077
git clone https://github.com/calanchidiskelos/switcher-uculu.git ~/switcher-uculu
cd ~/switcher-uculu
cp -n config.example.json config.json
bash setup.sh
```

Lo script scarica Node.js 24 per Linux, verifica l’impronta dell’archivio, installa Playwright Core dal file di blocco ed esegue i test prima di attivare i servizi. Apri **StreamTurn** dal menu applicazioni e scegli **2** per collegare Twitch e Kick. Accedi ai siti in Chrome e apri **StreamTurn Pannello**. Usa **Gestisci** per impostare le liste.

Il controllo remoto di Chrome consente al programma di accedere anche alle altre schede, ai cookie e ai dati salvati del profilo. Autorizza solo il collegamento locale appena richiesto. Con `askell.auto` attivo il sito può inviare messaggi predefiniti nella chat Twitch di Askelll a nome dell’account collegato. Il modello vuoto lascia l’attivazione automatica disattivata.

## n8n e Telegram

Per ripristinare il monitor locale in una nuova installazione, esegui i comandi sotto nella cartella del progetto. Il pacchetto n8n è fissato alla versione 2.50.9 usata sulla VPS.

```bash
bash n8n-linux.sh install
bash attiva-n8n.sh
```

Apri [n8n sulla VPS](http://localhost:5678/) e configura subito il proprietario. Il servizio importa [il monitor locale](n8n.json). Mantieni l’editor e il pannello accessibili solo dalla VPS.

Per collegare il bot in un ambiente nuovo, verifica che non sia già in uso in un’altra istanza. Con StreamTurn e n8n avviati, sostituisci `EsempioBot` con il solo nome utente del bot e mantieni aperto lo stesso terminale.

```bash
cd ~/switcher-uculu/telegram
N=../runtime/bin/node
export SWITCHER_TELEGRAM_BOT=EsempioBot
"$N" setup.mjs check
"$N" crea-link.mjs
```

Apri il link privato solo nel tuo account Telegram e premi **Avvia**. Poi completa il collegamento.

```bash
"$N" setup.mjs link
"$N" check-flow.mjs
bash eventi.sh
```

Inserisci il token di BotFather soltanto nel campo nascosto sulla VPS. Il programma controlla l’identità del bot e la chat privata prima di importare la credenziale in n8n. Il primo ciclo crea la memoria degli avvisi. Aspetta almeno due controlli prima di verificare con `bash eventi.sh`. Le prove manuali non inviano messaggi.

Il flusso conserva gli avvisi in attesa fino alla conferma di Telegram. I riepiloghi dei problemi di Twitch e Kick riportano il motivo e il nome pubblico del canale, quando disponibili. Il bot controlla anche se la VPS tarda a produrre la prima misura oraria. Su un’installazione esistente la logica degli avvisi è incorporata nel flusso pubblicato in n8n. Quando cambia, aggiorna e ripubblica lo stesso flusso mantenendo la sua tabella, poi verifica con `"$N" check-flow.mjs` dalla cartella Telegram.

## Verifica dei sorgenti

Con Node.js 24 disponibile, dalla cartella principale puoi eseguire i test offline e la simulazione. La simulazione richiede `config.json`.

```bash
node --test ./*.test.mjs ./telegram/*.test.mjs
node app.mjs check
node app.mjs once
```

## Dati da tenere separati

`config.json` è la copia di lavoro modificata dal pannello. Sono esclusi da Git anche `.env`, `pair.txt`, `setup-state.json`, esportazioni con credenziali, chiavi SSH, dati del browser e copie locali di ripristino. Conserva gli eventuali backup dei dati di n8n in un archivio protetto e separato. Non importare lo stesso flusso più volte.

Le attribuzioni dei progetti di origine sono in [LICENSE-twitch.txt](LICENSE-twitch.txt) e [LICENSE-kick.txt](LICENSE-kick.txt).
