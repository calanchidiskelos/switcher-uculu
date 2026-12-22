import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeSlot,selectForSlot} from './core.mjs';
import {discoverPauses} from './discover-pauses.mjs';

function slot(id,profile='uculu',platform='twitch') {
  const s=makeSlot({id,profile,platform,channels:[],fallback:''});
  Object.assign(s.status,{source:'open',target:'canale'});
  return s;
}
const choose=(s,group,now,names=['canale','altro'],badges=[])=>selectForSlot(s,group,{
  live:async()=>new Set(names), discover:async()=>badges, openTwitch:async()=>names
},null,new Set(),now,()=>0);

test('Errore 3 e limite di ricariche escludono una live ancora online da entrambe le scelte casuali per un’ora',async()=>{
  for(const reason of ['Errore Twitch #3','Player bloccato, limite tentativi']) {
    const [a,b,c]=[slot('a'),slot('b'),slot('c','diverso')],group=[a,b,c];
    let now=1000;
    const control=discoverPauses(group,null,()=>now);
    assert.equal(control.pause(a,reason),true);
    now+=9000;
    assert.equal(control.pause(a,reason),false);
    assert.equal((await choose(a,group,now)).target,'altro');
    assert.equal((await choose(b,group,3600999,['canale'])).target,null);
    assert.equal((await choose(c,group,now)).target,'canale');
    assert.equal((await choose(b,group,3601000)).target,'canale');
  }
});

test('Gli errori del Discover casuale non bloccano priorità, lista condivisa, campagne o Kick',async()=>{
  const group=[slot('a'),slot('b'),slot('c','uculu','kick')], [a,b,k]=group;
  const control=discoverPauses(group,null,()=>1000);
  for(const source of ['priority','shared','fallback']) {
    a.status.source=source;
    assert.equal(control.pause(a,'Errore Twitch #3'),false);
  }
  a.status.source='open';
  for(const reason of ['In pausa','Verifica riproduzione','Player ricaricato'])
    assert.equal(control.pause(a,reason),false);
  assert.equal(control.pause(k,'Player bloccato, limite tentativi'),false);
  assert.equal(control.pause(a,'Errore Twitch #3'),true);
  assert.equal((await choose(a,group,3500,['canale'],['canale'])).source,'fallback');
  a.spec.channels=['canale'];
  assert.equal((await choose(a,group,3500)).source,'priority');
  assert.equal((await choose(b,group,3500)).source,'shared');
  assert.equal(a.cooldown.size,0);
});

const warning='Conferma richiesta nel browser';

test('La notifica conserva il cambio anche fra due letture e conferma solo un altro video in avanzamento',async()=>{
  const [a,b]=[slot('a'),slot('b')];
  let now=1000;
  const control=discoverPauses([a,b],null,()=>now);
  assert.ok(control.pause(a,warning));
  assert.equal(control.pause(a,warning),false);
  assert.deepEqual(control.recent(b),[]);
  assert.deepEqual(control.recent(a),[{channel:'canale',at:new Date(now).toISOString(),outcome:'searching',replacement:null}]);
  const playback={seconds:10,checkedAt:new Date(now+10000).toISOString()};
  Object.assign(a.status,{state:'In riproduzione',playback});
  assert.equal(control.settle(a),undefined);
  const choice=await choose(a,[a,b],now);
  Object.assign(a.status,choice,{state:'Diretta selezionata',playback:null});
  assert.equal(control.settle(a),undefined);
  a.status.state='In riproduzione';
  assert.equal(control.settle(a),undefined);
  a.status.playback={seconds:3,checkedAt:new Date(now-1).toISOString()};
  assert.equal(control.settle(a),undefined);
  now+=10000;
  a.status.playback=playback;
  assert.match(control.settle(a),/ripresa su altro/);
  assert.equal(control.settle(a),undefined);
  assert.deepEqual(control.recent(a),[{channel:'canale',at:new Date(1000).toISOString(),outcome:'playing',replacement:'altro'}]);
  now=601000;
  assert.deepEqual(control.recent(a),[]);
  assert.equal((await choose(b,[a,b],now,['canale'])).target,null);
});

test('Due conferme consecutive e nessuna alternativa non simulano un ripristino',()=>{
  const a=slot('a');
  let now=1000;
  const control=discoverPauses([a],null,()=>now);
  control.pause(a,warning);
  a.status.target='secondo';
  now+=40000;
  control.pause(a,warning);
  Object.assign(a.status,{target:null,state:'Nessuna diretta idonea',error:'Errore'});
  assert.equal(control.settle(a),undefined);
  a.status.error=null;
  assert.match(control.settle(a),/Nessuna/);
  assert.deepEqual(control.recent(a).map(e=>[e.channel,e.outcome,e.replacement]),[
    ['canale','empty',null],['secondo','empty',null]
  ]);
  control.resetSession();
  assert.deepEqual(control.recent(a),[]);
  assert.equal(a.confirmationPauses.size,2);
});

test('Una conferma sui contenuti esclude il canale per un’ora su entrambe le schede Twitch del profilo',async()=>{
  for(const source of ['priority','shared','fallback','open']) {
    const group=[slot('a'),slot('b'),slot('c','diverso'),slot('d','uculu','kick')], [a,b,c,k]=group;
    let now=1000;
    const control=discoverPauses(group,null,()=>now);
    a.status.source=source;
    assert.equal(control.pause(k,warning),false);
    assert.equal(control.pause(a,warning),true);
    now+=10000;
    assert.equal(control.pause(b,warning),false);
    assert.equal((await choose(a,group,now)).target,'altro');
    assert.equal((await choose(b,group,now,['canale','altro'],['canale','altro'])).target,'altro');
    assert.equal((await choose(c,group,now)).target,'canale');
    assert.equal((await choose(k,group,now,['canale'],['canale'])).target,'canale');
    a.spec.channels=['canale','altro'];
    assert.deepEqual(await choose(a,group,now),{target:'altro',source:'priority',live:['canale','altro']});
    assert.equal((await choose(b,group,now)).target,'altro');
    assert.equal((await choose(a,group,3600999,['canale'],['canale'])).target,null);
    assert.equal((await choose(a,group,3601000)).target,'canale');
    assert.deepEqual(a.spec.channels,['canale','altro']);
  }
});

test('Lo scambio riserva la prima priorità idonea alla seconda scheda anche con Discover spento',async()=>{
  const group=[slot('a'),slot('b')], [a,b]=group;
  a.spec.fallback=b.spec.fallback=null;
  b.spec.channels=['canale','secondo','terzo'];
  b.status.source='priority';
  discoverPauses(group,null,()=>1000).pause(b,warning);
  assert.equal((await choose(a,group,2000,['canale','secondo','terzo'])).target,'terzo');
  assert.equal((await choose(b,group,2000,['canale','secondo','terzo'])).target,'secondo');
  assert.equal((await choose(b,group,2000,['canale','esterno'])).target,null);
});

test('Dopo un riavvio le conferme e gli errori casuali conservano regole e scadenze distinte',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'switcher-verify-'));
  const file=join(dir,'pauses.json');
  t.after(()=>{try{unlinkSync(file);}finally{rmdirSync(dir);}});
  const a=slot('a'), b=slot('b');
  const control=discoverPauses([a],file,()=>1000);
  control.pause(a,warning);
  a.status.target='altro';
  control.pause(a,'Errore Twitch #3');
  b.spec.channels=['canale','altro'];
  discoverPauses([b],file,()=>2000);
  assert.equal((await choose(b,[b],2000)).target,'altro');
  assert.equal((await choose(b,[b],3601000)).target,'canale');
});

test('Riavvio, scadenza e pulizia dei dati salvati senza modificare le preferenze',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'switcher-verify-'));
  const file=join(dir,'pauses.json');
  t.after(()=>{try{unlinkSync(file);}finally{rmdirSync(dir);}});
  const old=slot('a');
  discoverPauses([old],file,()=>5000).pause(old,'Errore Twitch #3');
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),[['uculu','canale',3605000]]);
  const next=slot('b');
  discoverPauses([next],file,()=>6000);
  assert.equal((await choose(next,[next],6000)).target,'altro');
  const later=slot('c');
  const restored=discoverPauses([later],file,()=>3605000);
  assert.equal((await choose(later,[later],3605000)).target,'canale');
  later.status.target='successivo';
  restored.pause(later,'Errore Twitch #3');
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),[['uculu','successivo',7205000]]);
});
