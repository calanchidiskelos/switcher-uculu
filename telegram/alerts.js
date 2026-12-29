// Corpo del nodo Code di n8n, modalità Run Once for All Items.
// La memoria del monitor contiene solo stati, contatori e istanti di rilevazione.
const input = $input.first()?.json;
const now = Date.now();
const minute = 60000;
if (input?.demo === true) return [];
const state = store.monitor || { issues: {} };
// Le vecchie installazioni possono avere ancora un allarme del lettore.
// Il suo stato resta visibile solo nel pannello, anche dopo un riavvio.
delete state.issues['slot-video'];
// Ignora le esclusioni precedenti alla prima lettura del nuovo monitor.
state.confirmationsSince ??= now;
const messages = [];
const stamp = value => typeof value === 'string' ? Date.parse(value) : NaN;
const age = value => now - stamp(value);
const fresh = (value, limit) => age(value) >= -minute && age(value) <= limit;

// Solo lo slug pubblico di una diretta selezionata o di un'esclusione
// strutturata di StreamTurn. Mai profili, liste, testo degli errori o registro.
const profiles = Array.isArray(input?.profiles) ? input.profiles : [];
const privateNames = new Set([input?.existingProfile,...profiles.map(p =>
  typeof p?.id === 'string' ? p.id.split('/')[0] : '')]
  .filter(s => typeof s === 'string').map(s => s.trim().toLowerCase()));
function channel(platform, value) {
  const pattern = platform === 'twitch' ? /^[a-z0-9_]{3,25}$/ : /^[a-z0-9_-]{1,25}$/;
  if (typeof value !== 'string' || !pattern.test(value) || privateNames.has(value) ||
      /(?:token|secret|password|bearer|apikey|api_key|https?|www)/.test(value) ||
      /^(?:login|logout|settings|drops|inventory|directory|search|videos|browse|dashboard|downloads|account|auth|api|signup|subscriptions|wallet|privacy|oauth|clips|following|categories|rewards|payments|register)$/.test(value)) return '';
  return value;
}

// Il generatore passa un oggetto temporaneo. Solo i dettagli dei messaggi
// in attesa di conferma possono finire nella coda persistente.
const delivery = store.delivery;
if (delivery) delivery.channel = channel;

// Solo un passaggio da problema confermato a stato verificato genera un rientro.
// Una misura ignota non conferma né l'allarme né la sua risoluzione.
function check(key, problem, alarm, recovery, confirmations = 1, sample = now) {
  const prev = state.issues[key] || {};
  if (problem === null) {
    if (!prev.active) delete state.issues[key];
    return;
  }
  if (!problem) {
    if (prev.active) messages.push(recovery);
    delete state.issues[key];
    return;
  }
  if (prev.active || prev.sample === sample) return;
  const count = (prev.count || 0) + 1;
  if (count < confirmations) state.issues[key] = {count, sample};
  else {
    state.issues[key] = {active: true};
    messages.push(alarm);
  }
}

function finish() {
  store.monitor = state;
  if (!messages.length) return [];
  const text = [...new Set(messages)].join('\n\n')
    .replace(/[<>&\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').slice(0, 3500).trim();
  return text ? [{json:{text}}] : [];
}

const valid = input && !input.error && Array.isArray(input.profiles) && input.profiles.length > 0 &&
  input.profiles.every(p => p && ['twitch','kick','askell'].includes(p.platform)) &&
  Number.isFinite(input.intervalSeconds) && input.intervalSeconds > 0;
const tolerance = valid ? Math.max(3 * minute, input.intervalSeconds * 3000) : 0;
const unavailable = !valid || !fresh(input.updatedAt, tolerance);
check('monitor', unavailable,
  'StreamTurn · Il monitor non riceve dati aggiornati. Verifica il servizio locale sulla VPS.',
  'StreamTurn · Il monitor riceve di nuovo dati aggiornati.', 2);
if (unavailable) return finish();

// Stesse soglie del campionamento orario. Non ritrasmettere il testo dei log.
const health = input.health;
const healthLimit = 90 * minute;
const measured = fresh(health?.sampledAt, healthLimit);
if (measured) {
  state.healthAt = stamp(health.sampledAt);
  delete state.healthWaitSince;
} else if (state.healthAt == null) {
  // Senza una prima misura conta dal primo controllo valido, anche in standby.
  state.healthWaitSince ??= now;
}
const healthReference = state.healthAt ?? state.healthWaitSince;
if (health?.sampledAt || now - healthReference > healthLimit) {
  check('maintenance', !measured, 'VPS · Le misure orarie non sono aggiornate.',
    'VPS · Il controllo delle risorse è di nuovo aggiornato.', 2);
}
if (measured) {
  const percentage = n => Number.isFinite(n) && n >= 0 && n <= 100;
  const {cpuPercent:cpu, memoryPercent:ram, availableMB:mb, diskPercent:disk, pressure} = health;
  const low = (percentage(ram) && ram >= 90) || (Number.isFinite(mb) && mb >= 0 && mb < 256);
  const ramKnown = percentage(ram) && Number.isFinite(mb) && mb >= 0;
  const critical = (value, limit) => percentage(value) ? value >= limit : null;
  const pct = n => String(n).replace('.', ',') + '%';
  check('cpu', critical(cpu,90), 'VPS · CPU al ' + pct(cpu) + ' nell’ultimo campione.',
    'VPS · Uso della CPU rientrato nella norma.');
  check('ram', low ? true : ramKnown ? false : null,
    'VPS · Poca RAM disponibile' + (Number.isFinite(mb) && mb >= 0 ? ' (' + Math.round(mb) + ' MB).' : '.'),
    'VPS · RAM di nuovo nella norma.');
  check('disk', critical(disk,90), 'VPS · Disco occupato al ' + pct(disk) + '.',
    'VPS · Spazio su disco di nuovo nella norma.');
  check('pressure', critical(pressure,5), 'VPS · Attese elevate per la memoria nell’ultimo campione.',
    'VPS · Tempi di attesa per la memoria rientrati nella norma.');
}

// La pausa volontaria non equivale a una disconnessione e non cancella
// guasti preesistenti. I dati orari restano controllati anche in standby.
const phase = input.browserState;
const connecting = phase === 'connecting';
const disconnected = phase === 'disconnected' || phase === 'error';
const watching = !input.standby && phase === 'linked';
check('browser', disconnected || connecting ? true : watching ? false : null,
  connecting ? 'StreamTurn · Collegamento a Chrome in attesa. Verifica la richiesta di autorizzazione.' :
    'StreamTurn · Chrome non è collegato. Avvia il collegamento dal pannello.',
  'StreamTurn · Collegamento a Chrome ripristinato.', connecting ? 3 : 1);
if (!watching) {
  for (const key of Object.keys(state.issues)) {
    if (key.startsWith('slot-') && !state.issues[key].active) delete state.issues[key];
  }
  return finish();
}

// L'esclusione può essere già terminata al primo controllo n8n. Raggruppa
// la catena fino al primo esito, senza attendere più di tre minuti in tutto.
// In memoria resta solo l'istante dell'ultima esclusione ed il relativo esito.
function reportSwitch(p, index, label, current, old) {
  const key = 'switch-twitch' + index;
  const prev = state.switches?.[key];
  const events = (Array.isArray(p.confirmations) ? p.confirmations : []).filter(e =>
    e && fresh(e.at, 10 * minute) && stamp(e.at) <= now &&
    ['searching','playing','empty'].includes(e.outcome) &&
    typeof e.channel === 'string' && /^[a-z0-9_]{3,25}$/.test(e.channel));
  const pending = events.filter(e => stamp(e.at) > (prev?.at ?? state.confirmationsSince));
  const latest = pending.at(-1);
  const matches = events.some(e => e.channel === p.target);
  // Per i cambi Twitch usa i nomi soltanto finché l'evento è visibile
  // nello stato corrente, senza salvare i canali esclusi nella tabella.
  if (delivery && !old) {
    const event = latest ?? events.find(e => stamp(e.at) === prev?.at);
    if (event) delivery.switches[key] = {at:stamp(event.at), skipped:channel('twitch',event.channel),
      replacement:event.outcome === 'playing' ? channel('twitch',event.replacement) : ''};
  }
  if (!latest && (!prev || prev.outcome === 'playing' || now - prev.at > 60 * minute)) return matches;
  const at = latest ? stamp(latest.at) : prev.at;
  const event = latest ?? events.find(e => stamp(e.at) === at);
  let outcome = event?.outcome ?? prev.outcome;
  // Dopo un esito «empty» può essere già iniziata una nuova diretta.
  // Anche quando l'evento è scaduto, annuncia la ripresa solo con video verificato.
  if (outcome !== 'playing' && !old && !p.error) {
    if (p.state === 'In riproduzione' && current && p.target !== event?.channel &&
        p.playback?.seconds >= 1 && stamp(p.playback.checkedAt) > at && fresh(p.playback.checkedAt,tolerance)) outcome = 'playing';
    else if (p.state === 'Nessuna diretta idonea' && !p.target) outcome = 'empty';
  }
  let text = '';
  if (latest) {
    if (outcome === 'searching' && age(pending[0].at) < 3 * minute) return matches;
    const names = [...new Set(pending.map(e => channel('twitch',e.channel)).filter(Boolean))];
    const skipped = names.slice(0,5).join(', ') + (names.length > 5 ? ' e altri ' + (names.length - 5) : '');
    text = 'Twitch richiede una conferma sui contenuti. StreamTurn ha saltato ' + (skipped || 'la diretta') + ' per un’ora. ';
  } else if (prev.outcome === outcome || outcome === 'searching') return matches;
  if (outcome === 'playing') {
    const next = event?.outcome === 'playing' ? channel('twitch',event.replacement) : current;
    if (delivery?.switches[key]?.at === at) delivery.switches[key].replacement = next;
    text += (event?.outcome === 'playing' ? 'Riproduzione ripartita automaticamente' : 'Riproduzione ripartita') +
      (next ? ' su ' + next : '') + '.';
  } else if (outcome === 'empty') {
    text += 'Nessun’altra diretta idonea al momento.';
  } else {
    text += 'Ricerca di un’altra diretta ancora in corso.';
  }
  state.switches ??= {};
  state.switches[key] = {at, outcome};
  messages.push(label + ' · ' + text);
  return matches;
}

const counts = {twitch:0,kick:0,askell:0};
for (const p of input.profiles.slice(0,12)) {
  const platform = p.platform;
  const index = ++counts[platform];
  const label = platform === 'twitch' ? 'Twitch ' + index : platform === 'kick' ? 'Kick' : 'Askell';
  const key = 'slot-' + platform + index;
  const s = typeof p.state === 'string' ? p.state : '';
  const old = !fresh(p.checkedAt, tolerance);
  const sample = stamp(p.checkedAt);
  const name = !old && (['priority','fallback','open'].includes(p.source) ||
    (platform === 'twitch' && p.source === 'shared') || (platform === 'kick' && p.source === 'category')) &&
    platform !== 'askell' ? channel(platform,p.target) : '';
  const skipping = platform === 'twitch' && reportSwitch(p,index,label,name,old);
  // Il pannello Askell distingue un «Collegati» visibile da una verifica
  // inconcludente. Due letture della stessa risposta non sono due conferme.
  if (platform === 'askell') {
    const linked = old || typeof p.linked !== 'boolean' ? null : p.linked;
    check('slot-link', linked === null ? null : !linked,
      'Askell · Collegamento a Twitch assente. Verificalo nel pannello.',
      'Askell · Collegamento a Twitch ripristinato.', 2, sample);
    if (linked === false) continue;
  }
  let issue = '', cause = '', confirmation = 2, seen = sample;
  if (old) {
    cause = 'stale';
    issue = 'Il controllo non si aggiorna. Verifica il pannello.';
    seen = now;
  } else if (p.error) {
    cause = platform === 'kick' && !p.target && s === 'Nessuna diretta idonea' ? 'empty' : 'error';
    issue = 'Controllo non riuscito. Verifica il pannello e l’accesso al servizio.';
  } else if (platform === 'askell') {
    if (s === 'Verifica la richiesta aperta su Askell' || s === 'Torna alla sezione lurk di Askell')
      issue = 'Apri il pannello e verifica la richiesta del sito.';
    else if (p.linked == null || s === 'Collega personalmente Twitch su Askell') continue;
  } else if (s === 'Conferma richiesta nel browser' && !skipping) {
    cause = 'confirm';
    issue = 'È richiesta una conferma nel browser. Controlla la pagina in Chrome.';
    confirmation = 1;
  } else if (s === 'Player bloccato, limite tentativi') {
    cause = 'limit';
    issue = 'Lettore bloccato dopo i tentativi di ripristino.';
    confirmation = 1;
  } else if (s === 'Scheda da ripristinare' || s === 'Sessione non collegata') {
    cause = 'page';
    issue = 'Pagina non disponibile. Controlla il collegamento a Chrome.';
  } else if (p.target && s === 'In pausa') {
    cause = 'paused';
    issue = 'Il video è ancora in pausa. Controlla la riproduzione.';
    confirmation = 3;
  } else if (p.target && ['Player in attesa','Caricamento','Verifica riproduzione','Verifica del player in corso','Avvio video','Ripresa Kick richiesta'].includes(s)) {
    cause = 'stalled';
    issue = 'La riproduzione non riparte. Controlla il lettore.';
    confirmation = 4;
  }
  // La descrizione del lettore dopo il separatore è solo diagnostica.
  const lurking = platform === 'askell' && (s === 'Lurk attivo' || s.startsWith('Lurk attivo · '));
  const healthy = platform === 'askell' ? lurking || ['Askelll offline','In diretta · sola osservazione'].includes(s)
    : s === 'In riproduzione' || (!p.target && s === 'Nessuna diretta idonea');
  if (delivery && platform !== 'askell') {
    if (cause) delivery.slots[key] = {cause, name};
    else if (healthy && name && s === 'In riproduzione') delivery.slots[key] = {resumed:name};
  }
  const reason = platform === 'askell' && s === 'Askelll offline' ? ' Il canale è offline.' :
    lurking ? ' Lurk attivo.' :
    name && s === 'In riproduzione' ? ' Video in riproduzione su ' + name + '.' : '';
  check(key, issue ? true : healthy ? false : null, label + (name ? ' · ' + name : '') + ' · ' + issue,
    label + ' · Il controllo è tornato regolare.' + reason, confirmation, seen);
}

// Il confronto conta solo stemmi da visione delle campagne attive. Il
// completamento al 100% non prova il riscatto. Nessun avviso per le rotazioni.
const g = input.gaming;
const known = g && fresh(g.checkedAt, tolerance) &&
  [g.remaining,g.total,g.earned].every(n=>Number.isSafeInteger(n) && n>=0) &&
  g.total === g.earned + g.remaining;
const failed = /^(?:Elenco campagne Twitch|Inventario Twitch) non verificato\./.test(g?.message || '');
check('inventory', known ? false : failed ? true : null,
  'Twitch Gaming · Impossibile verificare gli stemmi. Controlla l’accesso a Twitch.',
  'Twitch Gaming · Verifica degli stemmi ripristinata.', 3);
if (known) {
  if (g.remaining > 0 && g.remaining !== state.remaining) {
    // Accettare solo i due titoli. Escludere HTML, indirizzi, riferimenti
    // personali e stringhe sospette, senza copiare messaggi o errori.
    const accounts = [input.existingProfile,...input.profiles.flatMap(p=>[
      String(p.id || '').split('/')[0].trim(),p.target,...(Array.isArray(p.live)?p.live:[])
    ])].filter(v=>typeof v==='string' && v.length>1).map(v=>v.toLowerCase());
    const clean = value => {
      if (typeof value !== 'string' || value.length > 96) return '';
      const name = value.normalize('NFKC').trim().replace(/\s+/g,' ');
      if (!/^[\p{L}\p{M}\d ()’'_:!+–-]+$/u.test(name) || /(?:https?|www|token|password|secret|bearer)\b/i.test(name)) return '';
      return accounts.some(account=>name.toLowerCase().includes(account)) ? '' : name;
    };
    const details = [clean(g.reward),clean(g.game)].filter(Boolean).join(' · ');
    messages.push('Twitch Gaming · ' + (g.remaining===1?'Manca 1 stemma da visione':'Mancano '+g.remaining+' stemmi da visione') +
      ' su ' + g.total + ' nelle campagne attive.' + (details ? '\n' + details : ''));
  }
  state.remaining = g.remaining;
}
return finish();
