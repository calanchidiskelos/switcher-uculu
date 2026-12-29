import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { askellLurkActive, checkAskell, setAskellLurk } from './askell.mjs';

// Solo documenti in memoria. Nessuna pagina, chat o API reale.
const allowed = 'https://askell.it/#lurk';
const evaluate = (fn, input, globals) => runInNewContext('(' + fn.toString() + ')(input)', {
  input, URL, AbortSignal, ...globals,
});
const visible = { closest: () => null, getClientRects: () => [1] };
const description = 'Messaggio 1 0 / 200 Messaggio 2 0 / 200 Finché non ne salvi uno, il lurk usa le frasi del canale.';

function fixture(changes = {}) {
  const state = {
    href: allowed, online: true, ok: true, linked: true, active: 'false',
    badge: 'diretta.testi.inOnda', note: description, retry: '', visits: [], requests: [], clicks: [],
    ...changes,
  };
  const makeButton = (name, innerText) => ({
    ...visible, innerText, matches: () => !!state.disabled,
    getAttribute: () => state.active, scrollIntoView: () => state.onScroll?.(),
    getClientRects: () => state.hidden ? [] : [1],
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }),
    contains: el => el === name,
    click: () => state.clicks.push(name === 'start' && state.active === 'true' ? 'stop' : name),
  });
  const button = makeButton('start', 'Lurk');
  const retry = makeButton('restart', state.retry);
  const leave = makeButton('leave', 'Lascia spenta');
  const notice = {
    ...visible,
    matches: selector => !state.unrelated && selector === '.lurk-avviso',
    get innerText() { return state.notice; },
    querySelectorAll: selector => selector !== 'button' ? [] :
      state.duplicate ? [retry, retry, leave] : state.noLeave ? [retry] : [retry, leave],
  };
  const panel = {
    ...visible, innerText: state.note,
    getAttribute: name => name === 'data-salute' ? state.health : null,
    querySelector: selector => selector === '.lurk-stato[role="status"]' && state.status ?
      { ...visible, innerText: state.status, getClientRects: () => state.hiddenStatus ? [] : [1] } : null,
    querySelectorAll(selector) {
      if (selector.startsWith('button[')) return state.noSwitch ? [] : state.twoSwitches ? [button, button] : [button];
      if (selector === 'button') return state.retry && !state.outside ? [button, retry] : [button];
      if (selector.startsWith('textarea')) return [0, 1].map(n => ({
        ...visible, value: n === 0 ? state.draft ?? '' : state.draft2 ?? '', defaultValue: state.saved ?? '',
        placeholder: n === 1 ? state.hint2 ?? '' : 'Per esempio: frase',
      }));
      return [];
    },
  };
  const location = { get href() { return state.href; } };
  const document = {
    querySelector(selector) {
      if (selector === '#live .monitor-stato') return { getAttribute: () => state.badge };
      if (selector === '#live #lurk') return panel;
      if (selector === '#live .profilo.collegato') return state.linked ? visible : null;
      return null;
    },
    querySelectorAll: selector => selector === '#live #lurk' ? (state.twoPanels ? [panel, panel] : [panel]) : [
      ...(state.notice && selector.includes('.lurk-avviso') ? [notice] : []),
      ...(state.prompt && selector.includes(state.prompt === true ? 'dialog' : state.prompt) ? [visible] : []),
    ],
    elementFromPoint: () => state.overlay ? 'other' : state.retry ? 'restart' : 'start',
  };
  const fetch = async (path, opts) => {
    state.requests.push({ path, opts });
    if (state.failed) throw new Error('dettagli privati');
    if (state.navigated) state.href = 'https://askell.it/#profilo';
    if (state.beforeEnd) state.beforeEnd();
    return { ok: state.ok, json: async () => {
      if (state.invalidJSON) throw new SyntaxError('dettagli privati');
      return { inOnda: state.online };
    } };
  };
  const main = { $$: async () => [] };
  const page = {
    url: () => state.href,
    async goto(url) { state.visits.push(url); state.href = url; },
    mainFrame: () => main,
    evaluate: (fn, input) => evaluate(fn, input, { location, document, fetch }),
  };
  return { page, state };
}

function embedded(page, parent = {}) {
  const { mainFrame, ...frame } = page;
  return { ...frame, parentFrame: () => parent, $$: async () => [] };
}

test('Askell apre solo una scheda vuota e in osservazione non attiva il lurk', async () => {
  const { page, state } = fixture({ href: 'about:blank' });
  assert.equal((await checkAskell(page)).live, true);
  assert.deepEqual(state.visits, [allowed]);
  assert.deepEqual(state.clicks, []);
  const [{ path, opts }] = state.requests;
  assert.equal(path, '/api/canale');
  assert.equal(opts.credentials, 'omit');
  assert.equal(opts.redirect, 'error');
  assert.equal(opts.cache, 'no-store');
  assert.ok(opts.signal instanceof AbortSignal);
  for (const href of ['https://askell.it/?editor=1#lurk', 'https://example.net/#lurk', 'https://askell.it/#altro']) {
    const away = fixture({ href });
    assert.equal((await checkAskell(away.page, true)).live, null);
    assert.deepEqual(away.state.requests, []);
    assert.deepEqual(away.state.visits, []);
  }
});

test('Askell richiede un valore booleano recente e scarta risposte incoerenti o tardive', async () => {
  for (const bad of [{ online: false }, { online: 'true' }, { ok: false }, { failed: true },
    { badge: 'diretta.testi.offline' }, { navigated: true }]) {
    const { page, state } = fixture(bad);
    const status = await checkAskell(page, true);
    assert.equal(status.live, bad.online === false ? false : null);
    assert.deepEqual(state.clicks, []);
    assert.doesNotMatch(JSON.stringify(status), /privati/);
  }
  const { page, state } = fixture();
  state.beforeEnd = () => { state.badge = 'diretta.testi.offline'; };
  assert.equal((await checkAskell(page, true)).live, null);
  assert.deepEqual(state.clicks, []);
});

test('Askell distingue errori API e JSON non valido da un riquadro scaduto, senza esporre dettagli', async () => {
  for (const bad of [{ ok: false }, { failed: true }, { invalidJSON: true }]) {
    for (const auto of [false, true]) {
      const { page, state } = fixture(bad);
      const result = await checkAskell(embedded(page), auto);
      assert.deepEqual(result, {
        live: null, state: 'Diretta da verificare', error: 'Risposta del canale Askell non disponibile.',
      });
      assert.equal(state.requests.length, 1);
      assert.deepEqual(state.clicks, []);
    }
  }
});

test('Askell attende il prossimo controllo dopo il GC di Playwright senza rieseguire la verifica', async () => {
  const { page, state } = fixture();
  const parent = {};
  const stale = embedded(page, parent);
  let attempts = 0;
  stale.evaluate = async () => {
    attempts++;
    throw Error('frame.evaluate: Object has been collected to prevent unbounded heap growth. dati privati');
  };
  const status = await checkAskell(stale, true);
  assert.equal(status.live, null);
  assert.equal(status.state, 'Askell in attesa');
  assert.match(status.error, /riquadro scaduto/i);
  assert.equal(attempts, 1);
  assert.deepEqual(state.requests, []);
  const fresh = embedded(page, parent);
  assert.equal((await checkAskell(fresh, false)).state, 'In diretta · sola osservazione');
  assert.equal(state.requests.length, 1);
  assert.deepEqual(state.clicks, []);
});

test('Askell non apre indirizzi nei riquadri vuoti, staccati o già chiusi', async () => {
  for (const props of [{}, { isDetached: () => true }, { isClosed: () => true }]) {
    const { page, state } = fixture({ href: 'about:blank' });
    const frame = Object.assign(embedded(page), props);
    assert.equal((await checkAskell(frame, true)).live, null);
    assert.deepEqual(state.visits, []);
    assert.deepEqual(state.requests, []);
    assert.deepEqual(state.clicks, []);
  }
});

test('Askell usa solo l’interruttore nativo spento e attende almeno 60 secondi prima di riprovare', async () => {
  const { page, state } = fixture();
  assert.equal((await checkAskell(page, true)).state, 'Attivazione richiesta');
  await checkAskell(page, true);
  assert.deepEqual(state.clicks, ['start']);
  const active = fixture({ active: 'true' });
  assert.equal((await checkAskell(active.page, true)).state, 'Lurk attivo');
  assert.deepEqual(active.state.clicks, []);
  const parallel = fixture();
  await Promise.all([checkAskell(parallel.page, true), checkAskell(parallel.page, true)]);
  assert.deepEqual(parallel.state.clicks, ['start']);
});

const stopped = { note: description + ' Non hai risposto: lurk spento', retry: 'Riattiva la modalità lurk' };
const timeoutDialog = {
  retry: stopped.retry,
  notice: 'Non hai risposto: lurk spento.\nClicca per riattivarla.\nRiattiva la modalità lurk\nLascia spenta',
};

test('Lo stato del lurk si legge dal solo interruttore visibile e univoco senza richieste o clic', async () => {
  for (const [changes, expected] of [
    [{active:'true', failed:true}, true], [{active:'false'}, false],
    [{active:'mixed'}, null], [{noSwitch:true}, null], [{twoSwitches:true}, null],
    [{hidden:true}, null], [{twoPanels:true}, null], [{href:'about:blank'}, null],
  ]) {
    const {page, state} = fixture(changes);
    assert.equal(await askellLurkActive(embedded(page)), expected);
    assert.deepEqual(state.requests, []);
    assert.deepEqual(state.visits, []);
    assert.deepEqual(state.clicks, []);
  }
  assert.equal(await askellLurkActive(null), null);
});

test('Il comando manuale non naviga, rifiuta input incerti e non inverte lo stato richiesto', async () => {
  for (const desired of [true, false]) {
    const {page, state} = fixture({active:String(desired)});
    assert.equal(await setAskellLurk(page, desired), true);
    for (const value of ['false', null, 1, undefined]) assert.equal(await setAskellLurk(page, value), false);
    for (const href of ['about:blank', 'https://example.net/#lurk', 'https://askell.it/#profilo']) {
      state.href = href;
      assert.equal(await setAskellLurk(page, !desired), false);
    }
    state.href = allowed;
    for (const failure of [{isDetached:()=>true}, {evaluate:async()=>{throw Error('dettagli privati');}}]) {
      const stale = {...page, ...failure};
      assert.equal(await askellLurkActive(stale), null);
      assert.equal(await setAskellLurk(stale, !desired), false);
    }
    assert.deepEqual(state.visits, []);
    assert.deepEqual(state.clicks, []);
  }
});

test('L’attivazione manuale mantiene i controlli del sito senza toccare il lettore', async () => {
  for (const changes of [
    {failed:true}, {invalidJSON:true}, {online:false}, {online:'true'}, {badge:'diretta.testi.offline'},
    {navigated:true}, {linked:false}, {draft:'bozza'}, {saved:'privato'}, {note:'Messaggio 1'},
    {noSwitch:true}, {twoSwitches:true}, {active:'mixed'}, {prompt:true}, {notice:'Sei ancora qui?'},
    {overlay:true}, {disabled:true}, {hidden:true}, {...timeoutDialog, draft2:'bozza'},
  ]) {
    const {page, state} = withPlayer({active:'false', ...changes});
    let queries = 0;
    page.$$ = async () => { queries++; return []; };
    assert.equal(await setAskellLurk(page, true), false);
    assert.equal(queries, 0);
    assert.deepEqual(state.clicks, []);
  }
});

test('Un solo clic manuale fino alla conferma anche con scansioni automatiche e riquadri ricreati', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  for (const changes of [{}, timeoutDialog]) {
    const {page, state} = fixture(changes);
    const parent = {};
    const frame = () => embedded(page, parent);
    const [start, other, scan] = await Promise.all([
      setAskellLurk(frame(), true), setAskellLurk(frame(), true), checkAskell(frame(), true),
    ]);
    assert.equal(start, true);
    assert.equal(other, false);
    assert.equal(scan.state, 'Controllo già in corso');
    assert.equal(await setAskellLurk(frame(), true), false);
    now += 90_000;
    assert.equal(await setAskellLurk(frame(), true), false);
    assert.equal((await checkAskell(frame(), true)).state, 'Verifica la richiesta aperta su Askell');
    assert.deepEqual(state.clicks, [changes.retry ? 'restart' : 'start']);
  }
});

test('Lo spegnimento agisce solo sull’interruttore attivo e protegge dai doppi clic', async () => {
  const {page, state} = withPlayer({failed:true, draft:'bozza'});
  const fresh = {...page};
  assert.equal(await setAskellLurk(page, false), true);
  assert.equal(await setAskellLurk(fresh, false), false);
  state.active = 'false';
  assert.equal(await setAskellLurk(fresh, false), true);
  assert.deepEqual(state.requests, []);
  assert.deepEqual(state.clicks, ['stop']);
  state.draft = '';
  state.failed = false;
  assert.equal((await checkAskell(page, true)).state, 'In attesa della conferma del sito');
  assert.deepEqual(state.clicks, ['stop']);
});

test('Lo spegnimento non supera finestre, consensi, cambi di stato o navigazioni', async () => {
  for (const changes of [
    {prompt:true}, {prompt:'captcha'}, {prompt:'password'}, {prompt:'consent'}, timeoutDialog, {notice:'Sei ancora qui?'},
    {noSwitch:true}, {twoSwitches:true}, {twoPanels:true}, {active:'mixed'}, {overlay:true},
    {hidden:true}, {disabled:true}, {after:{active:'false'}}, {after:{prompt:true}},
    {after:{href:'https://example.net/#lurk'}}, {after:{twoSwitches:true}}, {after:{disabled:true}}, {after:{twoPanels:true}},
  ]) {
    const {page, state} = fixture({active:'true', ...changes});
    state.onScroll = () => Object.assign(state, changes.after);
    assert.equal(await setAskellLurk(page, false), false);
    assert.deepEqual(state.clicks, []);
    assert.deepEqual(state.requests, []);
  }
});

test('Askell riconosce la finestra di lurk già spento anche fuori dal pannello e nel frame di Ivan', async () => {
  for (const outside of [true, false]) {
    const {page: source, state}=fixture({...timeoutDialog, outside, hint2:'', noSwitch:outside});
    const page = outside ? embedded(source) : source;
    assert.equal((await checkAskell(page, false)).state, 'In diretta · sola osservazione');
    assert.deepEqual(state.clicks, []);
    assert.equal((await checkAskell(page, true)).state, 'Riattivazione richiesta');
    assert.equal((await checkAskell(page, true)).state, 'In attesa della conferma del sito');
    assert.deepEqual(state.clicks, ['restart']);
    Object.assign(state,{active:'true', noSwitch:false, notice:'', retry:''});
    assert.equal((await checkAskell(page, true)).state, 'Lurk attivo');
    assert.deepEqual(state.clicks, ['restart']);
  }
});

test('Due riferimenti allo stesso pannello condividono controllo, attesa e blocco della riattivazione', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { page, state } = fixture(timeoutDialog);
  const parent = {};
  const scan = () => checkAskell(embedded(page, parent), true);
  const [first, parallel] = await Promise.all([scan(), scan()]);
  assert.equal(first.state, 'Riattivazione richiesta');
  assert.equal(parallel.state, 'Controllo già in corso');
  assert.equal(state.requests.length, 1);
  now += 59_999;
  assert.equal((await scan()).state, 'In attesa della conferma del sito');
  now += 1;
  assert.equal((await scan()).state, 'Verifica la richiesta aperta su Askell');
  assert.deepEqual(state.clicks, ['restart']);
  state.online = false;
  assert.equal((await scan()).live, false);
  state.online = true;
  assert.equal((await scan()).state, 'Riattivazione richiesta');
  assert.deepEqual(state.clicks, ['restart', 'restart']);
});

test('Un errore dopo il clic mantiene il limite dei 60 secondi anche su un nuovo Frame', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  for (const [error, expected] of [
    ['Execution context was destroyed', 'Controllo non riuscito'],
    ['Object has been collected to prevent unbounded heap growth', 'Askell in attesa'],
  ]) {
    const { page, state } = fixture();
    const parent = {};
    const frame = embedded(page, parent);
    frame.evaluate = async (...args) => {
      await page.evaluate(...args);
      throw Error(error);
    };
    assert.equal((await checkAskell(frame, true)).state, expected);
    assert.deepEqual(state.clicks, ['start']);
    now += 59_999;
    assert.equal((await checkAskell(embedded(page, parent), true)).state, 'In attesa della conferma del sito');
    assert.deepEqual(state.clicks, ['start']);
    now += 1;
    assert.equal((await checkAskell(embedded(page, parent), true)).state, 'Attivazione richiesta');
    assert.deepEqual(state.clicks, ['start', 'start']);
  }
});

test('Askell non ripete il clic se il sito lascia aperto lo stesso avviso oltre un minuto', async t => {
  const {page,state}=fixture(timeoutDialog);
  const initial=Date.now();
  const clock=t.mock.method(Date,'now',()=>initial);
  assert.equal((await checkAskell(page,true)).state,'Riattivazione richiesta');
  clock.mock.mockImplementation(()=>initial+90_000);
  assert.equal((await checkAskell(page,true)).state,'Verifica la richiesta aperta su Askell');
  assert.deepEqual(state.clicks,['restart']);
  Object.assign(state,{active:'true',notice:'',retry:''});
  assert.equal((await checkAskell(page,true)).state,'Lurk attivo');
  Object.assign(state,timeoutDialog,{active:'false'});
  assert.equal((await checkAskell(page,true)).state,'Riattivazione richiesta');
  assert.deepEqual(state.clicks,['restart','restart']);
});

test('Askell tiene manuali presenza, login, consenso e finestre non univoche', async () => {
  for (const change of [
    {notice:'Sei ancora qui? Conferma entro 60 secondi.'},
    {notice:'Sei ancora qui?', active:'true'}, {notice:timeoutDialog.notice+' Confermi?'},
    {notice:timeoutDialog.notice.replace('spento.', 'acceso.')},
    {noLeave:true}, {unrelated:true}, {duplicate:true}, {retry:'Conferma'}, {active:'true'},
    {prompt:'captcha'}, {prompt:'password'}, {prompt:'dialog'}, {prompt:'challenges.cloudflare.com'},
    {overlay:true}, {disabled:true}, {online:false}, {linked:false}, {draft2:'privato'},
    {saved:'privato'}, {navigated:true}, {badge:'diretta.testi.offline'}, {failed:true},
  ]) {
    const {page,state}=fixture({...timeoutDialog,...change});
    await checkAskell(page,true);
    assert.deepEqual(state.clicks,[],JSON.stringify(change));
  }
});

test('Askell accetta il secondo campo senza esempio solo se entrambi i messaggi sono vuoti', async () => {
  for (const hint2 of ['', 'Per esempio: frase']) {
    for (const mode of [{}, stopped]) {
      for (const draft2 of ['', 'bozza']) {
        const {page, state}=fixture({...mode, hint2, draft2});
        await checkAskell(page, true);
        assert.deepEqual(state.clicks, draft2 ? [] : [mode.retry ? 'restart' : 'start']);
      }
    }
  }
});
test('Askell richiede sia la notifica di spegnimento che il comando esatto per la riattivazione', async () => {
  const { page, state } = fixture({ ...stopped, noSwitch: true });
  assert.equal((await checkAskell(page, true)).state, 'Riattivazione richiesta');
  assert.deepEqual(state.clicks, ['restart']);
  for (const bad of [{ retry: 'Riattiva' }, { retry: '' }, { note: description }, { active: 'true' }]) {
    const blocked = fixture({ ...stopped, ...bad });
    await checkAskell(blocked.page, true);
    assert.deepEqual(blocked.state.clicks, []);
  }
});

test('Askell non tocca login, avvisi, controlli coperti, bozze o impostazioni personalizzate', async () => {
  for (const mode of [{}, stopped]) {
    for (const bad of [
      { linked: false }, { prompt: true }, { overlay: true }, { disabled: true }, { active: 'mixed' },
      { draft: 'testo privato' }, { saved: 'testo privato' }, { note: 'Messaggio 1' },
      { note: description.replace('0 / 200', '10 / 200') },
    ]) {
      const { page, state } = fixture({ ...mode, ...bad });
      const status = await checkAskell(page, true);
      assert.deepEqual(state.clicks, []);
      assert.doesNotMatch(JSON.stringify(status), /testo privato/);
    }
  }
});

test('Un iframe non disponibile non impedisce il controllo del canale e non autorizza il lurk', async () => {
  for (const mode of [{online:false}, {linked:false}, {draft2:'bozza'}, {failed:true}]) {
    const {page, state}=fixture(mode);
    page.mainFrame().$$ = async () => { throw Error('frame non disponibile'); };
    const status=await checkAskell(page,true);
    assert.equal(state.requests.length,1);
    assert.deepEqual(state.clicks,[]);
    if(mode.online===false) assert.equal(status.live,false);
    if(mode.failed) assert.equal(status.live,null);
  }
});

test('A lurk spento e senza attivazione Askell mette in pausa esclusivamente il video del proprio iframe Twitch', async () => {
  const { page } = fixture({linked:false});
  const paused = [];
  const evaluated = [];
  let active = 'false';
  function handle(name, url, matched) {
    const location = new URL(url);
    location.ancestorOrigins = ['https://askell.it'];
    const parent = {};
    return {
      ownerFrame: page.mainFrame,
      evaluate: (fn, input) => fnWithElement(fn, { src: url, matches: () => matched }, input),
      dispose() {},
      contentFrame: async () => ({
        url: () => url,
        evaluate: (fn, input) => {
          evaluated.push(name);
          return evaluate(fn, input, {
            location, window: { top: parent, parent },
            document: { querySelectorAll: () => [{ paused: false, pause: () => paused.push(name) }] },
          });
        },
      }),
    };
  }
  function fnWithElement(fn, element, input) {
    const document = { querySelectorAll: () => [{ getAttribute: () => active }] };
    return runInNewContext('(' + fn.toString() + ')(element,input)', { element, input, URL, document, location: new URL(allowed) });
  }
  const player = 'https://player.twitch.tv/?channel=askelll';
  page.mainFrame().$$ = async () => [handle('video', player, true), handle('altro', player, false),
    handle('canale diverso', 'https://player.twitch.tv/?channel=other', true),
    handle('dominio diverso', 'https://example.net/?channel=askelll', true)];
  await checkAskell(page);
  assert.deepEqual(paused, []);
  await checkAskell(page, true);
  assert.deepEqual(paused, ['video']);
  active = 'true';
  await checkAskell(page, true);
  assert.deepEqual(paused, ['video']);
  assert.deepEqual(evaluated, ['video']);
});

const playerURL='https://player.twitch.tv/?channel=askelll';
function withPlayer(changes={}) {
  const {page: source,state}=fixture({active:'true',health:'vivo',...changes});
  const page=embedded(source);
  const video={
    currentTime:30,paused:false,playbackRate:1,readyState:4,
    played:{length:1,start:()=>0,end:()=>video.currentTime},
    pause:()=>state.clicks.push('pause'),play:()=>state.clicks.push('play'),
  };
  const main=page.parentFrame();
  const parent={};
  const location=new URL(playerURL);
  location.ancestorOrigins=['https://askell.it','http://127.0.0.1:17841'];
  const performance={timeOrigin:1};
  const element={src:playerURL,matches:s=>s==='#live .player-video iframe[src]'};
  const frame={
    url:()=>playerURL,
    evaluate:(fn,input)=>evaluate(fn,input,{
      location,performance,window:{parent,top:main},
      document:{querySelectorAll:s=>s==='video'?[video]:[]},
    }),
  };
  const handle={
    ownerFrame: async()=>page,
    contentFrame: async()=>frame,
    evaluate:(fn,input)=>runInNewContext('('+fn.toString()+')(element,input)',{
      element,input,URL,location:new URL(state.href),
      document:{querySelectorAll:()=>[{getAttribute:()=>state.active}]},
    }),
    dispose(){},
  };
  page.$$=async selector=>selector==='#live .player-video iframe[src]'?[handle]:[];
  return {page,state,handle,frame,video,location,performance,element};
}

test('Il lurk attivo non richiede un video e non avvia il lettore',async()=>{
  for (const health of ['vivo','resa','bloccato']) {
    const {page,state}=withPlayer({health});
    let queries=0;
    page.$$=async()=>{queries++;return [];};
    for (const auto of [true,false]) {
      assert.deepEqual(await checkAskell(page,auto),{live:true,state:'Lurk attivo',error:null});
    }
    assert.equal(queries,0);
    assert.deepEqual(state.clicks,[]);
  }
});

test('Askell riconosce il video fermo segnalato dal sito anche con interruttore acceso e iframe rotto',async()=>{
  for (const changes of [
    {health:'resa'},{health:'bloccato'},
    {status:'Non riesco a far ripartire il video: ricarica la pagina.\nIn lurk da 1h 30m · 4 riavvii'},
    {status:'Il browser ha bloccato la riproduzione: premi play sul video.'},
  ]) {
    const {page,state}=fixture({active:'true',...changes});
    for (const auto of [true,false]) {
      assert.deepEqual(await checkAskell(page,auto,true),{
        live:true,state:'Lurk attivo · video bloccato',player:'blocked',error:null,
      });
    }
    assert.deepEqual(state.clicks,[]);
  }
  const hidden=fixture({active:'true',hiddenStatus:true,status:'Non riesco a far ripartire il video.'});
  assert.equal((await checkAskell(hidden.page,true,true)).player,'unknown');
});

test('Askell non mette in pausa il video all’avvio, durante il lurk o in presenza di richieste',async()=>{
  for (const [changes,expected] of [
    [{active:'false'},['start']],[{active:'false',...timeoutDialog},['restart']],
    [{notice:'Sei ancora qui?'},[]],[{health:'resa'},[]],[{},[]],
  ]) {
    const {page,state}=withPlayer(changes);
    const status=await checkAskell(page,true,true);
    if (changes.notice==='Sei ancora qui?') assert.equal(status.state,'Verifica la richiesta aperta su Askell');
    assert.deepEqual(state.clicks,expected);
  }
});

test('Askell misura il video fra due scansioni, rileva lo stallo e riconosce la ripresa reale',async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const {page,state,video}=withPlayer();
  const read=async(ms=60_000)=>{now+=ms;return (await checkAskell(page,true,true)).player;};
  assert.equal(await read(),'checking');
  assert.equal(await read(5_000),'checking');
  assert.equal(await read(),'blocked');
  video.currentTime+=59;
  assert.equal(await read(),'playing');
  video.paused=true;
  assert.equal(await read(),'unknown');
  video.paused=false;
  assert.equal(await read(),'unknown');
  video.error={message:'dati privati'};
  assert.equal(await read(),'blocked');
  video.error=null;
  state.online=false;
  assert.equal(await read(),undefined);
  state.online=true;
  assert.equal(await read(),'checking');
  assert.deepEqual(state.clicks,[]);
});

test('Askell non scambia salti, documenti o iframe ricreati per riproduzione',async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const {page,handle,frame,video,performance}=withPlayer();
  const read=async()=>{now+=60_000;video.currentTime+=60;return (await checkAskell(page,true,true)).player;};
  assert.equal(await read(),'checking');
  for (const attr of [{timeOrigin:2},{timeOrigin:3}]) {
    Object.assign(performance,attr);
    assert.equal(await read(),'unknown');
  }
  video.played.start=()=>video.currentTime-0.1;
  assert.equal(await read(),'unknown');
  video.played.start=()=>0;
  video.currentTime+=100;
  assert.equal(await read(),'unknown');
  handle.contentFrame=async()=>({...frame});
  assert.equal(await read(),'unknown');
  assert.equal(await read(),'unknown');
});

test('Askell ritrova il lettore nel DOM dopo il GC e riprende la misura senza usare i figli in cache', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { page, state, video, handle } = withPlayer();
  let cacheReads = 0, disposed = 0;
  page.childFrames = () => { cacheReads++; throw Error('Object has been collected to prevent unbounded heap growth'); };
  const query = page.$$;
  page.$$ = async selector => (await query(selector)).map(h => ({ ...h, dispose: async () => { disposed++; } }));
  const scan = async () => {
    now += 60_000;
    video.currentTime += 60;
    return (await checkAskell(page,false,true)).player;
  };
  const fresh = handle.contentFrame;
  handle.contentFrame = async () => { throw Error('Object has been collected to prevent unbounded heap growth'); };
  assert.equal(await scan(), 'unknown');
  handle.contentFrame = fresh;
  assert.equal(await scan(), 'unknown');
  assert.equal(await scan(), 'playing');
  assert.equal(cacheReads, 0);
  assert.equal(disposed, 3);
  assert.deepEqual(state.clicks, []);
});

test('Askell non legge né mette in pausa un lettore ambiguo, scollegato o di provenienza errata', async () => {
  for (const active of ['true', 'false']) {
    for (const change of [
      f => { f.handle.ownerFrame = async () => ({}); },
      f => { f.element.src = 'https://player.twitch.tv/?channel=altro'; },
      f => { f.frame.url = () => 'https://player.twitch.tv/?channel=altro'; },
      f => { f.frame.url = () => playerURL + '&channel=altro'; },
      f => { f.frame.url = () => 'https://example.net/?channel=askelll'; },
      f => { f.frame.isDetached = () => true; },
      f => { f.handle.contentFrame = async () => null; },
      f => { f.page.$$ = async () => [f.handle, { ...f.handle }]; },
    ]) {
      const f = withPlayer({ active, linked: false });
      let reads = 0, disposed = 0;
      f.frame.evaluate = async () => { reads++; };
      f.handle.dispose = async () => { disposed++; };
      change(f);
      const count = (await f.page.$$('#live .player-video iframe[src]')).length;
      const status = await checkAskell(f.page,true,true);
      assert.equal(status.live, true);
      assert.equal(status.player, active === 'true' ? 'unknown' : undefined);
      assert.equal(reads, 0);
      assert.equal(disposed, count);
      assert.deepEqual(f.state.clicks, []);
    }
  }
});

test('Askell scarta lettori ambigui, canali e origini errate, iframe inaccessibili e navigazioni',async()=>{
  for (const change of [
    f=>{f.element.src='https://player.twitch.tv/?channel=altro';},
    f=>{f.element.matches=()=>false;},
    f=>{f.handle.ownerFrame=async()=>({});},
    f=>{f.location.search='?channel=altro';},
    f=>{f.location.search='?channel=askelll&channel=altro';},
    f=>{f.location.ancestorOrigins[0]='https://example.net';},
    f=>{f.location.ancestorOrigins[1]='https://example.net';},
    f=>{f.page.$$=async()=>[f.handle,{...f.handle}];},
    f=>{f.frame.isDetached=()=>true;},
    f=>{f.frame.evaluate=()=>{throw Error('dettagli privati');};},
  ]) {
    const f=withPlayer();
    change(f);
    const result=await checkAskell(f.page,true,true);
    assert.deepEqual(result,{live:true,state:'Lurk attivo · video non verificabile',player:'unknown',error:null});
    assert.deepEqual(f.state.clicks,[]);
  }
});
