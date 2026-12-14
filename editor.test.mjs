import {test} from 'node:test';
import assert from 'node:assert/strict';
import {editor} from './editor.mjs';
import {config,makeSlot} from './core.mjs';
import {Readable} from 'node:stream';
test('Salvataggio nel pannello isolato per scheda e controlli di origine',async()=>{
  const settings=config({mode:'watch',intervalSeconds:60,profiles:['one','two'].map(slot=>({slot,profile:'uculu',platform:'twitch',channels:['first','last']}))});
  const slots=settings.profiles.map(makeSlot);
  let changes=0;
  const handle=editor(settings,null,slots,true,()=>changes++);
  async function send(data,origin='http://127.0.0.1:17841'){
    const req=Readable.from(data?[JSON.stringify(data)]:[]);
    req.method=data?'POST':'GET';
    req.headers={'content-type':'application/json','x-switcher':'dashboard',origin,host:'127.0.0.1:17841'};
    const res={writeHead(x){this.code=x},end(x){this.reply=JSON.parse(x)}};
    await handle(req,res);return res;
  }
  const {revision}= (await send()).reply;
  const body={revision,id:'uculu / two',channels:['last','second','first'],points:true,fallback:'Chess'};
  assert.equal((await send(body,'http://other.example')).code,403);
  assert.equal((await send({...body,channels:['../bad']})).code,400);
  assert.equal((await send(body)).code,200);
  assert.equal((await send(body)).code,409);
  assert.equal(changes,1);
  assert.deepEqual(slots[0].spec.channels,['first','last']);
  assert.deepEqual(slots[1].spec.channels,body.channels);
  assert.equal(slots[1].spec.fallback,'Chess');
  const disabled=await send({...body,revision:(await send()).reply.revision,fallback:null});
  assert.equal(disabled.code,200);
  const enabled=await send({...body,revision:(await send()).reply.revision,fallback:''});
  assert.equal(enabled.code,200);
  assert.equal(slots[1].spec.fallback,'');
});
