import {randomUUID} from 'node:crypto';

export const flowName='StreamTurn · Avvisi Telegram privati';

// Questa funzione viene incorporata nel nodo Code di n8n. La coda conserva
// soltanto codici e nomi di canali pubblici validati fino alla conferma.
function prepareDelivery(store, previous, text, delivery) {
  const {monitor,cycle}=store;
  // Ritira in silenzio anche gli invii video falliti nella versione precedente.
  // Solo una coda ancora utile deve conservare il ritardo del prossimo tentativo.
  delete previous.issues['slot-video'];
  if(store.pending?.changes?.['slot-video'] !== undefined) {
    delete store.pending.changes['slot-video'];
    if(!Object.keys(store.pending.changes).length) delete store.pending;
  }
  const pending=store.pending??{changes:{},attempts:0,next:cycle};
  const {changes}=pending;
  const labels={
    monitor:'Monitor di StreamTurn', browser:'Chrome', maintenance:'Misure orarie della VPS',
    cpu:'CPU', ram:'RAM', disk:'Spazio su disco', pressure:'Attese per la memoria',
    inventory:'Inventario Twitch Gaming', 'slot-link':'Collegamento Twitch di Askell',
    remaining:'Stemmi Twitch Gaming'
  };
  function label(key) {
    if(Object.hasOwn(labels,key)) return labels[key];
    const slot=/^(?:slot-|switch-(?=twitch))(twitch|kick|askell)([1-9]|1[0-2])$/.exec(key);
    if(!slot) throw Error('Tipo di avviso non valido.');
    return {twitch:'Twitch',kick:'Kick',askell:'Askell'}[slot[1]]+' '+slot[2];
  }
  function record(key) {
    label(key);
    // Basta distinguere una variazione da più cambi di stato.
    changes[key]=changes[key]?2:1;
  }
  for(const key of new Set([...Object.keys(previous.issues),...Object.keys(monitor.issues)])) {
    if(!!previous.issues[key]?.active!==!!monitor.issues[key]?.active) record(key);
  }
  for(const [key,change] of Object.entries(monitor.switches??{})) {
    const before=previous.switches?.[key];
    if(before?.at!==change.at || before?.outcome!==change.outcome) record(key);
  }
  if(monitor.remaining!==previous.remaining && monitor.remaining>0) record('remaining');
  const keys=Object.keys(changes);
  if(!keys.length) {
    if(text) throw Error('Variazione non registrata.');
    return '';
  }
  const causes={
    stale:'Controllo non aggiornato.', error:'Controllo non riuscito.',
    empty:'Nessuna diretta disponibile nella categoria o nel resto di Kick.',
    confirm:'Conferma richiesta nel browser.', limit:'Lettore bloccato dopo i tentativi di ripristino.',
    page:'Scheda non disponibile.', paused:'Video in pausa.', stalled:'La riproduzione non riparte.'
  };
  // Ricostruisci i dati anche sui tentativi differiti. Non fidarti di testi
  // salvati nella tabella e non attribuire un vecchio guasto al nuovo canale.
  const details={};
  for(const key of keys) {
    const slot=/^slot-(twitch|kick)(?:[1-9]|1[0-2])$/.exec(key);
    if(!slot) continue;
    const active=monitor.issues[key]?.active;
    const wasActive=previous.issues[key]?.active;
    const saved=active && !wasActive ? undefined : pending.details?.[key];
    const current=delivery.slots[key];
    const observed=wasActive && current?.cause==='stale' ? undefined : current?.cause;
    const cause=saved?.cause ?? (active ? observed : undefined);
    const detail={};
    if(typeof cause==='string' && Object.hasOwn(causes,cause)) {
      detail.cause=cause;
      const name=delivery.channel(slot[1],saved?.cause ? saved.name : current?.name);
      if(name) detail.name=name;
    }
    if(!active) {
      const resumed=delivery.channel(slot[1],wasActive ? current?.resumed : saved?.resumed);
      if(resumed) detail.resumed=resumed;
    }
    if(Object.keys(detail).length) details[key]=detail;
  }
  if(Object.keys(details).length) pending.details=details;
  else delete pending.details;
  store.pending=pending;
  if(cycle<pending.next) return '';
  if(pending.attempts) {
    const summary=keys.map(key=>{
      const name=label(key);
      if(key.startsWith('switch-')) {
        const change=monitor.switches?.[key];
        const event=delivery.switches[key]?.at===change?.at ? delivery.switches[key] : null;
        const outcome=change?.outcome;
        const result=outcome==='playing'?'Riproduzione ripartita'+(event?.replacement?' su '+event.replacement:'')+'.' :
          outcome==='empty'?'Nessun’altra diretta idonea.' : 'Ricerca di un’altra diretta in corso.';
        return name+(event?.skipped?' · '+event.skipped:'')+' · Canale saltato per richiesta di conferma. '+result;
      }
      if(key==='remaining') {
        if(!Number.isSafeInteger(monitor.remaining) || monitor.remaining<0) throw Error('Conteggio non valido.');
        return name+' · Ultimo conteggio dei mancanti: '+monitor.remaining+'.';
      }
      const active=monitor.issues[key]?.active;
      const detail=details[key];
      if(detail) {
        const origin=name+(detail.name?' · '+detail.name:'');
        const problem=detail.cause?' · '+causes[detail.cause]:'';
        if(active) return origin+problem+(changes[key]>1?' Il problema si è ripresentato.':'');
        const result=problem?' Problema rientrato.':' · Il controllo è tornato regolare.';
        return origin+problem+result+(detail.resumed?' Riproduzione su '+detail.resumed+'.':'');
      }
      if(changes[key]===1) return name+(active?' · Problema rilevato.':' · Servizio ripristinato.');
      return name+(active?' · Il problema si è ripresentato.':' · Problema rilevato e già rientrato.');
    });
    text='StreamTurn · Riepilogo degli avvisi in attesa\n\n'+summary.join('\n');
  }
  if(!text || text.length>3500) throw Error('Avviso non valido.');
  // Un solo invio per esecuzione. Dopo gli errori attendi 1, 2, 4, 8, poi
  // 15 cicli, continuando a controllare ogni minuto e a unire le variazioni.
  pending.next=cycle+Math.min(15,2**pending.attempts);
  pending.attempts=Math.min(4,pending.attempts+1);
  return text;
}

export function makeFlow(alerts,chat,cred,flow) {
  if(!/^[1-9]\d{0,15}$/.test(chat)||!/^[a-zA-Z0-9]+$/.test(flow)) throw Error('Configurazione non valida.');
  const tableName='switcher_avvisi_'+flow.slice(-10);
  const fields=['chiave','stato'];
  const filter={resource:'row',dataTableId:{__rl:true,mode:'name',value:tableName},
    matchType:'allConditions',filters:{conditions:[{keyName:'chiave',condition:'eq',keyValue:'monitor'}]}};
  const calc=[
    "if (['manual','test','retry'].includes($execution.mode) || $input.first()?.json?.demo===true) return [];",
    "const rows=$('Ultimo controllo').all();",
    "if(rows.length!==1) throw Error('Stato degli avvisi ambiguo');",
    "const row=rows[0].json;",
    "if(!Object.keys(row).length) return [{json:{stato:JSON.stringify({version:1,cycle:1,monitor:{issues:{},confirmationsSince:Date.now()}}),text:''}}];",
    "if(row.chiave!=='monitor' || typeof row.stato!=='string') throw Error('Riga di stato non valida');",
    "const store=JSON.parse(row.stato);",
    "if(store.version!==1 || !Number.isSafeInteger(store.cycle) || store.cycle<1 || !store.monitor?.issues) throw Error('Memoria avvisi non valida');",
    "const previous=JSON.parse(row.stato).monitor;",
    "const delivery={slots:{},switches:{}};",
    "const notify=((store)=>{",alerts,"})({monitor:store.monitor,delivery});",
    "store.cycle++;",
    prepareDelivery.toString(),
    "const text=prepareDelivery(store,previous,notify[0]?.json?.text || '',delivery);",
    "return [{json:{stato:JSON.stringify(store),text}}];"
  ].join('\n');
  const confirm=[
    "const result=$('Confronta con il controllo precedente').first().json;",
    "const rows=$input.all();",
    "if(rows.length!==1 || rows[0].json.chiave!=='monitor' || rows[0].json.stato!==result.stato) throw Error('Stato non confermato');",
    "if(JSON.parse(result.stato).cycle===1) return [];",
    "return [{json:{text:result.text}}];",
  ].join('\n');
  const only=[
    "const text=$input.first()?.json?.text;",
    "if(['manual','test','retry'].includes($execution.mode) || typeof text!=='string' || !text.trim() || text.length>3500) return [];",
    "return [{json:{text}}];",
  ].join('\n');
  const receipt=[
    "if(['manual','test','retry'].includes($execution.mode)) return [];",
    "const reply=$input.first()?.json;",
    "const id=(reply?.result??reply)?.message_id;",
    "if(reply?.error || reply?.ok===false || !Number.isSafeInteger(id) || id<=0) throw Error('Invio Telegram non confermato.');",
    "const {stato:expected,text}=$('Confronta con il controllo precedente').first().json;",
    "const store=JSON.parse(expected);",
    "if(!text || !store.pending) throw Error('Nessun avviso in attesa.');",
    "delete store.pending;",
    "return [{json:{expected,stato:JSON.stringify(store)}}];"
  ].join('\n');
  const code=jsCode=>({mode:'runOnceForAllItems',language:'javaScript',jsCode});
  const nodes=[];
  const add=(name,type,typeVersion,parameters,extra={})=>nodes.push({id:randomUUID(),name,type:'n8n-nodes-base.'+type,
    typeVersion,position:[nodes.length*260,100],parameters,...extra});
  add('Ogni minuto','scheduleTrigger',1.2,{rule:{interval:[{field:'minutes',minutesInterval:1}]}});
  add('Memoria avvisi','dataTable',1.1,{resource:'table',operation:'create',tableName,
    columns:{column:fields.map(name=>({name,type:'string'}))},options:{createIfNotExists:true}});
  add('Ultimo controllo','dataTable',1.1,{...filter,operation:'get',returnAll:false,limit:2,orderBy:false},{alwaysOutputData:true});
  add('Stato locale di StreamTurn','httpRequest',4.2,{method:'GET',url:'http://127.0.0.1:17841/status',options:{timeout:6000,
    redirect:{redirect:{followRedirects:false}},response:{response:{responseFormat:'json'}}}},{onError:'continueRegularOutput',alwaysOutputData:true});
  add('Confronta con il controllo precedente','code',2,code(calc),
    {notes:'Prima lettura silenziosa. Solo per gli invii in attesa di conferma conserva anche il tipo di problema e i nomi pubblici dei canali interessati.'});
  const columns={mappingMode:'defineBelow',value:{chiave:'monitor',stato:'={{ $json.stato }}'},matchingColumns:[],
      schema:fields.map(id=>({id,displayName:id,required:false,defaultMatch:false,display:true,type:'string',readOnly:false,removed:false})),
      attemptToConvertTypes:false,convertFieldsToString:false};
  add('Salva stato avvisi','dataTable',1.1,{...filter,operation:'upsert',columns,options:{dryRun:false}});
  add('Conferma salvataggio','code',2,code(confirm));
  add('Solo variazioni','code',2,code(only),{notes:'Segnala problemi, ripristini, esclusioni per conferma, criticità della VPS e variazioni degli stemmi mancanti.'});
  add('Avvisa su Telegram','telegram',1.2,{resource:'message',operation:'sendMessage',chatId:chat,text:'={{ $json.text }}',
    additionalFields:{appendAttribution:false,parse_mode:'HTML',disable_web_page_preview:true}},
    {credentials:{telegramApi:{id:cred,name:'Telegram · StreamTurn'}}});
  add('Conferma invio','code',2,code(receipt));
  // Una conferma tardiva non può cancellare lo stato di un ciclo successivo.
  add('Registra consegna','dataTable',1.1,{...filter,operation:'update',columns,options:{dryRun:false},
    filters:{conditions:[...filter.filters.conditions,{keyName:'stato',condition:'eq',keyValue:'={{ $json.expected }}'}]}},
    {retryOnFail:true,maxTries:3,waitBetweenTries:1000});
  return {id:flow,name:flowName,active:false,nodes,
    connections:Object.fromEntries(nodes.slice(0,-1).map(({name},i)=>[name,{main:[[{node:nodes[i+1].name,type:'main',index:0}]]}])),
    settings:{executionOrder:'v1',timezone:'Europe/Rome',executionTimeout:50,saveDataSuccessExecution:'none',saveDataErrorExecution:'none',saveManualExecutions:false}};
}
