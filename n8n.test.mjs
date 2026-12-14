import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const flow=JSON.parse(readFileSync(new URL('./n8n.json',import.meta.url),'utf8'));
const byType=type=>flow.nodes.find(node=>node.type==='n8n-nodes-base.'+type);
const script='(function(){\n'+byType('code').parameters.jsCode+'\n})()';
const now=new Date().toISOString();
const old='2000-05-01T10:00:00Z';
const id='profilo-1 / twitch';
const profile={id,platform:'twitch',state:'Diretta',live:['nome'],target:'nome',source:'priority',checkedAt:now,error:null};
const payload=(p={},overrides={})=>({demo:false,mode:'observe',intervalSeconds:60,profiles:[{...profile,...p}],updatedAt:now,events:[],...overrides});
function simulation(messages=[]) {
  let memory={};
  return (data,mode='production')=>{
    const result=runInNewContext(script,{
      $execution:{mode},$input:{first:()=>({json:data})},
      $getWorkflowStaticData:scope=>{
        assert.equal(scope,'node');
        assert.equal(mode,'production');
        return memory;
      }
    },{timeout:1000});
    memory=JSON.parse(JSON.stringify(memory));
    return Array.from(result,item=>{
      assert.equal(typeof item.json.messaggio,'string');
      assert.ok(item.json.messaggio);
      assert.ok(Number.isFinite(Date.parse(item.json.ora)));
      messages.push(item.json.messaggio);
      return item.json.tipo;
    });
  };
}
test('n8n · due avvii, un solo indirizzo locale, nessuna credenziale',()=>{
  assert.equal(flow.active,false);
  assert.equal(flow.nodes.length,4);
  assert.equal(new Set(flow.nodes.map(n=>n.id)).size,4);
  assert.ok(flow.nodes.every(n=>!n.credentials));
  const http=byType('httpRequest');
  assert.equal(http.parameters.url,'http://127.0.0.1:17841/status');
  assert.equal(http.parameters.method,'GET');
  assert.equal(http.parameters.options.redirect.redirect.followRedirects,false);
  assert.equal(http.onError,'continueRegularOutput');
  assert.ok(http.parameters.options.timeout<60000);
  assert.deepEqual(byType('scheduleTrigger').parameters.rule.interval,[{field:'minutes',minutesInterval:1}]);
  const edge=(from,to)=>assert.deepEqual(flow.connections[byType(from).name],{main:[[{node:byType(to).name,type:'main',index:0}]]});
  edge('scheduleTrigger','httpRequest');
  edge('manualTrigger','httpRequest');
  edge('httpRequest','code');
  assert.equal(Object.keys(flow.connections).length,3);
});
test('n8n · canale, priorità, alternativa, offline e assenza di duplicati',()=>{
  const run=simulation();
  assert.deepEqual(run(payload()),['modalita','diretta']);
  assert.deepEqual(run(payload()),[]);
  assert.deepEqual(run(payload({target:'secondo',source:'fallback',live:[]})),['diretta']);
  assert.deepEqual(run(payload({target:null,source:null})),['nessuna_selezione']);
  assert.deepEqual(run(payload({target:null,source:null,live:[]})),['offline']);
  assert.deepEqual(run(payload()),['diretta']);
  assert.deepEqual(run(payload({target:null,source:null,live:[]})),['offline']);
  assert.deepEqual(run(payload({target:null,source:null,live:[]})),[]);
});
test('n8n · ritardi, errori, ripristino e variazioni del lettore',()=>{
  const run=simulation();
  assert.deepEqual(run(payload({checkedAt:null})),['modalita','attesa']);
  assert.deepEqual(run(payload({checkedAt:old})),['ritardo']);
  assert.deepEqual(run(payload({checkedAt:old})),[]);
  assert.deepEqual(run(payload({error:'Connessione assente'})),['errore']);
  assert.deepEqual(run(payload({error:'Connessione assente'})),[]);
  assert.deepEqual(run(payload()),['ripristino','diretta']);
  assert.deepEqual(run(payload({state:'In pausa'})),['stato']);
});
test('n8n · servizio irraggiungibile, risposte non valide e dati scaduti',()=>{
  const run=simulation();
  assert.deepEqual(run(payload()),['modalita','diretta']);
  assert.deepEqual(run({error:'ECONNREFUSED'}),['servizio_assente']);
  assert.deepEqual(run({}),[]);
  assert.deepEqual(run(payload({},{updatedAt:old})),['servizio_in_ritardo']);
  assert.deepEqual(run(payload()),['servizio_ripristinato']);
  assert.deepEqual(run(payload()),[]);
});
test('n8n · il test manuale è indipendente dai controlli programmati',()=>{
  const run=simulation();
  assert.deepEqual(run(payload()),['modalita','diretta']);
  assert.deepEqual(run(payload({target:'prova'}),'test'),['modalita','diretta']);
  assert.deepEqual(run(payload()),[]);
  assert.deepEqual(run(payload({},{demo:true})),['modalita','diretta']);
});
test('n8n · schede distinte anche per profili condivisi, aggiunta e rimozione',()=>{
  const run=simulation();
  const second={...profile,id:'profilo-1 / kick',platform:'kick'};
  assert.deepEqual(run(payload({},{profiles:[profile,second]})),['modalita','diretta','diretta']);
  assert.deepEqual(run(payload({},{profiles:[second,profile]})),[]);
  assert.deepEqual(run(payload()),['rimozione']);
  assert.deepEqual(run(payload({},{profiles:[second,profile]})),['diretta']);
});
test('n8n · stato di Askell disponibile anche offline e senza priorità',()=>{
  const messages=[];
  const run=simulation(messages);
  const askell={...profile,id:'uculu / askell',platform:'askell',target:null,source:null,live:[],state:'Lurk in attesa'};
  const view=p=>payload({},{profiles:[profile,{...profile,id:'secondo / twitch'},
    {...profile,id:'uculu / kick',platform:'kick'},{...askell,...p}]});
  assert.deepEqual(run(view()),['modalita','diretta','diretta','diretta','offline']);
  assert.match(messages.at(-1),/uculu \/ askell · askelll offline.*Lurk in attesa/);
  assert.deepEqual(run(view()),[]);
  assert.deepEqual(run(view({state:'In attesa della diretta'})),['stato']);
  assert.match(messages.at(-1),/In attesa della diretta/);
  assert.deepEqual(run(view({target:'askelll',state:'Riproduzione avviata'})),['diretta']);
  assert.match(messages.at(-1),/askelll in diretta.*Riproduzione avviata/);
  assert.doesNotMatch(messages.at(-1),/priorità/);
  assert.deepEqual(run(view()),['offline']);
});
