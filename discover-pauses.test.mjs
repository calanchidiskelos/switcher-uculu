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

test('Priorità personali, lista condivisa, campagne, Kick e conferme non vengono bloccate',async()=>{
  const group=[slot('a'),slot('b'),slot('c','uculu','kick')], [a,b,k]=group;
  const control=discoverPauses(group,null,()=>1000);
  for(const source of ['priority','shared','fallback']) {
    a.status.source=source;
    assert.equal(control.pause(a,'Errore Twitch #3'),false);
  }
  a.status.source='open';
  for(const reason of ['In pausa','Conferma richiesta nel browser','Verifica riproduzione','Player ricaricato'])
    assert.equal(control.pause(a,reason),false);
  assert.equal(control.pause(k,'Player bloccato, limite tentativi'),false);
  assert.equal(control.pause(a,'Errore Twitch #3'),true);
  assert.equal((await choose(a,group,3500,['canale'],['canale'])).source,'fallback');
  a.spec.channels=['canale'];
  assert.equal((await choose(a,group,3500)).source,'priority');
  assert.equal((await choose(b,group,3500)).source,'shared');
  assert.equal(a.cooldown.size,0);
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
