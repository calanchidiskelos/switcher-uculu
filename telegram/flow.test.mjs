import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {makeFlow} from './flow.mjs';
import {matchesFlow} from './check-flow.mjs';

const source=readFileSync(new URL('./alerts.js',import.meta.url),'utf8');
const generate=()=>makeFlow(source,'123','credential01','flow01');
const input=json=>({first:()=>({json}),all:()=>[{json}]});
const sent={ok:true,result:{message_id:1234}};
const disconnected={browserState:'disconnected'};

// Esegue il JavaScript dei nodi reali, simulando solo tabella e rete.
// Ogni ciclo rilegge l'unica riga persistente, come dopo un riavvio.
function monitor(initial={version:1,cycle:50,monitor:{issues:{}}}) {
  let row={chiave:'monitor',stato:JSON.stringify(initial)};
  const workflow=generate();
  const fn=name=>new Function('$input','$','$execution',workflow.nodes.find(n=>n.name===name).parameters.jsCode);
  const calculate=fn('Confronta con il controllo precedente');
  const confirm=fn('Conferma salvataggio');
  const filter=fn('Solo variazioni');
  const receipt=fn('Conferma invio');
  const attempts=[];
  let now=Date.now();
  function run(patch={},response=sent,mode='trigger') {
    const updatedAt=new Date(now++).toISOString();
    const data={profiles:[{platform:'kick',checkedAt:updatedAt,state:'In riproduzione',target:'privateuser'}],
      intervalSeconds:60,updatedAt,browserState:'linked',...patch};
    const context={mode};
    const [item]=calculate(input(data),()=>input(row),context);
    if(!item) return '';
    const result=item.json;
    row={chiave:'monitor',stato:result.stato};
    const [saved]=confirm(input(row),()=>input(result),context);
    if(!saved) return '';
    const [message]=filter(input(saved.json),null,context);
    if(!message) return '';
    attempts.push(JSON.parse(row.stato).cycle);
    // Un errore del nodo Telegram interrompe l'esecuzione prima della conferma.
    if(response instanceof Error) throw response;
    const [ack]=receipt(input(response),()=>input(result),context);
    assert.equal(ack.json.expected,row.stato);
    row.stato=ack.json.stato;
    return message.json.text;
  }
  return {run,attempts,read:()=>JSON.parse(row.stato)};
}

test('Un errore Telegram lascia un avviso persistente fino alla consegna, senza duplicati dopo il riavvio',()=>{
  const first=monitor();
  assert.throws(()=>first.run(disconnected,new Error('offline')),/offline/);
  const saved=first.read();
  assert.deepEqual(saved.pending.changes,{browser:1});
  const restarted=monitor(saved);
  for(const mode of ['manual','test','retry']) assert.equal(restarted.run({},sent,mode),'');
  assert.equal(restarted.run({demo:true}),'');
  assert.deepEqual(restarted.read(),saved);
  assert.match(restarted.run(disconnected),/Chrome .*Problema/);
  assert.equal(restarted.read().pending,undefined);
  assert.equal(restarted.run(disconnected),'');
  assert.match(restarted.run(),/Chrome ripristinato/);
  assert.equal(restarted.run(),'');
});

test('Se il problema termina prima del nuovo invio, il riepilogo include sia il problema sia il rientro',()=>{
  const m=monitor();
  assert.throws(()=>m.run(disconnected,{ok:false,error:'offline'}),/non confermato/);
  assert.match(m.run({}, {message_id:3}),/Chrome .*Problema rilevato e già rientrato/);
  assert.equal(m.run(),'');
  assert.equal(m.read().pending,undefined);
});

test('Cambio per conferma consegnato solo una volta anche dopo errore e riavvio, senza salvare i canali',()=>{
  const m=monitor({version:1,cycle:100,monitor:{issues:{},confirmationsSince:Date.now()-120000}});
  const checkedAt=new Date(Date.now()-1000).toISOString();
  const transition={at:checkedAt,channel:'primo_pubblico',replacement:'secondo_pubblico',outcome:'playing'};
  const data={profiles:[{platform:'twitch',state:'In riproduzione',target:transition.replacement,
    checkedAt,source:'fallback',confirmations:[transition]}]};
  assert.throws(()=>m.run(data,new Error('offline')),/offline/);
  assert.deepEqual(m.read().pending.changes,{'switch-twitch1':1});
  assert.doesNotMatch(JSON.stringify(m.read()),/pubblico|conferma|Twitch/);
  const restarted=monitor(m.read());
  assert.match(restarted.run(data),/Twitch 1 .*saltato per richiesta di conferma.*ripartita/);
  assert.equal(restarted.read().pending,undefined);
  assert.equal(restarted.run(data),'');
  assert.equal(restarted.run({profiles:[{...data.profiles[0],confirmations:[]}]}),'');
});

test('Il flusso segnala la ripresa tardiva su Twitch senza inoltrare blocchi o chiusure del video Askell',()=>{
  const m=monitor({version:1,cycle:100,monitor:{issues:{},confirmationsSince:Date.now()-360000}});
  const event={at:new Date(Date.now()-240000).toISOString(),channel:'escluso',outcome:'searching',replacement:null};
  const twitch={platform:'twitch',target:'escluso',state:'Conferma richiesta nel browser',confirmations:[event]};
  const ask={platform:'askell',state:'Lurk attivo · video bloccato',linked:true,player:'blocked'};
  const run=(response=sent)=>m.run({profiles:[twitch,ask].map(p=>({...p,checkedAt:new Date().toISOString()}))},response);
  const report=run();
  assert.match(report,/Twitch 1 .*escluso.*ancora in corso/);
  assert.doesNotMatch(report,/Askell/);
  assert.equal(run(),'');
  Object.assign(event,{outcome:'playing',replacement:'secondo'});
  Object.assign(twitch,{state:'In riproduzione',target:'secondo',source:'priority'});
  Object.assign(ask,{state:'Askelll offline',player:null});
  assert.throws(()=>run({ok:false}),/non confermato/);
  assert.deepEqual(m.read().pending.changes,{'switch-twitch1':1});
  const retry=run();
  assert.match(retry,/Twitch 1 .*ripartita/);
  assert.doesNotMatch(retry,/Askell/);
  assert.equal(run(),'');
});

test('Le vecchie segnalazioni video di Askell si azzerano in silenzio anche se già in coda',()=>{
  for(const previous of [{count:2,sample:10},{active:true},{active:true,severity:1},undefined]) {
    const m=monitor({version:1,cycle:100,monitor:{issues:{'slot-video':previous}},
      pending:{changes:{'slot-video':1},attempts:1,next:101}});
    const data={profiles:[{platform:'askell',linked:true,state:'Askelll offline',checkedAt:new Date().toISOString()}]};
    assert.equal(m.run(data),'');
    assert.equal(m.read().monitor.issues['slot-video'],undefined);
    assert.equal(m.read().pending,undefined);
    assert.deepEqual(m.attempts,[]);
    assert.equal(monitor(m.read()).run(data),'');
  }
});

test('Un vecchio ritardo di consegna del solo video Askell non posticipa nuovi avvisi',()=>{
  const m=monitor({version:1,cycle:100,monitor:{issues:{'slot-video':{active:true,severity:1}}},
    pending:{changes:{'slot-video':1},attempts:4,next:115}});
  const report=m.run(disconnected);
  assert.match(report,/Chrome non è collegato/);
  assert.doesNotMatch(report,/Askell/);
  assert.equal(m.read().monitor.issues['slot-video'],undefined);
  assert.equal(m.read().pending,undefined);
});

test('Nelle consegne miste il flusso conserva gli altri avvisi e i rispettivi tempi di attesa',()=>{
  const m=monitor({version:1,cycle:100,monitor:{issues:{browser:{active:true},'slot-video':{active:true}}},
    pending:{changes:{'slot-video':2,browser:1},attempts:2,next:102}});
  assert.equal(m.run(disconnected),'');
  assert.deepEqual(m.read().pending,{changes:{browser:1},attempts:2,next:102});
  const restarted=monitor(m.read());
  const report=restarted.run(disconnected);
  assert.match(report,/Chrome .*Problema/);
  assert.doesNotMatch(report,/Askell|video|lettore/i);
  assert.equal(restarted.read().pending,undefined);
  assert.equal(restarted.run(disconnected),'');
});

test('Il rientro di una richiesta Askell già aperta arriva anche con il player bloccato dopo l’aggiornamento',()=>{
  const m=monitor({version:1,cycle:100,monitor:{issues:{'slot-askell1':{active:true},'slot-video':{active:true,severity:1}}}});
  const data={profiles:[{platform:'askell',linked:true,state:'Lurk attivo · video bloccato',player:'blocked',
    checkedAt:new Date().toISOString()}]};
  const report=m.run(data);
  assert.match(report,/^Askell .*tornato regolare/);
  assert.doesNotMatch(report,/video|lettore|riproduzione/i);
  assert.deepEqual(m.read().monitor.issues,{});
  assert.equal(m.run(data),'');
});

test('Aggiornamento dalla memoria precedente, ripristino non consegnato e successivo nuovo guasto',()=>{
  const m=monitor({version:1,cycle:8518,monitor:{issues:{browser:{active:true}},remaining:0}});
  assert.equal(m.run(disconnected),'');
  assert.throws(()=>m.run({},{}),/non confermato/);
  assert.deepEqual(m.read().pending.changes,{browser:1});
  assert.match(m.run(disconnected),/Chrome .*ripresentato/);
  assert.equal(m.read().cycle,8521);
  assert.equal(m.read().monitor.remaining,0);
  assert.equal(m.run(disconnected),'');
});

test('Il monitor continua durante una lunga indisponibilità e raggruppa i nuovi avvisi senza dati privati',()=>{
  const m=monitor();
  const stamp=new Date().toISOString();
  const critical={health:{sampledAt:stamp,cpuPercent:95},
    gaming:{checkedAt:stamp,total:3,earned:1,remaining:2,reward:'Titolo',game:'Gioco'}};
  for(let i=0;i<31;i++){
    const data=i===0?disconnected:critical;
    if([0,1,3,7,15,30].includes(i)) assert.throws(()=>m.run(data,new Error('offline')),/offline/);
    else assert.equal(m.run(data,new Error('offline')),'');
    assert.equal(m.read().cycle,51+i);
    assert.doesNotMatch(JSON.stringify(m.read()),/privateuser|Titolo|Gioco|Chrome|testo|Telegram|offline|message_id/);
  }
  assert.deepEqual(m.attempts,[51,52,54,58,66,81]);
  for(let i=0;i<14;i++) assert.equal(m.run(critical),'');
  const message=m.run(critical);
  assert.match(message,/Chrome .*già rientrato/);
  assert.match(message,/CPU .*Problema/);
  assert.match(message,/Stemmi Twitch Gaming .*2/);
  assert.equal(m.read().pending,undefined);
  assert.equal(m.run(critical),'');
});

test('Consegna solo dopo il nodo Telegram, con aggiornamento condizionato allo stesso ciclo e alla stessa tabella',()=>{
  const flow=generate();
  const exported=JSON.parse(JSON.stringify(flow));
  assert.equal(matchesFlow(exported,generate()),true);
  assert.equal(flow.connections['Avvisa su Telegram'].main[0][0].node,'Conferma invio');
  assert.equal(flow.connections['Conferma invio'].main[0][0].node,'Registra consegna');
  const send=flow.nodes.find(n=>n.name==='Avvisa su Telegram');
  assert.ok(!send.continueOnFail && !send.onError && !send.retryOnFail);
  const ack=flow.nodes.find(n=>n.name==='Registra consegna');
  assert.equal(ack.parameters.dataTableId.value,flow.nodes[1].parameters.tableName);
  assert.equal(ack.parameters.operation,'update');
  assert.equal(ack.parameters.matchType,'allConditions');
  assert.deepEqual(ack.parameters.filters.conditions,[
    {keyName:'chiave',condition:'eq',keyValue:'monitor'},
    {keyName:'stato',condition:'eq',keyValue:'={{ $json.expected }}'},
  ]);
  assert.equal(ack.parameters.columns.value.stato,'={{ $json.stato }}');
  for(const change of [
    w=>{w.settings.saveDataSuccessExecution='all';},
    w=>{w.settings.saveDataErrorExecution='all';},
    w=>{w.settings.executionTimeout=300;},
    w=>{w.nodes.find(n=>n.name==='Avvisa su Telegram').onError='continueRegularOutput';},
    w=>{w.nodes.find(n=>n.name==='Conferma invio').disabled=true;},
    w=>{w.nodes.find(n=>n.name==='Registra consegna').parameters.filters.conditions.pop();},
    w=>{delete w.connections['Avvisa su Telegram'];}
  ]) {
    const copy=structuredClone(exported);
    change(copy);
    assert.equal(matchesFlow(copy,generate()),false);
  }
});
