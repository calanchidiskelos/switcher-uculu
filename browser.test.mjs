import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {channelAt,watchdog,Players} from './browser.mjs';
import {select,makeSlot} from './core.mjs';
test('Twitch e Kick non gestiscono schede sul dominio sbagliato o inventario',()=>{
  assert.equal(channelAt('twitch','https://www.twitch.tv/drops/inventory'),null);
  assert.equal(channelAt('kick','https://www.twitch.tv/demo_tv'),null);
  assert.equal(channelAt('kick','https://kick.com/demo_tv'),'demo_tv');
  assert.equal(channelAt('twitch','https://www.twitch.tv/Demo_TV?referrer=raid'),'demo_tv');
});
test('Nessuna ripetizione fra due liste Twitch',async()=>{
  const slot=makeSlot({channels:['one','two'],platform:'twitch',fallback:null});
  const result=await select(slot,{live:async()=>new Set(['one','two'])},100,Math.random,new Set(['one']));
  assert.equal(result.target,'two');
});
test('Ripristino limitato, con rispetto della pausa',()=>{
  const h={};
  const frozen={time:1,check:true};
  assert.equal(watchdog(h,frozen,0),false);
  assert.equal(watchdog(h,frozen,61000),true);
  assert.equal(watchdog(h,frozen,122000),true);
  assert.equal(watchdog(h,frozen,183000),true);
  assert.equal(watchdog(h,frozen,244000),false);
  assert.equal(watchdog(h,{state:'Pausa'},1200000),false);
  assert.equal(watchdog(h,{time:2,check:true},1261000),false);
});

// Schede e riproduttori solo in memoria. I campioni vengono elaborati dalla
// stessa funzione che Playwright esegue nella pagina, senza avviare un browser.
function fixture(players,platform='twitch',id='uno') {
  const slot=makeSlot({id,platform,points:false});
  slot.status.target='canale';
  const state={origin:1,start:0,url:'https://'+(platform==='twitch'?'www.twitch.tv':'kick.com')+'/canale'};
  const video={currentTime:100,playbackRate:1,readyState:4,paused:false,seeking:false,
    played:{length:1,start:()=>state.start,end:()=>video.currentTime}};
  state.video=video;
  const player={querySelector:s=>s==='video'?state.video:null,querySelectorAll:()=>state.videos||[state.video]};
  const document={querySelector:s=>s===(platform==='twitch'?'[data-a-target="video-player"]':'#injected-channel-player')?player:null,
    querySelectorAll:()=>state.confirm?[{getClientRects:()=>[{}],closest:()=>null}]:[]};
  const page={
    url:()=>state.url,isClosed:()=>!!state.closed,
    async evaluate(fn,params) {
      if(state.error) throw Error('Verifica non disponibile');
      if(params.retry) state.beforeRetry?.();
      return runInNewContext('('+fn.toString()+')(params)',{
        params,document,location:new URL(state.url),performance:{timeOrigin:state.origin},crypto:globalThis.crypto,
      });
    },
    async reload() { state.origin++; },
  };
  players.pages.set(id,page);
  return {state,video,slot,page,inspect:()=>players.inspect(slot)};
}

function clock(t) {
  let now=Date.UTC(2026,11,13,10);
  t.mock.method(Date,'now',()=>now);
  return (seconds=10)=>{now+=seconds*1000;};
}

function paused(players,platform='kick') {
  const item=fixture(players,platform);
  const {video,page,state,inspect}=item;
  Object.assign(players,{phase:'linked',panelOnly:true,panel:{owned:new Map([[page,'origine']])}});
  state.plays=0;
  video.paused=true;
  video.play=async()=>{state.plays++;};
  const poll=async (advance,n)=>{
    let status;
    for(let i=0;i<n;i++) {advance();status=await inspect();}
    return status;
  };
  return {...item,poll};
}

test('Kick in Solo pannello riparte dopo 60 secondi e attende due misure reali del video',async t=>{
  const advance=clock(t), {video,state,slot,inspect,poll}=paused(new Players());
  video.play=async()=>{state.plays++;video.paused=false;};
  assert.equal(await inspect(),'In pausa');
  await poll(advance,5);
  advance(9);
  assert.equal(await inspect(),'In pausa');
  assert.equal(state.plays,0);
  advance(1);
  assert.equal(await inspect(),'Ripresa Kick richiesta');
  assert.equal(state.plays,1);
  assert.equal(slot.status.playback,undefined);
  assert.equal(await poll(advance,1),'Verifica riproduzione');
  video.currentTime+=10;
  assert.equal(await poll(advance,1),'In riproduzione');
  assert.equal(slot.status.playback.seconds,10);
  assert.equal(state.origin,1);
});

test('Una pausa di Kick persistente usa il budget del watchdog e non ricarica in ciclo',async t=>{
  const advance=clock(t), {video,state,inspect,poll}=paused(new Players());
  video.play=async()=>{state.plays++;throw Error('Riproduzione rifiutata');};
  await inspect();
  assert.equal(await poll(advance,6),'Ripresa Kick richiesta');
  assert.equal(await poll(advance,5),'In pausa');
  assert.equal(await poll(advance,1),'Player ricaricato');
  assert.equal(state.origin,2);
  assert.equal(await poll(advance,7),'Ripresa Kick richiesta');
  assert.equal(await poll(advance,6),'Player bloccato, limite tentativi');
  assert.equal(await poll(advance,3),'Player bloccato, limite tentativi');
  assert.equal(state.plays,2);
  assert.equal(state.origin,2);
});

test('La pausa resta manuale su Twitch, nelle schede visibili e nelle pagine non gestite',async t=>{
  const advance=clock(t);
  for(const [platform,setup] of [
    ['twitch',()=>{}],['kick',p=>{p.panelOnly=false;}],['kick',p=>p.panel.owned.clear()],
  ]) {
    const players=new Players(), {state,inspect,poll}=paused(players,platform);
    setup(players);
    await inspect();
    assert.equal(await poll(advance,8),'In pausa');
    assert.equal(state.plays,0);
    assert.equal(state.origin,1);
  }
});

test('La pausa richiede lo stesso video fermo, senza errori o intervalli lunghi',async t=>{
  const advance=clock(t);
  for(const change of [
    ({video})=>{video.currentTime++;},
    ({state})=>{state.origin++;},
    ({state,video})=>{state.video={...video};},
    ({video})=>{video.currentSrc='blob:https://kick.com/altro';},
    ({video})=>{video.seeking=true;},
    ({state,video})=>{state.videos=[video,{}];},
    ({state})=>{state.confirm=true;},
    ({state,slot})=>{state.url='https://kick.com/secondo';slot.status.target='secondo';},
    async ({state,inspect})=>{state.error=true;await assert.rejects(inspect());state.error=false;},
    ()=>advance(20)
  ]) {
    const item=paused(new Players());
    await item.inspect();
    await item.poll(advance,5);
    await change(item);
    await item.poll(advance,1);
    assert.equal(item.state.plays,0);
  }
});

test('Prima di ripartire Kick ricontrolla canale, lettore e conferme senza fare clic',async t=>{
  const advance=clock(t);
  for(const change of [
    state=>{state.url='https://kick.com/secondo';},
    state=>{state.url='https://example.net/canale';},
    state=>{state.origin++;},
    state=>{state.video={...state.video};},
    state=>{state.video.currentTime++;},
    state=>{state.video.played={length:0};},
    state=>{state.confirm=true;},
  ]) {
    const {state,inspect,poll}=paused(new Players());
    await inspect();
    state.beforeRetry=()=>change(state);
    const result=await poll(advance,6);
    assert.notEqual(result,'Ripresa Kick richiesta');
    assert.equal(state.plays,0);
  }
  const {state,inspect,poll}=paused(new Players());
  await inspect();
  assert.equal(await poll(advance,6),'Ripresa Kick richiesta');
  state.beforeRetry=()=>{state.confirm=true;};
  assert.equal(await poll(advance,6),'Conferma richiesta nel browser');
  assert.equal(state.origin,1);
});

test('Due video Twitch e un video Kick misurano il proprio avanzamento indipendentemente',async t=>{
  const advance=clock(t), players=new Players();
  players.phase='linked';
  const slots=[fixture(players),fixture(players,'twitch','due'),fixture(players,'kick','tre')];
  for(const sample of slots) {
    assert.equal(await sample.inspect(),'Verifica riproduzione');
    assert.equal(sample.slot.status.playback,undefined);
  }
  advance();
  for(const [i,sample] of slots.entries()) {
    sample.video.currentTime+=10-i;
    assert.equal(await sample.inspect(),'In riproduzione');
    assert.deepEqual(sample.slot.status.playback,{seconds:10-i,checkedAt:new Date(Date.now()).toISOString()});
  }
  advance();
  slots[0].video.currentTime+=10;
  assert.equal(await slots[0].inspect(),'In riproduzione');
  assert.equal(slots[0].slot.status.playback.seconds,20);
  assert.equal(await slots[1].inspect(),'Verifica riproduzione');
  assert.equal(slots[1].slot.status.playback,undefined);
  assert.equal(slots[2].slot.status.playback.seconds,8);
});

test('Seek, stalli, caricamenti e variazioni del documento interrompono il conteggio',async t=>{
  const advance=clock(t);
  for(const change of [
    ({video})=>{video.readyState=2;},
    ({video})=>{video.paused=true;},
    ({video})=>{video.seeking=true;},
    ({video})=>{video.currentTime+=3600;},
    ({video})=>{video.currentTime=1;},
    ({video})=>{video.currentTime=110;},
    ({video})=>{video.played.length=0;},
    ({state})=>{state.start=117;},
    ({state})=>{state.origin++;},
    ({state})=>{state.url='https://www.twitch.tv/altro';},
    ({state})=>{state.closed=true;},
    ({slot})=>{slot.status.target=null;},
    ({slot})=>{slot.status.error='Errore';},
    ()=>advance(30),
  ]) {
    const sample=fixture(new Players());
    await sample.inspect();
    advance();
    sample.video.currentTime=110;
    await sample.inspect();
    assert.equal(sample.slot.status.playback.seconds,10);
    advance();
    sample.video.currentTime=120;
    change(sample);
    assert.notEqual(await sample.inspect(),'In riproduzione');
    assert.equal(sample.slot.status.playback,undefined);
  }
});

test('Dopo un blocco o un errore il conteggio riparte da una nuova coppia di rilevazioni',async t=>{
  const advance=clock(t);
  const {video,slot,state,inspect}=fixture(new Players());
  await inspect();
  advance();
  video.currentTime+=10;
  await inspect();
  advance(60);
  assert.equal(await inspect(),'Player ricaricato');
  assert.equal(slot.status.playback,undefined);
  advance();
  video.currentTime+=10;
  assert.equal(await inspect(),'Verifica riproduzione');
  advance();
  video.currentTime+=10;
  await inspect();
  assert.equal(slot.status.playback.seconds,10);
  state.error=true;
  await assert.rejects(inspect());
  assert.equal(slot.status.playback,undefined);
  state.error=false;
  advance();
  video.currentTime+=10;
  assert.equal(await inspect(),'Verifica riproduzione');
});

test('Nessuna durata ereditata da un’altra scheda, da un canale diverso o dopo lo scollegamento',async t=>{
  const advance=clock(t), players=new Players();
  players.phase='linked';
  const {video,slot,state,page,inspect}=fixture(players);
  await inspect();
  advance();
  video.currentTime+=10;
  await inspect();
  assert.equal(slot.status.playback.seconds,10);
  advance();
  video.currentTime+=10;
  players.pages.set(slot.spec.id,{...page});
  assert.equal(await inspect(),'Verifica riproduzione');
  advance();
  state.url='https://www.twitch.tv/altro';
  slot.status.target='altro';
  video.currentTime+=10;
  assert.equal(await inspect(),'Verifica riproduzione');
  advance();
  video.currentTime+=10;
  await inspect();
  assert.equal(slot.status.playback.seconds,10);
  players.phase='disconnected';
  assert.equal(await inspect(),'Sessione non collegata');
  assert.equal(slot.status.playback,undefined);
  assert.equal(players.health.has(slot.spec.id),false);
});

test('La risposta tardiva di una scheda sostituita non pubblica una durata',async t=>{
  const advance=clock(t), players=new Players();
  const {video,slot,page,inspect}=fixture(players);
  await inspect();
  advance();
  video.currentTime+=10;
  const pending=inspect();
  players.pages.set(slot.spec.id,{...page});
  await pending;
  assert.equal(slot.status.playback,undefined);
});
