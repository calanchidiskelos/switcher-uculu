import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {readFileSync,writeFileSync,mkdtempSync,statSync,existsSync,unlinkSync,rmdirSync,chmodSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {homedir,userInfo} from 'node:os';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
const dir=dirname(fileURLToPath(import.meta.url));
const home=homedir();
const base=join(home,'.local/share/switcher-n8n');
const data=join(base,'data');
const cli=join(base,'app/node_modules/n8n/bin/n8n');
export function botName() {
  const name=(process.env.SWITCHER_TELEGRAM_BOT||'').trim().replace(/^@/,'');
  if(!/^[a-z][a-z0-9_]{1,28}bot$/i.test(name)) fail('Imposta SWITCHER_TELEGRAM_BOT con il nome del bot, senza token.');
  return name;
}
const telegram='https://api.telegram.org';
const stateFile=join(dir,'setup-state.json');
import {makeFlow,flowName} from './flow.mjs';
import {verify} from './check-flow.mjs';
export {makeFlow};
const id=()=>randomBytes(12).toString('hex');
class SetupError extends Error {}
const fail=message=>{throw new SetupError(message);};
const readLocal=name=>readFileSync(join(dir,name),'utf8').replace(/^\uFEFF/,'');
const env={HOME:home,PATH:dirname(process.execPath)+':/usr/bin:/bin',LANG:'C.UTF-8',TZ:'Europe/Rome',
  GENERIC_TIMEZONE:'Europe/Rome',N8N_USER_FOLDER:data,DB_TYPE:'sqlite',N8N_DIAGNOSTICS_ENABLED:'false',
  N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS:'true',N8N_LISTEN_ADDRESS:'127.0.0.1',
  N8N_SSRF_PROTECTION_ENABLED:'true',N8N_SSRF_ALLOWED_IP_RANGES:'127.0.0.1/32',
  N8N_RUNNERS_BROKER_LISTEN_ADDRESS:'127.0.0.1',N8N_BLOCK_ENV_ACCESS_IN_NODE:'true'};
function command(args,label) {
  try {
    return execFileSync(process.execPath,[cli,...args],{env,cwd:data,stdio:['ignore','pipe','pipe'],
      encoding:'utf8',timeout:120000,maxBuffer:2e6}).replace(/\x1b\[[0-9;]*m/g,'');
  } catch { fail('n8n non ha completato la fase «'+label+'». Nessun dettaglio riservato mostrato.'); }
}
function importItem(kind,payload) {
  const runtime='/run/user/'+process.getuid();
  const info=statSync(runtime);
  if(info.uid!==process.getuid()||!info.isDirectory()||(info.mode&0o077)!==0) fail('Cartella temporanea privata non disponibile.');
  const temp=mkdtempSync(join(runtime,'n8n-pair-'));
  chmodSync(temp,0o700);
  const file=join(temp,'input.json');
  try {
    writeFileSync(file,JSON.stringify(payload),{mode:0o600,flag:'wx'});
    const report=command(['import:'+kind,'--input='+file],'importazione '+kind);
    if(!/successfully imported\s+1\s+(credential|workflow)/i.test(report)) fail('Importazione '+kind+' non confermata da n8n.');
  } finally {
    if(existsSync(file)) unlinkSync(file);
    rmdirSync(temp);
  }
}
function promptToken() {
  let value;
  try {
    if(existsSync('/usr/bin/zenity') && process.env.DISPLAY) {
      value=execFileSync('/usr/bin/zenity',['--password','--title=Token di @'+botName()+' · n8n su uculu'],
        {encoding:'utf8',stdio:['ignore','pipe','ignore'],maxBuffer:4096,timeout:1800000});
    }else{
      console.log('Incolla il token di BotFather qui e premi Invio. Il testo resterà nascosto.');
      value=execFileSync('/bin/bash',['--noprofile','--norc','-c','IFS= read -rs -t 1800 v || exit 1; printf %s "$v"'],
        {encoding:'utf8',stdio:['inherit','pipe','inherit'],maxBuffer:4096});
    }
  } catch {fail('Inserimento annullato. Nessuna credenziale modificata.');}
  return value.trim();
}
async function telegramRead(secret,method) {
  if(!['getMe','getWebhookInfo','getUpdates'].includes(method)) fail('Metodo Telegram non previsto.');
  try {
    const response=await fetch(telegram+'/bot'+secret+'/'+method,{
      method:'POST',headers:{'content-type':'application/json'},redirect:'error',
      body:method==='getUpdates'?JSON.stringify({limit:100,timeout:0}):'{}',signal:AbortSignal.timeout(15000)
    });
    if(response.status===401||response.status===404) fail('Token rifiutato da Telegram. Verifica di averlo copiato per intero.');
    if(response.status===409) fail('Un altro servizio sta ricevendo i messaggi del bot. Non ho modificato il collegamento.');
    if(!response.ok) fail('Telegram non disponibile. Riprova tra poco.');
    const data=await response.json();
    if(!data.ok) fail('Telegram non ha confermato la richiesta.');
    return data.result;
  } catch (error) {
    if(error instanceof SetupError) throw error;
    fail('Non ho potuto raggiungere Telegram.');
  }
}
export function privateChat(messages,nonce,now=Date.now()) {
  if(!Array.isArray(messages)||!/^[a-zA-Z0-9_-]{24}$/.test(nonce)) fail('Dati di abbinamento non validi.');
  const chats=new Set();
  for(const {message:m} of messages) {
    if(!m || m.text?.trim()!=='/start '+nonce || m.chat?.type!=='private'|| m.from?.is_bot!==false ||
       !Number.isSafeInteger(m.chat.id) || m.chat.id<=0 || m.chat.id!==m.from.id || m.forward_origin || m.forward_date ||
       !Number.isInteger(m.date) || m.date*1000<now-3600000 || m.date*1000>now+60000) continue;
    chats.add(String(m.chat.id));
  }
  if(chats.size>1) fail('Più chat hanno usato lo stesso link. Nessun messaggio inviato.');
  return [...chats][0]||null;
}
export async function verifyBot(secret,nonce,read=telegramRead,bot=botName()) {
  if(!/^\d{5,18}:[a-zA-Z0-9_-]{24,140}$/.test(secret)) fail('Formato del token non valido. Incolla solo il token del bot.');
  const me=await read(secret,'getMe');
  if(me?.is_bot!==true || me?.username?.toLowerCase()!==bot.toLowerCase()) fail('Il token non appartiene a @'+bot+'.');
  const hook=await read(secret,'getWebhookInfo');
  if(hook?.url!=='') fail('Il bot ha già un webhook. Non ho modificato il servizio esistente.');
  return privateChat(await read(secret,'getUpdates'),nonce);
}
function active(flow) {
  return command(['list:workflow','--active=true','--onlyId'],'verifica pubblicazione')
    .split(/\s+/).includes(flow);
}
async function preflight(){
  if(process.platform!=='linux'||userInfo().username!=='uculu'||!existsSync(cli)||!existsSync(join(data,'.n8n','database.sqlite'))) fail('Ambiente di uculu non riconosciuto.');
  for(const [url,label] of [['http://127.0.0.1:5678/healthz/readiness','n8n'],['http://127.0.0.1:17841/status','StreamTurn']]){
    const ok=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(5000)}).then(r=>r.ok).catch(()=>false);
    if(!ok) fail(label+' non disponibile. Configurazione interrotta.');
  }
  const flows=command(['list:workflow'],'verifica flussi');
  if(!flows.includes('UculuSwitcher001')) fail('Monitor originale non trovato.');
  if((flows.includes(flowName)||flows.includes('Switcher · Avvisi Telegram privati'))&&!existsSync(stateFile)) fail('Flusso Telegram già presente. Nessun duplicato creato.');
  console.log('n8n e StreamTurn attivi. Il monitor esistente rimane invariato.');
}
async function main() {
  process.umask(0o077);
  await preflight();
  if(process.argv[2]==='check'){
    console.log(existsSync('/usr/bin/zenity') && process.env.DISPLAY?'Disponibile la finestra riservata per il token.':'Inserimento protetto da terminale.');
    return;
  }
  if(!['link','status','upgrade'].includes(process.argv[2])) fail('Scegli check, link, status oppure upgrade.');
  if(process.argv[2]==='upgrade' && !existsSync(stateFile)) fail('Manca lo stato di abbinamento.');
  if(process.argv[2]==='status'){
    if(!existsSync(stateFile)) fail('Configurazione non ancora eseguita.');
    const {flow}=JSON.parse(readLocal('setup-state.json'));
    console.log(active(flow)?'Flusso Telegram pubblicato.':'Flusso Telegram non pubblicato.');return;
  }
  let state;
  if(!existsSync(stateFile)){
    const bot=botName();
    const nonce=readLocal('pair.txt').trim();
    console.log('Premi Avvia nel link privato di @'+bot+' prima di inserire il token.');
    console.log('Il token sarà verificato da Telegram e salvato nelle credenziali locali di n8n.');
    let secret=promptToken();
    console.log('Verifico il bot e la chat privata…');
    let chat=await verifyBot(secret,nonce);
    for(let i=0;!chat && i<24;i++){
      if(i===0) console.log('In attesa del messaggio dal link di abbinamento. Premi Avvia sul telefono.');
      await delay(5000);
      chat=privateChat(await telegramRead(secret,'getUpdates'),nonce);
    }
    if(!chat) fail('Link non rilevato. Premi Avvia dal link privato e riprova.');
    console.log('Bot e chat privata verificati. Importo la credenziale in n8n…');
    state={flow:id(),cred:id(),chat};
    importItem('credentials',[{id:state.cred,name:'Telegram · StreamTurn',type:'telegramApi',data:{accessToken:secret,baseUrl:telegram}}]);
    secret='';
    writeFileSync(stateFile,JSON.stringify(state),{mode:0o600,flag:'wx'});
    unlinkSync(join(dir,'pair.txt'));
  }else state=JSON.parse(readLocal('setup-state.json'));
  if(!/^[a-f0-9]{24}$/.test(state.flow)||!/^[a-f0-9]{24}$/.test(state.cred)) fail('Identificativi non validi.');
  if(!active(state.flow)){
    const flow=makeFlow(readLocal('alerts.js'),state.chat,state.cred,state.flow);
    const list=command(['list:workflow','--onlyId'],'elenco flussi');
    const existing=list.split(/\s+/).includes(state.flow);
    if(!existing || process.argv[2]==='upgrade') {
      if(process.argv[2]==='upgrade') {
        if(!existing) fail('Flusso da aggiornare non trovato.');
        const listing=command(['list:workflow'],'verifica del flusso');
        if(!listing.split('\n').some(line=>line.includes(state.flow)&&(line.includes(flowName)||line.includes('Switcher · Avvisi Telegram privati')))) fail('Nome del flusso inatteso.');
      }
      console.log('Importo il flusso con tabella locale e senza invii di prova.');
      importItem('workflow',flow);
      verify(true);
    } else fail('Il flusso è sospeso. Usa upgrade per installare la versione corretta.');
    console.log('Pubblico il flusso degli avvisi privati…');
    command(['publish:workflow','--id='+state.flow],'pubblicazione');
    if(!active(state.flow)) fail('Pubblicazione non confermata.');
  }
  console.log('Flusso pubblicato. Il primo ciclo inizializza la memoria. I successivi inviano solo variazioni.');
}
if(process.argv[1] && fileURLToPath(import.meta.url)===resolve(process.argv[1])) {
  main().catch(err=>{
    console.error(err instanceof SetupError?err.message:'Installazione interrotta senza mostrare dati riservati.');
    process.exitCode=1;
  });
}
