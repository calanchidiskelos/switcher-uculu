import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {config,makeSlot,batch,selectForSlot} from '../core.mjs';
const evaluate=new Function('$input','store','Date',readFileSync(new URL('./alerts.js',import.meta.url),'utf8'));

test('Avviso Kick dopo due controlli distinti a vuoto, una sola notifica e un rientro',async()=>{
  const slots=config({mode:'watch',intervalSeconds:60,profiles:[
    {profile:'test',platform:'kick',channels:['preferito'],fallback:'Gioco'}
  ]}).profiles.map(makeSlot);
  const store={};
  let now=Date.UTC(2026,11,17,10,0);
  const clock=class extends Date {static now(){return now;}};
  const sample=async({step=60000,standby=false,channels=[]}={})=>{
    now+=step;
    const updatedAt=new Date(now).toISOString();
    const clients={kick:{live:async()=>[],categories:async()=>channels,verify:async()=>[]}};
    const decision=await selectForSlot(slots[0],slots,batch(slots,clients),null,new Set(),now);
    const state=decision.target?'In riproduzione':'Nessuna diretta idonea';
    const json={intervalSeconds:60,updatedAt,standby,browserState:standby?'standby':'linked',
      profiles:[{...decision,platform:'kick',checkedAt:updatedAt,state}]};
    return evaluate({first:()=>({json})},store,clock)[0]?.json.text||'';
  };
  assert.equal(await sample({standby:true}),'');
  assert.equal(await sample({standby:true}),'');
  assert.equal(await sample(),'');
  assert.equal(await sample({step:0}),'');
  assert.match(await sample(),/^Kick · Controllo non riuscito/);
  assert.equal(await sample(),'');
  assert.match(await sample({channels:['esempio']}),/^Kick · Il controllo è tornato regolare/);
  assert.equal(await sample({channels:['esempio']}),'');
  slots[0].spec.fallback=null;
  assert.equal(await sample(),'');
  assert.equal(await sample(),'');
});
