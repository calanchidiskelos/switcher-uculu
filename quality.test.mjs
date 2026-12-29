import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {chooseHeight,checkQuality,setQuality} from './quality.mjs';
import {Players} from './browser.mjs';
import {makeSlot} from './core.mjs';

test('sceglie sempre la risoluzione video minima valida',()=>{
  assert.equal(chooseHeight([1080,720,480,360,160]),160);
  assert.equal(chooseHeight([160,480,144,240]),144);
  assert.equal(chooseHeight([0,240,360,720]),240);
  assert.equal(chooseHeight([720,1080,480]),480);
  assert.equal(chooseHeight([1080]),1080);
  assert.equal(chooseHeight([0,NaN,null,'360',-1,9000]),null);
});

// Menu simulati con gli stessi ruoli, etichette e schermate intermedie dei lettori.
function fixture(platform,opts={}) {
  const twitch=platform==='twitch', params={platform,name:'canale',epoch:42,measured:1080};
  const s={url:(twitch?'https://www.twitch.tv/':'https://kick.com/')+'canale',stage:0,clicks:[],...opts};
  const el=(innerText='',attrs={},click=()=>{})=>({
    innerText,click,contains:()=>false,closest:()=>null,getClientRects:()=>[1],
    getAttribute:key=>attrs[key]??null,querySelector:()=>null,querySelectorAll:()=>[],
  });
  const gear=el('',twitch?{'data-a-target':'player-settings-button'}:{},()=>{
    s.clicks.push(s.stage?'chiudi':'apri');s.stage=s.stage?0:1;
  });
  gear.querySelector=q=>q.startsWith('svg')?el('',{'data-ds-icon':'Settings'}):null;
  const item=el('Qualità\n'+(s.value||'Auto'),{'data-a-target':'player-settings-menu-item-quality'},()=>{
    s.clicks.push('qualità');s.stage=2;
  });
  const settings=el('Impostazioni'), header=el('Qualità video');
  const activeHeader=()=>s.noHeader?null:s.stage===2?header:s.stage===1?settings:null;
  const rows=(s.labels||['Auto',twitch?'864p60 (Fonte)':'1080p60','720p60','480p','360p','160p']).map(label=>{
    const change=()=>{s.clicks.push(label); if(s.dismiss)s.stage=0;};
    const row=el(label,{role:twitch?'menuitemradio':'button'},change);
    if(twitch)row.querySelector=q=>q.startsWith('input')?{click:change,checked:s.active===label,getAttribute:()=>null,getClientRects:()=>[]}:null;
    return row;
  });
  const menu=el('',{role:'menu'});
  menu.contains=e=>!!e&&e===activeHeader();
  menu.querySelector=q=>{
    if(q==='#active-settings-menu-header')return activeHeader();
    if(s.unrelated)return null;
    if(s.stage===1&&q.includes('menu-item-quality'))return item;
    if(s.stage===2&&q.includes('menuitemradio'))return rows[0];
    return null;
  };
  const actions=()=>s.unrelated?[]:s.stage===1?[item]:s.stage===2?rows:[];
  menu.querySelectorAll=()=>actions();
  const video={currentTime:1,videoHeight:1080,playbackRate:1,readyState:4,
    played:{length:1,start:()=>0,end:()=>video.currentTime}};
  const player=el();
  const root=el('',{id:'root'}),other=el('',{'aria-hidden':'true'});
  const rootHidden=()=>twitch&&s.portal&&s.stage!==0;
  root.contains=e=>e===player||e===gear||(e===menu&&s.inside);
  for(const node of [player,gear,menu,item,...rows]){
    node.closest=q=>{
      if(!q.includes('aria-hidden')||!s.stage)return null;
      if((s.hidePlayer&&node===player)||(s.hideMenu&&node===menu)||s.hideRow===node.innerText)return other;
      return rootHidden()&&root.contains(node)?root:null;
    };
  }
  Object.defineProperty(player,'innerText',{get:()=>s.stage?'Qualità '+actions().map(e=>e.innerText).join(' '):'LIVE'});
  player.getBoundingClientRect=()=>({left:0,top:0,width:900,height:500});
  player.querySelector=q=>q==='video'?video:null;
  player.querySelectorAll=q=>{
    if(q.includes('data-testid="mature"'))return s.gate?[el()]:[];
    if(q==='button,[role="button"]')return s.duplicate?[gear,gear]:[gear];
    if(q==='div,span')return s.plain?actions():[];
    return twitch||s.plain?[]:actions();
  };
  const document={
    querySelector(q){
      if(q==='#root[aria-hidden="true"]')return rootHidden()?root:null;
      if(q.includes('active-settings-menu-header'))return activeHeader();
      if(q==='[data-a-target="video-player"]'||q==='#injected-channel-player')return player;
      return null;
    },
    querySelectorAll(q){
      if(q.includes('dialog'))return s.modal?[el()]:[];
      if(!twitch||!s.stage)return [];
      return s.overlay?[menu,el('',{role:'menu'})]:[menu];
    },
  };
  const page={url:()=>s.url,isClosed:()=>false,mouse:{move:async()=>{}},
    evaluate:(fn,input)=>runInNewContext('('+fn.toString()+')(input)',{
      document,location:new URL(s.url),performance:{timeOrigin:s.epoch??42},input,
    }),
  };
  const run=()=>setQuality(page,params,()=>!s.lost,async()=>s.onwait?.());
  return {page,params,s,run,video};
}

test('Twitch apre il menu fuori dalla radice nascosta, seleziona il minimo e lo chiude',async()=>{
  const {s,run}=fixture('twitch',{portal:true});
  const result=await run();
  assert.equal(result.code,'selected');
  assert.equal(result.height,160);
  assert.deepEqual(s.clicks,['apri','qualità','160p','chiudi']);
  assert.equal(s.stage,0);
});
test('Twitch ignora un menu già aperto, sovrapposto, estraneo o nascosto',async()=>{
  for(const change of [{stage:1},{stage:2},{overlay:true},{noHeader:true},{unrelated:true},{hideMenu:true},{inside:true}]){
    const {s,run}=fixture('twitch',{portal:true,...change});
    await run();
    assert.deepEqual(s.clicks,change.stage?[]:['apri'],JSON.stringify(change));
  }
});
test('Twitch verifica di nuovo il menu prima di scegliere la risoluzione',async()=>{
  const {s,run}=fixture('twitch',{portal:true});
  s.onwait=()=>{if(s.stage===2)s.overlay=true;};
  await run();
  assert.deepEqual(s.clicks,['apri','qualità']);
});
test('Twitch rispetta gli altri antenati aria-hidden del lettore e delle opzioni',async()=>{
  const blocked=fixture('twitch',{portal:true,hidePlayer:true});
  await blocked.run();
  assert.deepEqual(blocked.s.clicks,['apri']);
  const {s,run}=fixture('twitch',{portal:true,hideRow:'160p'});
  assert.equal((await run()).height,360);
  assert.deepEqual(s.clicks,['apri','qualità','360p','chiudi']);
});

for(const platform of ['twitch','kick']) {
  test(platform+' seleziona la riga 160p, chiude solo il proprio menu',async()=>{
    for(const dismiss of [true,false]){
      const {s,run}=fixture(platform,{dismiss,value:'1080p60'});
      const result=await run();
      assert.equal(result.height,160);
      assert.deepEqual(s.clicks,['apri','qualità','160p',...dismiss?[]:['chiudi']]);
    }
  });
  test(platform+' segue le opzioni effettive anche se il minimo è diverso da 160p',async()=>{
    for (const height of [144,240,480]){
      const {s,run}=fixture(platform,{labels:['Auto','Solo audio',height+'p','720p60','1080p60 (Fonte)']});
      assert.equal((await run()).height,height);
      assert.deepEqual(s.clicks,['apri','qualità',height+'p','chiudi']);
    }
  });
  test(platform+' non agisce sugli altri siti, su avvisi, pause, menu manuali o comandi dubbi',async()=>{
    for(const change of [{url:'https://example.net/canale'},{url:'https://kick.com/unaltro'},
      {modal:true},{gate:true},{stage:2},{duplicate:true},{epoch:45},{paused:true}]){
      const f=fixture(platform,change);
      f.video.paused=!!change.paused;
      await f.run();
      assert.deepEqual(f.s.clicks,[],JSON.stringify(change));
    }
  });
  test(platform+' non applica una scelta se il canale cambia a menu aperto',async()=>{
    const f=fixture(platform);
    f.s.onwait=()=>{if(f.s.stage===1)f.s.url='https://kick.com/altro';};
    await f.run();
    assert.deepEqual(f.s.clicks,['apri']);
  });
  test(platform+' misura la qualità effettiva nella sessione e la azzera al cambio',async t=>{
    let now=1000;
    t.mock.method(Date,'now',()=>now);
    const players=new Players(),slot=makeSlot({id:'uno',platform});
    const {page,video,s}=fixture(platform);
    players.pages.set('uno',page);
    slot.status.target='canale';
    await players.inspect(slot);
    now+=10000;video.currentTime+=10;
    assert.equal(await players.inspect(slot),'In riproduzione');
    assert.equal(slot.status.playback.quality.height,1080);
    assert.equal(slot.status.playback.quality.choice,160);
    assert.equal(slot.status.playback.quality.code,'selected');
    now+=10000;video.currentTime+=10;video.videoHeight=160;
    await players.inspect(slot);
    assert.equal(slot.status.playback.quality.height,160);
    assert.equal(slot.status.playback.quality.code,'ok');
    assert.equal(slot.status.playback.quality.initial,1080);
    assert.equal(s.clicks.filter(x=>x==='160p').length,1);
    s.url='https://kick.com/altro';
    await players.inspect(slot);
    assert.equal(slot.status.playback,undefined);
  });
}
test('Kick riconosce le righe semplici e ignora le opzioni audio e non numeriche',async()=>{
  const {s,run}=fixture('kick',{plain:true,labels:['Auto','Solo audio','1080p60','240p','160p']});
  assert.equal((await run()).height,160);
  assert.deepEqual(s.clicks,['apri','qualità','160p','chiudi']);
});
test('Twitch non riclicca una scelta già impostata',async()=>{
  const {s,run}=fixture('twitch',{active:'160p'});
  assert.equal((await run()).code,'already');
  assert.deepEqual(s.clicks,['apri','qualità','chiudi']);
});
test('il controllo parte anche a 360p e riprende se il lettore cambia qualità',async()=>{
  const f=fixture('twitch'),health={};
  let count=0;
  const apply=async()=>{count++;return {code:'selected',height:160};};
  const read=measured=>checkQuality(f.page,health,{...f.params,measured},()=>true,apply);
  await read(360);await read(360);
  assert.equal(count,1);
  assert.equal((await read(160)).code,'ok');
  await read(720);await read(720);
  assert.equal(count,2);
});
test('un minimo stabile è ricontrollato dopo 10 minuti o al cambio di documento o canale',async t=>{
  let now=1000, count=0;
  t.mock.method(Date,'now',()=>now);
  const f=fixture('kick'), health={};
  const apply=async()=>{count++;return {code:'selected',height:240};};
  const read=(measured,epoch=42,name='canale')=>checkQuality(f.page,health,{...f.params,measured,epoch,name},()=>true,apply);
  await read(720);now+=30000;
  assert.equal((await read(240)).code,'ok');
  now+=90000;await read(240);assert.equal(count,1);
  await read(720,43);assert.equal(count,2);
  await read(240,43);now+=620000;await read(240,43);assert.equal(count,3);
  await read(240,43,'altro');assert.equal(count,4);
});
test('un menu non disponibile non conferma il minimo e rispetta la pausa tra tentativi',async t=>{
  let now=1000, count=0;
  t.mock.method(Date,'now',()=>now);
  const f=fixture('twitch'),health={};
  const apply=async()=>{count++;return {code:'missing'};};
  const read=()=>checkQuality(f.page,health,{...f.params,measured:160},()=>true,apply);
  assert.deepEqual(await read(),{height:160,initial:160,choice:undefined,code:'missing'});
  now+=10000;await read();assert.equal(count,1);
  now+=20000;await read();assert.equal(count,2);
  now+=30000;await read();assert.equal(count,3);
  now+=299000;await read();assert.equal(count,3);
  now+=1000;await read();assert.equal(count,4);
});
test('Nessuna gestione del video di Askell o di una sessione scollegata',async()=>{
  for(const [platform,linked] of [['askell',true],['kick',false]]){
    const f=fixture(platform);
    assert.equal(await checkQuality(f.page,{},f.params,()=>linked,()=>assert.fail()),undefined);
  }
});
