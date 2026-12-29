import {createServer} from 'node:http';
import {readFileSync,existsSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {once} from 'node:events';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {createDevice} from './device.mjs';
import {checkAskell,askellLinked,requestAskellLink,askellLurkActive,setAskellLurk} from './askell.mjs';
import {editor} from './editor.mjs';
import {config,makeSlot,batch,selectForSlot} from './core.mjs';
import {IvanPlayers} from './ivan.mjs';
import {Gaming} from './gaming.mjs';
import {discoverPauses} from './discover-pauses.mjs';
import {createKick} from './kick.mjs';
import {createTwitch} from './twitch.mjs';

const read=file=>readFileSync(new URL(file,import.meta.url),'utf8').replace(/^\uFEFF/,'');
const input=JSON.parse(read('config.json'));
const settings=config(input);
const ask=input.askell;
if(ask?.enabled && !settings.profiles.some(p=>p.profile===ask.profile)) throw Error('Profilo Askell non valido.');
const fourth=ask?.enabled?makeSlot({profile:ask.profile,id:ask.profile+' / askell',platform:'askell'}):null;
const dataFolder=join(homedir(),'.local','share','uculu-switcher');
const mode=process.argv[2]||'demo';
if(!['ivan','check','demo','once','standby'].includes(mode)) throw Error('Modalità sconosciuta.');
const demo=['demo','once'].includes(mode);
const existing=mode==='ivan';
let watch=false,generation=0;
const players=new IvanPlayers({events:changed}), slots=settings.profiles.map(makeSlot);
const unavailable=existing?discoverPauses(slots,join(dataFolder,'discover-pauses.json')):null;
const gaming=new Gaming(players);
function appsReady(){return existsSync(new URL('.env',import.meta.url)) && existsSync(join(dataFolder,'twitch.json'));}
const events=[];
const now=()=>new Date().toISOString();
let updatedAt=now(), round=0, stopping=false;
function log(slot,message) {
  const item={time:now(),id:slot.spec.id,message};
  console.log(item.time,item.id,message);
  events.unshift(item);
  if(events.length>60) events.pop();
}
const clients={};
function configure() {
  const env=existsSync(new URL('.env',import.meta.url)) ? parseEnv(read('.env')):{};
  for(const platform of new Set(slots.map(s=>s.spec.platform))) {
    if(demo) {
      clients[platform]={
        live:async names=>names.filter(name=>['demo_valido','demo_altro',...(round%3===1?['demo_uno','demo_due']:round%3===2?['demo_tre','demo_quattro','demo_kick']:[])].includes(name)),
        discover:async()=>['demo_valido','demo_altro'],
        categories:async()=>['demo_casuale','demo_casuale_2']
      };
      continue;
    }
    const key=platform.toUpperCase();
    if(platform==='kick' && !env.KICK_CLIENT_ID){
      const missing=async()=>{throw Error('Configura l’app Kick con il comando di collegamento.');};
      clients.kick={live:missing,discover:missing};
      continue;
    }
    const raw=platform==='twitch' && !env.TWITCH_CLIENT_SECRET ? createDevice() : (platform==='kick'?createKick:createTwitch)({
      clientId:env[key+'_CLIENT_ID'],clientSecret:env[key+'_CLIENT_SECRET']
    });
    clients[platform]={
      live:raw.live,
      categories:raw.discover,
      verify:(category,pool)=>players.verify(platform,category,pool)
    };
  }
}
const all=fourth?[...slots,fourth]:slots;
function snapshot() {
  let health=null;
  try {health=JSON.parse(readFileSync(join(dataFolder,'health.json'),'utf8'));} catch {}
  return {demo,standby:!demo&&!watch,mode:watch?'watch':'observe',updatedAt,health,
    gaming:existing?gaming.status:null,panelOnly:existing&&players.panelOnly,
    existingProfile:existing?'Ivan':null,browserState:players.phase,browserMessage:players.message,appsReady:appsReady(),
    // Mantiene le due origini pubbliche del monitor n8n e precisa la scelta per il pannello.
    intervalSeconds:demo?10:settings.intervalSeconds,profiles:all.map(slot=>{
      const p={...slot.status};
      if(watch && p.platform==='twitch' && unavailable) p.confirmations=unavailable.recent(slot);
      if(p.source==='open'||p.source==='category') return {...p,source:'fallback',selection:p.source};
      if(p.source==='shared') return {...p,source:'priority',selection:'shared'};
      return p;
    }),events};
}
let edited=false,running=false,rescan=false;
function recheckSoon(){
  rescan=true;
  if(!running) {clearTimeout(timer); timer=setTimeout(()=>cycle().catch(fail),500);}
}
function changed(){
  if(stopping) return;
  generation++;
  watch=players.phase==='linked';
  if(!watch) for(const slot of slots) {
    delete slot.status.playback;
    delete slot.recoveringKick;
  }
  unavailable?.resetSession();
  if(fourth) {
    delete fourth.status.linked;
    delete fourth.status.player;
    delete fourth.status.lurkActive;
    delete fourth.status.lurkPaused;
  }
  gaming.reset();
  clearInterval(healthTimer);
  if(watch) healthTimer=setInterval(health,10000);
  edited=true;
  if(!running){clearTimeout(timer);timer=setTimeout(()=>cycle().catch(fail),100);}
}
let actionBusy=false;
async function session(req,res) {
  const send=(code,v)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(v));};
  if(!existing||req.method!=='POST'||req.headers.origin!=='http://'+req.headers.host||
    req.headers['sec-fetch-site']!=='same-origin'||req.headers['x-switcher']!=='dashboard'||
    req.headers['content-type']!=='application/json') return send(403,{error:'Comando non consentito.'});
  let action,panelOnly;
  try {
    let raw='';
    for await(const part of req){raw+=part;if(raw.length>150) throw Error();}
    ({action,panelOnly=false}=JSON.parse(raw));
    if(typeof panelOnly!=='boolean') throw Error();
  } catch{return send(400,{error:'Richiesta non valida.'});}
  if(actionBusy) return send(409,{error:'Operazione già in corso.'});
  actionBusy=true;
  try {
    if(action==='stop'){
      watch=false;generation++;
      await players.close();changed();
    }else if((action==='lurk-on'||action==='lurk-off') && watch && players.panelOnly && fourth) {
      const current=generation, desired=action==='lurk-on';
      const {status}=fourth;
      if(status.linked!==true || status.target!=='askelll' || status.error || status.lurkActive !== (!desired))
        return send(409,{error:'Stato del lurk cambiato. Controlla il pannello di Askell.'});
      const page=await players.pageFor(fourth.spec).catch(()=>null);
      if(!page || current!==generation || stopping)
        return send(409,{error:'Riquadro Askell non disponibile.'});
      // Una pausa esplicita vale per questa sessione anche se il sito
      // ritarda la conferma o si perde la risposta dopo il clic.
      if(!desired) status.lurkPaused=true;
      const ok=await setAskellLurk(page,desired).catch(()=>false);
      if(current!==generation || stopping) return send(409,{error:'Sessione terminata.'});
      if(ok) {
        status.lurkPaused=!desired;
        status.lurkActive=null;
        status.state=desired?'Attivazione richiesta':'Disattivazione richiesta';
        log(fourth,status.state);
      }
      recheckSoon();
      if(!ok) return send(409,{error:'Comando non confermato. Controlla il sito di Askell prima di riprovare.'});
    }else if(action==='link-askell' && watch && players.panelOnly && fourth) {
      const page=await players.pageFor(fourth.spec).catch(()=>null);
      const ok=await requestAskellLink(page).catch(()=>false);
      if(!ok) return send(409,{error:'Collegamento Askell non confermato. Controlla se si è aperta la finestra Twitch oppure usa Schede visibili.'});
      fourth.status.linked=true;
    }else if(action==='start' && !watch && appsReady()){
      if(running) return send(409,{error:'Controllo in corso. Riprova tra pochi secondi.'});
      configure();
      await players.start(all.map(s=>s.spec),panelOnly);
    }else return send(409,{error:'Verifica le app e lo stato del collegamento.'});
    send(200,{ok:true});
  } catch {send(409,{error:players.message||'Verifica il collegamento di Chrome.'});}
  finally{actionBusy=false;}
}
const edit=editor(settings,ask,slots,demo,slot=>{
  log(slot,'Preferenze salvate');
  edited=true;
  recheckSoon();
});
function serve() {
  const dashboard=read('index.html');
  const ephemeral=mode==='once';
  return createServer((req,res)=>{
    const port=req.socket.localPort;
    if((req.method!=='GET' && !['/config','/session'].includes(req.url))|| !['127.0.0.1:'+port,'localhost:'+port].includes(req.headers.host)
      || (req.headers['sec-fetch-site'] && !['none','same-origin'].includes(req.headers['sec-fetch-site']))) {
      res.writeHead(403);res.end();return;
    }
    if(req.url==='/config') return edit(req,res);
    if(req.url==='/session') return session(req,res);
    if(existing && /^\/slot\/[a-f0-9-]{36}$/.test(req.url)) {
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"});
      return res.end('<title>StreamTurn</title>Collegamento della scheda in corso…');
    }
    const json=req.url==='/status';
    if(!json && req.url!=='/'){res.writeHead(404);res.end();return;}
    res.writeHead(200,{'Content-Type':(json?'application/json':'text/html')+'; charset=utf-8',
      'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-src https://askell.it https://www.askell.it; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"});
    if(json) return res.end(JSON.stringify(snapshot()));
    // Aggiorna il pannello al prossimo caricamento senza interrompere le dirette.
    let html;
    try {html=read('index.html');} catch {html=dashboard;}
    res.end(html);
  }).listen(ephemeral?0:17841,'127.0.0.1');
}
async function scan() {
  round++;
  const current=generation;
  if(!watch&&!demo){
    for (const s of all) Object.assign(s.status,{target:null,source:null,error:null,live:[],checkedAt:now(),state:s===fourth?'Frasi del canale · solo in diretta':s.spec.channels.length+' canali · '+(s.spec.fallback===null?'Discover disattivato':s.spec.platform==='twitch'?'Twitch Gaming':s.spec.fallback)});
    updatedAt=now();
    return;
  }
  if(watch) {
    // Riserva una scheda per ciascuna lista anche quando la lista è offline.
    for(const slot of slots) await players.pageFor(slot.spec);
    for(const slot of slots) players.externalNavigation(slot);
  }
  if(fourth) {
    let result={live:null,state:'Solo controllo delle piattaforme',error:null};
    if(watch) {
      const page=await players.pageFor(fourth.spec).catch(()=>null);
      if(stopping || generation!==current) return;
      const auto=ask.auto===true && !fourth.status.lurkPaused && !actionBusy;
      result=page?await checkAskell(page,auto,ask.monitorVideo===true):{live:null,state:'Askell in attesa',error:'Verifica il riquadro di Askell nel pannello.'};
      const linked=await askellLinked(page);
      const active=page && players.panelOnly && result.live===true ? await askellLurkActive(page) : null;
      if(stopping || generation!==current) return;
      fourth.status.lurkActive=active;
      fourth.status.linked=linked;
      if(page&&fourth.status.linked===null) {
        void page.waitForTimeout(8000).then(async()=>{
          const linked=await askellLinked(page);
          if(current===generation&&players.pages.get(fourth.spec.id)===page) fourth.status.linked=linked;
        }).catch(()=>{});
      }
    }
    else if(demo) result={live:round%3===2,state:round%3===2?'Lurk simulato':'Offline · simulazione',error:null};
    if(fourth.status.state!==result.state) log(fourth,result.state);
    Object.assign(fourth.status,{target:result.live?'askelll':null,state:result.state,player:result.player??null,
      error:result.error,checkedAt:now()});
  }
  const api=batch(slots,clients);
  const badges=watch?gaming.cycle(game=>clients.twitch.categories(game)):null;
  const taken=new Map();
  // Esegue le richieste di piattaforme distinte in parallelo e rispetta l'ordine delle schede Twitch.
  await Promise.all([...new Set(slots.map(s=>s.spec.platform))].map(async platform=>{
    for(const slot of slots.filter(s=>s.spec.platform===platform)) {
      if(stopping||generation!==current) return;
      const {spec,status}=slot;
      const old={...status};
      const key=spec.profile+'-'+platform;
      if(!taken.has(key)) taken.set(key,new Set());
      const occupied=taken.get(key);
      slot.scanning=true;
      try {
        const decision=await selectForSlot(slot,slots,api,badges,occupied);
        if(edited||slot.spec!==spec||current!==generation) continue;
        if(stopping) return;
        // Se una priorità cambia scheda, libera la vecchia prima di aprirla
        // sull'altra, anche se la seconda è ancora in attesa del suo turno.
        if(watch && platform==='twitch' && decision.target) {
          const previous=slots.find(s=>s!==slot && s.spec.platform===platform && s.spec.profile===spec.profile &&
            s.status.target===decision.target);
          if(previous) {
            await players.point(previous,null);
            Object.assign(previous.status,{target:null,source:null,state:'Cambio di canale'});
            if(stopping||edited||current!==generation) continue;
          }
        }
        const state=watch ? await players.point(slot,decision.target).catch(()=>{throw Error('Impossibile aprire la scheda Chrome. Verifica sessione e profilo.');})
          : decision.target ? (demo?'Simulazione':'Diretta disponibile') : 'Nessuna diretta idonea';
        if(old.target!==decision.target || !decision.target) delete status.playback;
        const keepVideoState=old.target===decision.target && status.playback && state==='Diretta selezionata';
        const error=watch && state==='Nessuna diretta idonea' ? decision.error??null : null;
        Object.assign(status,decision,{state:keepVideoState?old.state:state,error});
        const outcome=unavailable?.settle(slot);
        if(outcome) log(slot,outcome);
        if(old.target!==status.target || old.source!==status.source || old.error!==error || !old.checkedAt)
          log(slot,status.target?({priority:'Priorità',shared:'Dall’altra lista',open:'Discover casuale',category:'Diretta nella categoria',fallback:'Drop segnalati'}[status.source]+' · '+status.target):error||state);
      } catch(e) {
        delete status.playback;
        if(['fallback','shared','open','category'].includes(status.source)) {
          if(watch && !stopping) await players.point(slot,null).catch(()=>{});
          Object.assign(status,{source:null,target:null});
        }
        status.error=/Twitch|Kick|player|Chrome/i.test(e.message) && !/https?:|[\\\/]/.test(e.message) ? e.message.slice(0,160) : 'Errore durante il controllo. Riprovo al prossimo ciclo.';
        status.state='Controllo non riuscito';
        if(old.error!==status.error) log(slot,status.error);
      } finally {
        if(slot.recoveringKick && (status.error || slot.recoveringKick!==status.target)) delete slot.recoveringKick;
        if(status.target) occupied.add(status.target);
        status.checkedAt=now();
        slot.scanning=false;
      }
    }
  }));
  badges?.finish();
  updatedAt=now();
}
async function health() {
  const current=generation;
  for(const slot of slots) {
    if(!watch || generation!==current) return;
    if(stopping || slot.scanning || slot.status.error || slot.checking) continue;
    slot.checking=true;
    const {spec,status}=slot, target=status.target;
    try {
      const state=await players.inspect(slot);
      if(stopping || !watch || current!==generation || slot.scanning || slot.spec!==spec ||
         slot.status!==status || status.target!==target || status.error) continue;
      const kick=spec.platform==='kick' && players.panelOnly===true && !!target;
      if(state!==status.state) {
        status.state=state;
        if(unavailable?.pause(slot,state)) {
          if(state==='Conferma richiesta nel browser'){
            log(slot,'Conferma sui contenuti · '+target+' escluso per 1 ora. Cerco un’altra diretta.');
            recheckSoon();
          } else log(slot,state+' · '+target+' escluso da Discover casuale per 1 ora');
        } else if(kick && state==='Ripresa Kick richiesta') {
          slot.recoveringKick=target;
          log(slot,target+' · Video in pausa da almeno 60 secondi. Ripresa richiesta.');
        } else if(/limite|ricaricato|richiesta|ripristinare/.test(state)) log(slot,kick?target+' · '+state:state);
      }
      if(kick && slot.recoveringKick===target && state==='In riproduzione' && status.playback?.seconds>=1) {
        delete slot.recoveringKick;
        log(slot,target+' · Ripresa del video verificata.');
      }
      const outcome=unavailable?.settle(slot);
      if(outcome) log(slot,outcome);
    } catch { if(watch && generation===current && !slot.scanning) slot.status.state='Verifica del player in corso'; }
    finally {slot.checking=false;}
  }
}
let server,timer,healthTimer;
async function cycle() {
  if(running || stopping) return;
  running=true;edited=false;rescan=false;
  try {await scan();} catch(err) {
    if(!existing) throw err;
    for(const slot of all) {
      delete slot.status.playback;
      Object.assign(slot.status,{error:'Verifica il collegamento con Chrome.',checkedAt:now()});
    }
    updatedAt=now();
  } finally {running=false;}
  if(!stopping) timer=setTimeout(()=>cycle().catch(fail),edited||rescan?500:snapshot().intervalSeconds*1000);
}
async function shutdown() {
  if(stopping) return;
  stopping=true;
  clearTimeout(timer);
  clearInterval(healthTimer);
  server?.close();
  await players.close();
}
async function main() {
  if(mode==='check') {
    console.log('Configurazione valida:',slots.map(s=>s.spec.slot+' ('+s.spec.channels.length+')').join(', '));
    return;
  }
  for(const signal of ['SIGINT','SIGTERM','SIGHUP']) process.on(signal,()=>shutdown().then(()=>process.exit(0)));
  if(demo) configure();
  server=serve();
  await once(server,'listening');
  const local='http://127.0.0.1:'+server.address().port;
  console.log('Pannello locale',local);
  if(mode==='once') {
    for(let i=0;i<3;i++) {
      await scan();
      const state=await (await fetch(local+'/status')).json();
      if(state.profiles.some(p=>p.error)||!state.demo) throw Error('Simulazione fallita');
    }
    if(!(await (await fetch(local)).text()).includes('<html')) throw Error('Pannello assente');
    await shutdown();return;
  }
  if(watch) healthTimer=setInterval(health,10000);
  await cycle();
}
async function fail(e) {
  console.error(e.code==='EADDRINUSE'?'Porta locale già in uso. Verifica se StreamTurn è già attivo.':
    e.message.startsWith('Configura')?e.message:'Avvio non riuscito. Controlla Chrome, le dipendenze e il desktop grafico.');
  await shutdown();
  process.exitCode=1;
}
main().catch(fail);
