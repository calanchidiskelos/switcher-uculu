import {execFileSync} from 'node:child_process';
import {readFileSync,mkdtempSync,existsSync,unlinkSync,rmdirSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {homedir,userInfo} from 'node:os';
const home=homedir();
const base=join(home,'.local/share/switcher-n8n');
const cwd=join(base,'data');
const cli=join(base,'app/node_modules/n8n/bin/n8n');
const env={HOME:home,PATH:dirname(process.execPath)+':/usr/bin:/bin',LANG:'C.UTF-8',TZ:'Europe/Rome',
  GENERIC_TIMEZONE:'Europe/Rome',N8N_USER_FOLDER:cwd,DB_TYPE:'sqlite',N8N_DIAGNOSTICS_ENABLED:'false',
  N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS:'true',N8N_LISTEN_ADDRESS:'127.0.0.1',
  N8N_SSRF_PROTECTION_ENABLED:'true',N8N_SSRF_ALLOWED_IP_RANGES:'127.0.0.1/32',
  N8N_RUNNERS_BROKER_LISTEN_ADDRESS:'127.0.0.1',N8N_BLOCK_ENV_ACCESS_IN_NODE:'true'};
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
export function verify(beforePublish=false){
  if(userInfo().username!=='uculu'||!existsSync('setup-state.json')) throw Error();
  const {flow,cred,chat}=JSON.parse(readFileSync('setup-state.json','utf8'));
  if(!/^[a-f0-9]{24}$/.test(flow)) throw Error();
  const temp=mkdtempSync('/run/user/'+process.getuid()+'/monitor-tg-');
  const out=join(temp,'flow.json');
  try{
    execFileSync(process.execPath,[cli,'export:workflow','--id='+flow,'--output='+out],
      {env,cwd,stdio:['ignore','pipe','pipe'],timeout:70000});
    const obj=JSON.parse(readFileSync(out,'utf8'));
    const current=Array.isArray(obj)?obj[0]:obj;
    if(current.id!==flow) throw Error();
    const send=current.nodes.find(n=>n.type==='n8n-nodes-base.telegram');
    const confirmed=send?.credentials?.telegramApi?.id===cred && send?.parameters?.chatId===chat &&
      send?.parameters?.operation==='sendMessage' && !send?.disabled && !send?.continueOnFail && !send?.onError;
    const noTest=!/provaCompletata|getWorkflowStaticData|Test riuscito/.test(JSON.stringify(current.nodes));
    const ops=current.nodes.filter(n=>n.type==='n8n-nodes-base.dataTable').map(n=>n.parameters.operation);
    const protectedFlow=ops.join(',')==='create,get,upsert' && noTest && current.nodes.length===9 &&
      current.connections['Solo variazioni']?.main[0][0]?.node===send?.name;
    console.log('Workflow pubblicato:',Boolean(current.active||current.activeVersionId));
    console.log('Invio attivo, bot e destinazione corretti:',confirmed);
    console.log('Memoria persistente, filtro attivo, nessun test programmato:',protectedFlow);
    if(!protectedFlow||!confirmed||(!beforePublish && !(current.active||current.activeVersionId))) throw Error('Verifica non riuscita.');
  }finally{if(existsSync(out))unlinkSync(out);rmdirSync(temp);}
}
if(process.argv[1] && fileURLToPath(import.meta.url)===resolve(process.argv[1])) {
  process.umask(0o077);
  try{verify();}catch {console.error('Verifica non riuscita.');process.exitCode=1;}
}
