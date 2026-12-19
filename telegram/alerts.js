// Corpo del nodo Code di n8n, modalità Run Once for All Items.
// La memoria contiene solo stati, contatori e istanti di rilevazione.
const input = $input.first()?.json;
const now = Date.now();
const minute = 60000;
if (input?.demo === true) return [];
const state = store.monitor || { issues: {} };
const messages = [];
const stamp = value => typeof value === 'string' ? Date.parse(value) : NaN;
const age = value => now - stamp(value);
const fresh = (value, limit) => age(value) >= -minute && age(value) <= limit;

// Solo un passaggio da problema confermato a stato verificato genera un rientro.
// Una misura ignota non conferma né l'allarme né la sua risoluzione.
function check(key, problem, alarm, recovery, confirmations = 1, sample = now) {
  const prev = state.issues[key] || {};
  if (problem === null) {
    if (prev.active) state.issues[key] = {active: true};
    else delete state.issues[key];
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
  'Switcher · Il monitor non riceve dati aggiornati. Verifica il servizio locale sulla VPS.',
  'Switcher · Il monitor riceve di nuovo dati aggiornati.', 2);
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
  connecting ? 'Switcher · Collegamento a Chrome in attesa. Verifica la richiesta di autorizzazione.' :
    'Switcher · Chrome non è collegato. Avvia il collegamento dal pannello.',
  'Switcher · Collegamento a Chrome ripristinato.', connecting ? 3 : 1);
if (!watching) {
  for (const key of Object.keys(state.issues)) {
    if (key.startsWith('slot-') && !state.issues[key].active) delete state.issues[key];
  }
  return finish();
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
  // Il pannello Askell distingue un «Collegati» visibile da una verifica
  // inconcludente. Due letture della stessa risposta non sono due conferme.
  if (platform === 'askell') {
    const linked = old || typeof p.linked !== 'boolean' ? null : p.linked;
    check('slot-link', linked === null ? null : !linked,
      'Askell · Collegamento a Twitch assente. Verificalo nel pannello.',
      'Askell · Collegamento a Twitch ripristinato.', 2, sample);
    if (linked === false) continue;
  }
  let issue = '', confirmation = 2, seen = sample;
  if (old) {
    issue = 'Il controllo non si aggiorna. Verifica il pannello.';
    seen = now;
  } else if (p.error) {
    issue = 'Controllo non riuscito. Verifica il pannello e l’accesso al servizio.';
  } else if (platform === 'askell') {
    if (s === 'Verifica la richiesta aperta su Askell' || s === 'Torna alla sezione lurk di Askell')
      issue = 'Apri il pannello e verifica la richiesta del sito.';
    else if (p.linked == null || s === 'Collega personalmente Twitch su Askell') continue;
  } else if (s === 'Conferma richiesta nel browser') {
    issue = 'È richiesta una conferma nel browser. Controlla la pagina in Chrome.';
    confirmation = 1;
  } else if (s === 'Player bloccato, limite tentativi') {
    issue = 'Lettore bloccato dopo i tentativi di ripristino.';
    confirmation = 1;
  } else if (s === 'Scheda da ripristinare' || s === 'Sessione non collegata') {
    issue = 'Pagina non disponibile. Controlla il collegamento a Chrome.';
  } else if (p.target && s === 'In pausa') {
    issue = 'Il video è ancora in pausa. Controlla la riproduzione.';
    confirmation = 3;
  } else if (p.target && ['Player in attesa','Caricamento','Verifica riproduzione','Verifica del player in corso','Avvio video'].includes(s)) {
    issue = 'La riproduzione non riparte. Controlla il lettore.';
    confirmation = 4;
  }
  const healthy = platform === 'askell' ? ['Askelll offline','Lurk attivo','In diretta · sola osservazione'].includes(s)
    : s === 'In riproduzione' || (!p.target && s === 'Nessuna diretta idonea');
  check(key, issue ? true : healthy ? false : null, label + ' · ' + issue,
    label + ' · Il controllo è tornato regolare.', confirmation, seen);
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
