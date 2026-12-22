import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { checkAskell } from './askell.mjs';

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
    getAttribute: () => state.active, scrollIntoView: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }),
    contains: el => el === name, click: () => state.clicks.push(name),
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
      if (selector.startsWith('button[')) return state.noSwitch ? [] : [button];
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
    querySelectorAll: selector => [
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
    return { ok: state.ok, json: async () => ({ inOnda: state.online }) };
  };
  const main = {};
  const page = {
    url: () => state.href,
    async goto(url) { state.visits.push(url); state.href = url; },
    mainFrame: () => main, frames: () => [],
    evaluate: (fn, input) => evaluate(fn, input, { location, document, fetch }),
  };
  return { page, state };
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

test('Askell usa solo l’interruttore nativo spento e attende almeno 60 secondi prima di riprovare', async () => {
  const { page, state } = fixture();
  assert.equal((await checkAskell(page, true)).state, 'Attivazione richiesta');
  await checkAskell(page, true);
  assert.deepEqual(state.clicks, ['start']);
  const active = fixture({ active: 'true' });
  assert.equal((await checkAskell(active.page, true)).state, 'Lurk attivo · video non verificabile');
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

test('Askell riconosce la finestra di lurk già spento anche fuori dal pannello e nel frame di Ivan', async () => {
  for (const outside of [true, false]) {
    const {page, state}=fixture({...timeoutDialog, outside, hint2:'', noSwitch:outside});
    if (outside) {
      delete page.mainFrame;
      delete page.frames;
      page.childFrames = () => [];
    }
    assert.equal((await checkAskell(page, false)).state, 'In diretta · sola osservazione');
    assert.deepEqual(state.clicks, []);
    assert.equal((await checkAskell(page, true)).state, 'Riattivazione richiesta');
    assert.equal((await checkAskell(page, true)).state, 'In attesa della conferma del sito');
    assert.deepEqual(state.clicks, ['restart']);
    Object.assign(state,{active:'true', noSwitch:false, notice:'', retry:''});
    assert.equal((await checkAskell(page, true)).state, 'Lurk attivo · video non verificabile');
    assert.deepEqual(state.clicks, ['restart']);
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
  assert.equal((await checkAskell(page,true)).state,'Lurk attivo · video non verificabile');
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
    page.frames=()=>[{parentFrame:page.mainFrame, url:()=>'', frameElement:()=>{throw Error()}}];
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
  let active = 'false';
  function frame(name, url, matched) {
    const location = new URL(url);
    location.ancestorOrigins = ['https://askell.it'];
    const parent = {};
    return {
      url: () => url, parentFrame: page.mainFrame,
      async frameElement() {
        return {
          evaluate: (fn, input) => fnWithElement(fn, { src: url, matches: () => matched }, input),
          dispose() {},
        };
      },
      evaluate: (fn, input) => evaluate(fn, input, {
        location, window: { top: parent, parent },
        document: { querySelectorAll: () => [{ paused: false, pause: () => paused.push(name) }] },
      }),
    };
  }
  function fnWithElement(fn, element, input) {
    const document = { querySelectorAll: () => [{ getAttribute: () => active }] };
    return runInNewContext('(' + fn.toString() + ')(element,input)', { element, input, URL, document, location: new URL(allowed) });
  }
  const player = 'https://player.twitch.tv/?channel=askelll';
  page.frames = () => [frame('video', player, true), frame('altro', player, false),
    frame('canale diverso', 'https://player.twitch.tv/?channel=other', true),
    frame('dominio diverso', 'https://example.net/?channel=askelll', true)];
  await checkAskell(page);
  assert.deepEqual(paused, []);
  await checkAskell(page, true);
  assert.deepEqual(paused, ['video']);
  active = 'true';
  await checkAskell(page, true);
  assert.deepEqual(paused, ['video']);
});

const playerURL='https://player.twitch.tv/?channel=askelll';
function withPlayer(changes={}) {
  const {page,state}=fixture({active:'true',health:'vivo',...changes});
  const video={
    currentTime:30,paused:false,playbackRate:1,readyState:4,
    played:{length:1,start:()=>0,end:()=>video.currentTime},
    pause:()=>state.clicks.push('pause'),play:()=>state.clicks.push('play'),
  };
  const main=page.mainFrame();
  const parent={};
  const location=new URL(playerURL);
  location.ancestorOrigins=['https://askell.it','http://127.0.0.1:17841'];
  const performance={timeOrigin:1};
  const element={src:playerURL,matches:s=>s==='#live .player-video iframe[src]'};
  const frame={
    url:()=>playerURL,parentFrame:()=>page,
    async frameElement() {
      return {
        evaluate:(fn,input)=>runInNewContext('('+fn.toString()+')(element,input)',{
          element,input,URL,location:new URL(state.href),
        }),
        dispose(){},
      };
    },
    evaluate:(fn,input)=>evaluate(fn,input,{
      location,performance,window:{parent,top:main},
      document:{querySelectorAll:s=>s==='video'?[video]:[]},
    }),
  };
  delete page.mainFrame;
  delete page.frames;
  page.childFrames=()=>[frame];
  return {page,state,frame,video,location,performance,element};
}

test('Askell riconosce il video fermo segnalato dal sito anche con interruttore acceso e iframe rotto',async()=>{
  for (const changes of [
    {health:'resa'},{health:'bloccato'},
    {status:'Non riesco a far ripartire il video: ricarica la pagina.\nIn lurk da 1h 30m · 4 riavvii'},
    {status:'Il browser ha bloccato la riproduzione: premi play sul video.'},
  ]) {
    const {page,state}=fixture({active:'true',...changes});
    for (const auto of [true,false]) {
      assert.deepEqual(await checkAskell(page,auto),{
        live:true,state:'Lurk attivo · video bloccato',player:'blocked',error:null,
      });
    }
    assert.deepEqual(state.clicks,[]);
  }
  const hidden=fixture({active:'true',hiddenStatus:true,status:'Non riesco a far ripartire il video.'});
  assert.equal((await checkAskell(hidden.page,true)).player,'unknown');
});

test('Askell non mette in pausa il video all’avvio, durante il lurk o in presenza di richieste',async()=>{
  for (const [changes,expected] of [
    [{active:'false'},['start']],[{active:'false',...timeoutDialog},['restart']],
    [{notice:'Sei ancora qui?'},[]],[{health:'resa'},[]],[{},[]],
  ]) {
    const {page,state}=withPlayer(changes);
    const status=await checkAskell(page,true);
    if (changes.notice==='Sei ancora qui?') assert.equal(status.state,'Verifica la richiesta aperta su Askell');
    assert.deepEqual(state.clicks,expected);
  }
});

test('Askell misura il video fra due scansioni, rileva lo stallo e riconosce la ripresa reale',async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const {page,state,video}=withPlayer();
  const read=async(ms=60_000)=>{now+=ms;return (await checkAskell(page,true)).player;};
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
  const {page,frame,video,performance}=withPlayer();
  const read=async()=>{now+=60_000;video.currentTime+=60;return (await checkAskell(page,true)).player;};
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
  page.childFrames=()=>[{...frame}];
  assert.equal(await read(),'unknown');
  assert.equal(await read(),'unknown');
});

test('Askell scarta lettori ambigui, canali e origini errate, iframe inaccessibili e navigazioni',async()=>{
  for (const change of [
    f=>{f.element.src='https://player.twitch.tv/?channel=altro';},
    f=>{f.element.matches=()=>false;},
    f=>{f.frame.parentFrame=()=>({});},
    f=>{f.location.search='?channel=altro';},
    f=>{f.location.search='?channel=askelll&channel=altro';},
    f=>{f.location.ancestorOrigins[0]='https://example.net';},
    f=>{f.location.ancestorOrigins[1]='https://example.net';},
    f=>{f.page.childFrames=()=>[f.frame,f.frame];},
    f=>{f.frame.isDetached=()=>true;},
    f=>{f.frame.evaluate=()=>{throw Error('dettagli privati');};},
  ]) {
    const f=withPlayer();
    change(f);
    const result=await checkAskell(f.page,true);
    assert.deepEqual(result,{live:true,state:'Lurk attivo · video non verificabile',player:'unknown',error:null});
    assert.deepEqual(f.state.clicks,[]);
  }
});
