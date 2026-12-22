import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {Players} from './browser.mjs';
import {makeSlot} from './core.mjs';

const channel='https://www.twitch.tv/canale';
const warning='Conferma richiesta nel browser';

// Riproduce soltanto la parte visibile del documento, senza una sessione reale.
function fixture({labels=[],gate=false,playing=true,location=channel}={}) {
  const players=new Players(), clicks=[];
  const slot=makeSlot({id:'uno',platform:'twitch',points:false});
  slot.status.target='canale';
  const element=(label='')=>({
    innerText:label,textContent:label,dataset:{},disabled:false,
    closest:()=>null,getClientRects:()=>[1],getAttribute:()=>null,
    click:()=>clicks.push(label),
  });
  const buttons=labels.map(label=>element(label));
  const banner={...element(),querySelectorAll:s=>s==='button'?buttons:[]};
  const video={currentTime:100,playbackRate:1,readyState:4,paused:false,seeking:false,
    played:{length:1,start:()=>0,end:()=>video.currentTime}};
  const nodes={
    '[data-a-target="video-player"]':{querySelector:s=>s==='video'&&playing?video:null},
    '[data-a-target="consent-banner"]':labels.length?banner:null,
    '[data-a-target="content-classification-gate-overlay-start-watching-button"]':gate?element('Guarda'):null,
  };
  const document={querySelector:s=>nodes[s]??null};
  players.pages.set('uno',{
    url:()=>channel,isClosed:()=>false,
    evaluate:(fn,params)=>runInNewContext('('+fn.toString()+')(params)',{
      document,params,location:new URL(location),performance:{timeOrigin:1},Date,
    }),
  });
  return {buttons,clicks,video,inspect:()=>players.inspect(slot)};
}

function clock(t) {
  let now=Date.UTC(2026,11,13);
  t.mock.method(Date,'now',()=>now);
  return ()=>{now+=10_000;};
}

test('Twitch rifiuta i cookie una sola volta e continua a misurare il video',async t=>{
  const tick=clock(t);
  for(const label of ['Rifiuta','Reject']) {
    const f=fixture({labels:['Accetta',label,'Personalizza']});
    await f.inspect();
    assert.deepEqual(f.clicks,[label]);
    tick();
    f.video.currentTime+=10;
    assert.equal(await f.inspect(),'In riproduzione');
    assert.deepEqual(f.clicks,[label]);
  }
});

test('Il banner non autorizza accettazione, etichette simili o scelte ambigue',async()=>{
  for(const labels of [['Accetta','Personalizza'],['Accept','Reject all'],['Rifiuta','Reject'],['Rifiuta','Rifiuta']]) {
    const f=fixture({labels});
    await f.inspect();
    assert.deepEqual(f.clicks,[]);
  }
  for(const props of [{disabled:true},{getClientRects:()=>[]},{checkVisibility:()=>false},
      {getAttribute:key=>key==='aria-disabled'?'true':null},
      {getAttribute:key=>key==='data-a-target'?'consent-banner-accept':null},
      {getAttribute:key=>key==='aria-label'?'Accetta':null}]) {
    const f=fixture({labels:['Rifiuta']});
    Object.assign(f.buttons[0],props);
    await f.inspect();
    assert.deepEqual(f.clicks,[]);
  }
});

test('Un cambio di dominio o di canale prima della lettura impedisce il clic',async()=>{
  for(const location of ['https://www.twitch.tv.example.org/canale','https://www.twitch.tv/altro']) {
    const f=fixture({labels:['Reject'],location});
    await f.inspect();
    assert.deepEqual(f.clicks,[]);
  }
});

test('Un avviso sui contenuti senza video richiede conferma dopo 30 secondi senza clic',async t=>{
  const tick=clock(t), f=fixture({gate:true,playing:false});
  for(let i=0;i<3;i++) {
    assert.notEqual(await f.inspect(),warning);
    tick();
  }
  assert.equal(await f.inspect(),warning);
  assert.deepEqual(f.clicks,[]);
});

test('Un avviso sui contenuti non blocca un video che avanza e non viene cliccato',async t=>{
  const tick=clock(t), f=fixture({gate:true});
  for(let i=0;i<5;i++) {
    const state=await f.inspect();
    assert.notEqual(state,warning);
    if(i) assert.equal(state,'In riproduzione');
    tick();
    f.video.currentTime+=10;
  }
  assert.deepEqual(f.clicks,[]);
});

test('Un video che avanza con intervalli played incompleti non fa escludere il canale',async t=>{
  const tick=clock(t), f=fixture({gate:true});
  f.video.played.length=0;
  for(let i=0;i<5;i++) {
    f.video.currentTime+=10;
    assert.notEqual(await f.inspect(),warning);
    tick();
  }
  for(let i=1;i<=3;i++) {
    assert.equal((await f.inspect())===warning,i===3);
    tick();
  }
  assert.deepEqual(f.clicks,[]);
});

test('La conferma non sopravvive al recupero del video né a un intervallo di osservazione mancante',async t=>{
  const tick=clock(t), f=fixture({gate:true,labels:['Personalizza','Rifiuta']});
  await f.inspect();
  for(let n=0;n<3;n++) tick();
  assert.notEqual(await f.inspect(),warning);
  for(let n=0;n<3;n++) {
    tick();
    assert.equal((await f.inspect())===warning,n===2);
  }
  tick();
  f.video.currentTime+=10;
  assert.equal(await f.inspect(),'In riproduzione');
  tick();
  assert.notEqual(await f.inspect(),warning);
  assert.deepEqual(f.clicks,['Rifiuta']);
});
