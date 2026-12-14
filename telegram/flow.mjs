import {randomUUID} from 'node:crypto';

export const flowName='Switcher · Avvisi Telegram privati';
export function makeFlow(alerts,chat,cred,flow) {
  if(!/^[1-9]\d{0,15}$/.test(chat)||!/^[a-zA-Z0-9]+$/.test(flow)) throw Error('Configurazione non valida.');
  const tableName='switcher_avvisi_'+flow.slice(-10);
  const fields=['chiave','stato'];
  const filter={resource:'row',dataTableId:{__rl:true,mode:'name',value:tableName},
    matchType:'allConditions',filters:{conditions:[{keyName:'chiave',condition:'eq',keyValue:'monitor'}]}};
  const calc=[
    "if (['manual','test'].includes($execution.mode)) return [];",
    "const rows=$('Ultimo controllo').all();",
    "if(rows.length!==1) throw Error('Stato degli avvisi ambiguo');",
    "const row=rows[0].json;",
    "if(!Object.keys(row).length) return [{json:{stato:JSON.stringify({version:1,cycle:1,monitor:{issues:{}}}),text:''}}];",
    "if(row.chiave!=='monitor' || typeof row.stato!=='string') throw Error('Riga di stato non valida');",
    "const store=JSON.parse(row.stato);",
    "if(store.version!==1 || !Number.isSafeInteger(store.cycle) || store.cycle<1 || !store.monitor?.issues) throw Error('Memoria avvisi non valida');",
    "const notify=(()=>{",alerts,"})();",
    "store.cycle++;",
    "return [{json:{stato:JSON.stringify(store),text:notify[0]?.json?.text || ''}}];"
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
    "if(['manual','test'].includes($execution.mode) || typeof text!=='string' || !text.trim() || text.length>3500) return [];",
    "return [{json:{text}}];",
  ].join('\n');
  const code=jsCode=>({mode:'runOnceForAllItems',language:'javaScript',jsCode});
  const nodes=[];
  const add=(name,type,typeVersion,parameters,extra={})=>nodes.push({id:randomUUID(),name,type:'n8n-nodes-base.'+type,
    typeVersion,position:[nodes.length*260,100],parameters,...extra});
  add('Ogni minuto','scheduleTrigger',1.2,{rule:{interval:[{field:'minutes',minutesInterval:1}]}});
  add('Memoria avvisi','dataTable',1.1,{resource:'table',operation:'create',tableName,
    columns:{column:fields.map(name=>({name,type:'string'}))},options:{createIfNotExists:true}});
  add('Ultimo controllo','dataTable',1.1,{...filter,operation:'get',returnAll:false,limit:2,orderBy:false},{alwaysOutputData:true});
  add('Stato locale di Switcher','httpRequest',4.2,{method:'GET',url:'http://127.0.0.1:17841/status',options:{timeout:6000,
    redirect:{redirect:{followRedirects:false}},response:{response:{responseFormat:'json'}}}},{onError:'continueRegularOutput',alwaysOutputData:true});
  add('Confronta con il controllo precedente','code',2,code(calc),
    {notes:'Alla prima lettura prepara la memoria senza inviare messaggi. Salva solo stati, contatori e istanti di rilevazione.'});
  add('Salva stato avvisi','dataTable',1.1,{...filter,operation:'upsert',
    columns:{mappingMode:'defineBelow',value:{chiave:'monitor',stato:'={{ $json.stato }}'},matchingColumns:[],
      schema:fields.map(id=>({id,displayName:id,required:false,defaultMatch:false,display:true,type:'string',readOnly:false,removed:false})),
      attemptToConvertTypes:false,convertFieldsToString:false},options:{dryRun:false}});
  add('Conferma salvataggio','code',2,code(confirm));
  add('Solo variazioni','code',2,code(only),{notes:'Invia solo nuovi problemi, ripristini, criticità della VPS e variazioni degli stemmi mancanti.'});
  add('Avvisa su Telegram','telegram',1.2,{resource:'message',operation:'sendMessage',chatId:chat,text:'={{ $json.text }}',
    additionalFields:{appendAttribution:false,parse_mode:'HTML',disable_web_page_preview:true}},
    {credentials:{telegramApi:{id:cred,name:'Telegram · Switcher'}}});
  return {id:flow,name:flowName,active:false,nodes,
    connections:Object.fromEntries(nodes.slice(0,-1).map(({name},i)=>[name,{main:[[{node:nodes[i+1].name,type:'main',index:0}]]}])),
    settings:{executionOrder:'v1',timezone:'Europe/Rome',executionTimeout:50,saveDataSuccessExecution:'none',saveDataErrorExecution:'none',saveManualExecutions:false}};
}
