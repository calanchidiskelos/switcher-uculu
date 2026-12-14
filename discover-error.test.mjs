import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {Players} from './browser.mjs';
import {makeSlot} from './core.mjs';

const it='È stato rilevato un proxy o un unblocker.\r\nMentre è in uso un proxy o un unblocker, questo contenuto premium non sarà disponibile.\r\n(Errore #3)';
const en='A proxy or unblocker was detected.\nThis premium content is not available while using a proxy or unblocker.\n(Error #3)';
const blocked='Errore Twitch #3';

// Solo oggetti in memoria. Nessun comando per aprire o ricaricare una pagina.
function fixture({text=it,platform='twitch',source='open',gate=false,hidden=false,video=false}={}) {
  const players=new Players(), slot=makeSlot({id:'uno',platform,points:false});
  Object.assign(slot.status,{target:'canale',source});
  const url=platform==='twitch'?'https://www.twitch.tv/canale':'https://kick.com/canale';
  const media={currentTime:100,playbackRate:1,readyState:4,paused:false,seeking:false,
    played:{length:1,start:()=>0,end:()=>media.currentTime}};
  const element={getClientRects:()=>[1],closest:()=>null,getAttribute:()=>null,checkVisibility:()=>true};
  const player={...element,innerText:text,textContent:text,getClientRects:()=>hidden?[]:[1],
    querySelector:s=>s==='video'&&video?media:null};
  const nodes={
    [platform==='twitch'?'[data-a-target="video-player"]':'#injected-channel-player']:player,
    '[data-a-target="content-classification-gate-overlay-start-watching-button"]':gate?element:null,
  };
  const document={querySelector:s=>nodes[s]??null};
  players.pages.set('uno',{
    url:()=>url,isClosed:()=>false,
    evaluate:(fn,params)=>runInNewContext('('+fn.toString()+')(params)',{
      document,params,location:new URL(url),performance:{timeOrigin:1},Date,
    }),
  });
  return {media,slot,inspect:()=>players.inspect(slot)};
}

function clock(t) {
  let now=Date.UTC(2026,11,14);
  t.mock.method(Date,'now',()=>now);
  return ()=>{now+=10_000;};
}

test('Discover casuale riconosce l’errore Twitch 3 italiano e inglese con video assente o fermo',async t=>{
  const tick=clock(t);
  for(const text of [it,en]) for(const video of [false,true]) {
    const f=fixture({text,video});
    await f.inspect();
    tick();
    assert.equal(await f.inspect(),blocked);
    assert.equal(f.slot.status.playback,undefined);
  }
});

test('Un video che avanza resta in riproduzione anche se il testo di errore è ancora visibile',async t=>{
  const tick=clock(t), f=fixture({video:true});
  assert.notEqual(await f.inspect(),blocked);
  tick();
  f.media.currentTime+=10;
  assert.equal(await f.inspect(),'In riproduzione');
  assert.equal(f.slot.status.playback.seconds,10);
});

test('La richiesta di conferma sul contenuto mantiene la precedenza sull’errore Twitch 3',async t=>{
  const tick=clock(t), f=fixture({gate:true});
  for(let i=0;i<3;i++) {
    assert.notEqual(await f.inspect(),blocked);
    tick();
  }
  assert.equal(await f.inspect(),'Conferma richiesta nel browser');
});

test('Nessun errore 3 per codici diversi, testo nascosto, altre origini o Kick',async t=>{
  const tick=clock(t);
  for(const opts of [{text:it.replace('#3','#3000')},{text:en.replace('#3','#30')},
    {text:'(Errore #3)'},{hidden:true},{source:'priority'},{source:'shared'},{source:'fallback'},
    {platform:'kick'}]) {
    const f=fixture(opts);
    assert.notEqual(await f.inspect(),blocked);
    tick();
    const state=await f.inspect();
    assert.notEqual(state,blocked);
    if(opts.platform==='kick') assert.equal(state,'Player in attesa');
  }
});
