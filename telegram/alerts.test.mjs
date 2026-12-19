import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('./alerts.js',import.meta.url),'utf8');
const evaluate = new Function('$input','store','Date',source);
function monitor(memory = {}) {
  let now = Date.UTC(2026,11,13,16,30);
  class Clock extends Date { static now(){return now} }
  const iso = () => new Date(now).toISOString();
  function run(patch={},first={},ask={},elapsed=60) {
    now += elapsed*1000;
    const updatedAt = iso();
    const base={id:'utente / twitch-1',platform:'twitch',state:'In riproduzione',target:'privateuser',
      live:['privateuser'],error:null,checkedAt:updatedAt};
    const payload={mode:'watch',demo:false,standby:false,browserState:'linked',existingProfile:'Ivan',
      updatedAt,intervalSeconds:60,profiles:[
        {...base,...first},{...base,id:'utente / twitch-2',target:'canale2'},
        {...base,id:'utente / kick',platform:'kick'},
        {...base,id:'utente / askell',platform:'askell',target:null,state:'Askelll offline',linked:true,...ask},
      ],health:null,gaming:null,...patch};
    const result=evaluate({first:()=>({json:payload})},memory,Clock);
    memory=JSON.parse(JSON.stringify(memory));
    assert.doesNotMatch(JSON.stringify(memory),/privateuser|utente|Ivan|https?:|example\.com/);
    assert(Array.isArray(result)&&result.length<=1);
    if(!result.length) return '';
    assert.deepEqual(Object.keys(result[0]),['json']);
    assert.deepEqual(Object.keys(result[0].json),['text']);
    const {text}=result[0].json;
    assert(text.length>0&&text.length<=3500);
    assert.doesNotMatch(text,/[<>&@]|privateuser|utente|Ivan|https?:|example\.com/);
    return text;
  }
  return {run,iso};
}

test('Nessuna notifica per avvio normale, rotazioni, standby, demo e dati interlocutori',()=>{
  const {run}=monitor();
  assert.equal(run(),'');
  assert.equal(run({},{target:'altro',selection:'open',state:'Cambio di canale'}),'');
  assert.equal(run({},{target:null,state:'Nessuna diretta idonea'}),'');
  for(let i=0;i<5;i++){
    assert.equal(run({standby:true,browserState:'standby'},{error:'err'},{linked:false}),'');
    assert.equal(run({demo:true,error:'test'}),'');
    assert.equal(run({gaming:{message:'Discover in attesa.',remaining:null}},{},{linked:null}),'');
  }
});
test('Timeout e dati obsoleti, avviso e rientro una volta sola',()=>{
  const {run}=monitor();
  assert.equal(run({error:'timeout privateuser'}),'');
  assert.equal(run(),'');
  const outage={error:'https://example.com',profiles:[]};
  assert.equal(run(outage),'');
  assert.match(run(outage),/monitor non riceve/);
  assert.equal(run({updatedAt:'2020-01-01'}),'');
  assert.match(run(),/monitor riceve di nuovo/);
  assert.equal(run(),'');
});
test('Chrome disconnesso anche in standby, connessione breve e autorizzazione in sospeso',()=>{
  const {run}=monitor();
  const status=browserState=>({browserState,standby:true});
  assert.match(run(status('disconnected')),/Chrome non è collegato/);
  assert.equal(run(status('error')),'');
  assert.equal(run(status('standby')),'');
  assert.equal(run(status('connecting')),'');
  assert.match(run(),/Chrome ripristinato/);
  assert.equal(run(status('connecting')),'');
  assert.equal(run(status('connecting')),'');
  assert.match(run(status('connecting')),/autorizzazione/);
});
test('Conferma browser, pausa persistente, errore riservato e recuperi verificati',()=>{
  const {run}=monitor();
  const confirmation={state:'Conferma richiesta nel browser'};
  assert.match(run({},confirmation),/Twitch 1 .*conferma/);
  assert.equal(run({},confirmation),'');
  assert.equal(run({},{state:'Diretta selezionata'}),'');
  assert.match(run(),/tornato regolare/);
  const pause={state:'In pausa'};
  assert.equal(run({},pause),'');
  assert.equal(run({},pause),'');
  assert.match(run({},pause),/in pausa/);
  assert.equal(run({},pause),'');
  assert.match(run(),/regolare/);
  const failure={error:'privateuser https://example.com <token>'};
  assert.equal(run({},failure),'');
  assert.match(run({},failure),/non riuscito/);
  assert.equal(run({},failure),'');
  assert.match(run(),/regolare/);
});
test('Askell richiede due controlli distinti e un esito esplicito, null non significa collegato',()=>{
  const {run,iso}=monitor();
  const missing={linked:false,checkedAt:iso()};
  assert.equal(run({},{},missing),'');
  assert.equal(run({},{},missing),'');
  assert.equal(run({},{},{linked:null,state:'Collega personalmente Twitch su Askell'}),'');
  assert.equal(run({},{},{linked:false}),'');
  assert.match(run({},{},{linked:false}),/Askell .*assente/);
  assert.equal(run({},{},{linked:null}),'');
  assert.equal(run({},{},{linked:false}),'');
  assert.match(run(),/Askell .*ripristinato/);
  assert.equal(run(),'');
});
test('Risorse VPS, avvisi raggruppati e ripristini solo con misure valide',()=>{
  const {run,iso}=monitor();
  const sample=(values={})=>({standby:true,browserState:'standby',health:{sampledAt:iso(),cpuPercent:93,memoryPercent:74,
    availableMB:200,diskPercent:95,pressure:7,warnings:['privateuser https://example.com'],...values}});
  const alarm=run(sample());
  for(const name of ['CPU','RAM','Disco','Attese']) assert.match(alarm,new RegExp(name));
  assert.equal(run(sample({cpuPercent:98})),'');
  assert.equal(run({health:null}),'');
  assert.equal(run(sample({cpuPercent:null,availableMB:null})),'');
  const okay={cpuPercent:45,memoryPercent:65,availableMB:1024,diskPercent:70,pressure:0};
  const recovery=run(sample(okay));
  assert.equal((recovery.match(/norma/g)||[]).length,4);
  assert.equal(run(sample(okay)),'');
});
test('Primo campione VPS assente anche in standby, un solo avviso dopo 90 minuti e due conferme',()=>{
  const {run,iso}=monitor();
  const idle={standby:true,browserState:'standby'};
  assert.equal(run(idle),'');
  assert.equal(run(idle,{},{},90*60),'');
  assert.equal(run({...idle,health:{}}),'');
  assert.equal(run(idle,{},{},0),''); // Rilettura dello stesso controllo.
  assert.match(run(idle),/misure orarie non sono aggiornate/);
  assert.equal(run({},{},{},60*60),'');
  assert.equal(run({health:{sampledAt:'data ignota'}}),'');
  const sample={health:{sampledAt:iso()}};
  assert.match(run(sample),/controllo delle risorse è di nuovo aggiornato/);
  assert.equal(run(sample),'');
});
test('Il primo campione puntuale sostituisce il termine iniziale senza un falso ripristino',()=>{
  const {run,iso}=monitor();
  assert.equal(run(),'');
  assert.equal(run({},{},{},89*60),'');
  assert.equal(run({health:{sampledAt:iso()}}),'');
  assert.equal(run(),'');
  assert.equal(run(),'');
  assert.equal(run({},{},{},87*60),'');
  assert.equal(run(),'');
  assert.match(run(),/misure orarie non sono aggiornate/);
});
test('Lo stato già salvato conserva la scadenza dell’ultima misura dopo l’aggiornamento',()=>{
  const healthAt=Date.UTC(2026,11,13,15,0);
  const {run,iso}=monitor({monitor:{issues:{},healthAt}});
  assert.equal(run(),'');
  assert.match(run(),/misure orarie non sono aggiornate/);
  assert.equal(run(),'');
  assert.match(run({health:{sampledAt:iso()}}),/controllo delle risorse è di nuovo aggiornato/);
});
test('Campagne, titoli e stemmi mancanti. Nessuna notifica per rotazioni o variazione del progresso',()=>{
  const {run,iso}=monitor();
  const snapshot=(patch={})=>({gaming:{checkedAt:iso(),total:5,earned:3,remaining:2,game:'Grand Theft Auto VI (GTA)',reward:'Stella 2',...patch}});
  const report=run(snapshot());
  assert.match(report,/Mancano 2/);
  assert.match(report,/Stella 2 · Grand Theft Auto VI/);
  assert.equal(run(snapshot({progress:100,reward:'Stella 3'})),'');
  assert.equal(run(snapshot({remaining:null,earned:null,total:null})),'');
  assert.equal(run(snapshot({remaining:0,earned:3,total:5})),'');
  assert.equal(run(snapshot()),'');
  assert.match(run(snapshot({remaining:1,earned:4,reward:'<user> privateuser',game:'https://example.com'})),/Manca 1/);
  assert.equal(run(snapshot({remaining:0,earned:5})),'');
  assert.equal(run(snapshot({remaining:0,earned:5})),'');
  assert.match(run(snapshot({reward:'Ivan',game:'utente'})),/Mancano 2/);
});
test('Inventario temporaneamente indisponibile, rientro solo dopo nuova verifica',()=>{
  const {run,iso}=monitor();
  const failed={gaming:{message:'Inventario Twitch non verificato. Riprovo al prossimo controllo.',checkedAt:null,remaining:null}};
  assert.equal(run(failed),'');
  assert.equal(run(failed),'');
  assert.match(run(failed),/Impossibile verificare/);
  assert.equal(run({gaming:null}),'');
  assert.equal(run(failed),'');
  assert.match(run({gaming:{total:1,earned:1,remaining:0,checkedAt:iso()}}),/ripristinata/);
});
