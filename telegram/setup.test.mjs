import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {privateChat,verifyBot,makeFlow,botName} from './setup.mjs';
const code='abcdefghijklmnopqrstuvwx';
const example={date:Math.floor(Date.now()/1000),text:'/start '+code,chat:{type:'private',id:123},from:{is_bot:false,id:123}};
const updates=patch=>[{message:{...example,...patch}}];
test('Abbina soltanto un messaggio privato diretto e recente, senza chat ambigue',()=>{
  assert.equal(privateChat(updates({}),code),'123');
  for(const patch of [{date:1},{text:'/start'},{from:{id:99,is_bot:false}},{chat:{type:'group',id:123}},
      {forward_origin:{}},{from:{id:123,is_bot:true}},{text:'/start abc'}]) assert.equal(privateChat(updates(patch),code),null);
  assert.throws(()=>privateChat([...updates({}),...updates({chat:{id:456,type:'private'},from:{is_bot:false,id:456}})],code),/Più chat/);
});
test('Il nome del bot viene verificato prima di creare il link',()=>{
  const old=process.env.SWITCHER_TELEGRAM_BOT;
  try {
    for(const bad of ['','esempio','https://t.me/ProvaBot','123:abc','aa?start=bbbot']) {
      process.env.SWITCHER_TELEGRAM_BOT=bad;
      assert.throws(()=>botName(),/SWITCHER_TELEGRAM_BOT/);
    }
    process.env.SWITCHER_TELEGRAM_BOT='@EsempioBot';
    assert.equal(botName(),'EsempioBot');
  } finally {
    if(old===undefined) delete process.env.SWITCHER_TELEGRAM_BOT;
    else process.env.SWITCHER_TELEGRAM_BOT=old;
  }
});
test('Bot errato e webhook esistente non vengono usati',async()=>{
  const token='123456:'+code;
  const methods=[];
  const mock=async (_,method)=>{
    methods.push(method);
    return {getMe:{is_bot:true,username:'esempiobot'},getWebhookInfo:{url:''},getUpdates:updates({})}[method];
  };
  assert.equal(await verifyBot(token,code,mock,'EsempioBot'),'123');
  assert.deepEqual(methods,['getMe','getWebhookInfo','getUpdates']);
  await assert.rejects(verifyBot(token,code,async()=>({is_bot:true,username:'AltroBot'}),'EsempioBot'),/non appartiene/);
  await assert.rejects(verifyBot(token,code,async(k,m)=>m==='getWebhookInfo'?{url:'example'}:mock(k,m),'EsempioBot'),/webhook/);
});
test('Nessuna prova, anche con memoria vuota, persa o riavvio di n8n',()=>{
  const workflow=makeFlow(readFileSync(new URL('./alerts.js',import.meta.url),'utf8'),'123','credential01','flow01');
  assert.doesNotMatch(JSON.stringify(workflow),/accessToken|api\.telegram\.org|BotFather|provaCompletata|Test riuscito|getWorkflowStaticData/);
  assert.equal(workflow.nodes[8].parameters.chatId,'123');
  assert.equal(workflow.nodes[1].parameters.options.createIfNotExists,true);
  assert.equal(workflow.nodes[2].parameters.dataTableId.value, workflow.nodes[1].parameters.tableName);
  assert.deepEqual(workflow.nodes[2].parameters.dataTableId,workflow.nodes[5].parameters.dataTableId);
  const fn=i=>new Function('$input','$','$execution',workflow.nodes[i].parameters.jsCode);
  const data={profiles:[{platform:'twitch',checkedAt:new Date().toISOString(),state:'In riproduzione'}],intervalSeconds:60,
    updatedAt:new Date().toISOString(),browserState:'linked'};
  const input=json=>({first:()=>({json}),all:()=>[{json}]});
  let row={};
  function run(mode='trigger',corrupt=false){
    const status={mode};
    const items=fn(4)(input(data),()=>input(row),status);
    if(!items.length) return [];
    const result=items[0].json;
    row={chiave:'monitor',stato:corrupt?'':result.stato};
    const verified=fn(6)(input(row),()=>input(result),status);
    const sent=verified.length?fn(7)(input(verified[0].json),null,status):[];
    if(sent.length) {
      const ack=fn(9)(input({ok:true,result:{message_id:1}}),()=>input(result),status)[0].json;
      assert.equal(ack.expected,row.stato);
      row.stato=ack.stato;
    }
    return sent;
  }
  assert.deepEqual(run('manual'),[]);
  for(let i=0;i<30;i++) assert.deepEqual(run(),[]);
  assert.equal(JSON.parse(row.stato).cycle,30);
  data.browserState='disconnected';
  assert.match(run()[0].json.text,/Chrome/);
  for(let i=0;i<15;i++) assert.deepEqual(run(),[]);
  data.browserState='linked';
  assert.match(run()[0].json.text,/ripristinato/);
  assert.deepEqual(run(),[]);
  row={};
  assert.deepEqual(run(),[]);
  assert.deepEqual(run(),[]);
  assert.throws(()=>run('trigger',true),/non confermato/);
  assert.throws(()=>run(),/JSON/);
});
