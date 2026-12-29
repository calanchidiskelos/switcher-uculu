import {readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import {Players,channelAt} from './browser.mjs';
import {kickRewards} from './kick-rewards.mjs';
import {twitchRewards} from './twitch-rewards.mjs';

export const prefix='http://127.0.0.1:17841/slot/';
const profile='Ivan';
const dashboardUrls=new Set(['http://127.0.0.1:17841/','http://localhost:17841/']
  .flatMap(url=>[url,url+'#cards',url+'#askell-site']));
const panelError=reason=>Object.assign(Error(reason),{panel:true});
// Chrome mantiene le pagine senza scheda solo finché esiste la sessione
// che le crea. Usare esclusivamente il contesto del pannello di Ivan.
export class PanelPages {
  constructor(browser) {
    this.browser=browser;
    this.queue=Promise.resolve();
    this.owned=new Map();
  }
  async initialize() {
    const panels=this.browser.contexts().flatMap(c=>c.pages()).filter(page=>dashboardUrls.has(page.url()));
    if(!panels.length || new Set(panels.map(p=>p.context())).size!==1)
      throw panelError('Apri StreamTurn solo in Ivan, poi riprova.');
    this.ctx=panels[0].context();
    this.host=panels[0];
    const cd=await this.ctx.newCDPSession(panels[0]);
    try {
      const {targetInfo}=await cd.send('Target.getTargetInfo');
      if(!dashboardUrls.has(targetInfo.url)||!targetInfo.browserContextId)
        throw panelError('Contesto del pannello non verificato.');
      this.contextId=targetInfo.browserContextId;
    } finally {await cd.detach().catch(()=>{});}
    this.root=await this.browser.newBrowserCDPSession();
  }
  open() {
    const next=this.queue.then(()=>this.create());
    this.queue=next.catch(()=>{});
    return next;
  }
  async create() {
    const root=this.root;
    if(!root || !this.browser.isConnected()) throw panelError('Sessione di Ivan interrotta.');
    const marker=prefix+randomUUID();
    let id, page, complete=false;
    // Chrome classifica le pagine sperimentali senza finestra come "other".
    // Abilita il relativo supporto Playwright solo durante la singola creazione.
    const old=process.env.PW_CHROMIUM_ATTACH_TO_OTHER;
    try {
      process.env.PW_CHROMIUM_ATTACH_TO_OTHER='1';
      try {
        const params={url:marker,hidden:true,background:true,browserContextId:this.contextId};
        ({targetId:id}=await root.send('Target.createTarget',params));
      } catch {
        throw panelError('Questa sessione di Chrome non consente le pagine in background.');
      }
      if(!id) throw panelError('Creazione della pagina in background non confermata.');
      const {targetInfo}=await root.send('Target.getTargetInfo',{targetId:id});
      if(targetInfo.targetId!==id || targetInfo.browserContextId!==this.contextId)
        throw panelError('Il contesto della pagina non corrisponde a Ivan.');
      if(targetInfo.type!=='other') {
        const w=await root.send('Browser.getWindowForTarget',{targetId:id}).catch(()=>null);
        if(w || targetInfo.type!=='page') throw panelError('Chrome non ha creato una pagina senza finestra.');
      }
      const deadline=Date.now()+8500;
      while(this.root===root && this.browser.isConnected() && Date.now()<deadline) {
        page=this.ctx.pages().find(p=>p.url()===marker);
        if(page) break;
        await delay(100);
      }
      if(!page || page.context()!==this.ctx || this.root!==root)
        throw panelError('Pagina in background non disponibile in Playwright.');
      const info=await this.ctx.newCDPSession(page);
      try {
        const verified=(await info.send('Target.getTargetInfo')).targetInfo;
        if(verified.targetId!==id || verified.browserContextId!==this.contextId || verified.url!==marker)
          throw panelError('Impossibile identificare la pagina di StreamTurn.');
      } finally {await info.detach().catch(()=>{});}
      // I contenuti privi di finestra non ereditano sempre dimensioni utili.
      await page.setViewportSize({width:1280,height:800});
      if(this.root!==root || page.isClosed()) throw panelError('Sessione di Ivan interrotta.');
      this.owned.set(page,id);
      page.once('close',()=>this.owned.delete(page));
      complete=true;
      return page;
    } finally {
      if(old===undefined) delete process.env.PW_CHROMIUM_ATTACH_TO_OTHER;
      else process.env.PW_CHROMIUM_ATTACH_TO_OTHER=old;
      if(id && !complete) await root.send('Target.closeTarget',{targetId:id}).catch(()=>{});
    }
  }
  async release(page) {
    const targetId=this.owned.get(page);
    if(!targetId || !this.root) return;
    await this.root.send('Target.closeTarget',{targetId}).catch(()=>{});
    this.owned.delete(page);
  }
  async askellFrame() {
    // Solo il pannello che ha avviato la sessione può ospitare il sito.
    const host=this.host;
    if(!this.root || host.isClosed() || !dashboardUrls.has(host.url())) throw Error('Pannello chiuso.');
    // In sessioni lunghe Playwright può aver già liberato il Frame trovato
    // per nome. Risolvi il documento dall'elemento attuale, senza ricaricarlo.
    const site=await host.locator('iframe#askell-frame[name="switcher-askell"]').elementHandle({timeout:4000});
    const allowed=['https://askell.it/#lurk','https://www.askell.it/#lurk'];
    const root=this.root;
    try {
      await site.evaluate((el,{urls,allowed})=>{
        const section=el.closest('section#askell-site');
        if(!urls.includes(location.href) || !el.isConnected || !section ||
            (el.hasAttribute('src') && !allowed.includes(el.src))) throw Error('Riquadro non verificato.');
        section.hidden=false;
        if(!el.hasAttribute('src')) el.src=allowed[0];
      },{urls:[...dashboardUrls],allowed});
      const frame=await site.contentFrame();
      if(!frame || frame.isDetached() || frame.parentFrame()!==host.mainFrame())
        throw Error('Riquadro non disponibile.');
      // Un Frame ricreato da contentFrame può non avere page() per waitForURL.
      const ready=await frame.waitForFunction(urls=>urls.includes(location.href) &&
        document.readyState!=='loading',allowed,{timeout:15000,polling:150});
      await ready.dispose();
      if(!root || root!==this.root || host!==this.host || host.isClosed() || !dashboardUrls.has(host.url()) ||
          frame.isDetached() || !allowed.includes(frame.url()) || await site.contentFrame()!==frame)
        throw Error('Riquadro cambiato.');
      return frame;
    } finally {await site.dispose().catch(()=>{});}
  }
  async close() {
    const root=this.root;
    this.root=null;
    if(this.host && !this.host.isClosed() && dashboardUrls.has(this.host.url())){
      await this.host.evaluate(urls=>{
        if(!urls.includes(location.href)) return;
        const area=document.getElementById('askell-site');
        if(area) {area.hidden=true;area.querySelector('#askell-frame')?.removeAttribute('src');}
      },[...dashboardUrls]).catch(()=>{});
    }
    if(root) await root.detach().catch(()=>{});
    this.owned.clear();
  }
}
export function confirmProfile(info) {
  if(info?.profile?.info_cache?.Default?.name!==profile)
    throw Error('Il profilo Default non corrisponde a Ivan.');
}
async function checkProfile() {
  const file=join(homedir(),'.config','google-chrome','Local State');
  confirmProfile(JSON.parse(await readFile(file,'utf8')));
}
function launch(urls,newWindow) {
  if(!urls.length || urls.some(url=>!url.startsWith(prefix))) throw Error('Destinazione non consentita');
  return new Promise((resolve,reject)=>{
    const args=['--profile-directory=Default',...(newWindow?['--new-window']:[]),...urls];
    const env={...process.env,XDG_CONFIG_HOME:join(homedir(),'.config')};
    delete env.CHROME_USER_DATA_DIR;
    delete env.CHROME_CONFIG_HOME;
    const child=execFile('/usr/bin/google-chrome',args,{timeout:10000,env},err=>err?reject(err):resolve());
    child.stdin.end();
  });
}
export function stillOwned(spec,url) {
  if(url==='about:blank'||url.startsWith(prefix)) return true;
  if(spec.platform==='askell') return ['https://askell.it/#lurk','https://www.askell.it/#lurk'].includes(url);
  return !!channelAt(spec.platform,url);
}

export class IvanPlayers extends Players {
  constructor(offline={}) {
    super();
    this.check=offline.check||checkProfile;
    this.launch=offline.launch||launch;
    this.connect=offline.connect||(()=>createRequire(import.meta.url)('playwright-core').chromium.connectOverCDP(
      'remote-debugging://chrome',{noDefaults:true,timeout:85000}));
    this.events=offline.events||(()=>{});
    this.specs=new Map();
    this.pendingPages=new Map();
    this.temporary=new Set();
    this.queue=Promise.resolve();
    this.phase='standby';
    this.panelOnly=true;
    this.panel=null;
    this.message='Apri il pannello nel profilo Ivan. Il collegamento parte solo quando lo chiedi.';
  }
  async start(specs,panelOnly=false) {
    if(this.phase==='connecting'||this.browser) throw Error('Sessione già presente.');
    this.panelOnly=panelOnly;
    this.phase='connecting';
    this.message='Conferma la richiesta di Chrome sul desktop di Ivan entro 85 secondi.';
    try {
      await this.check();
      const browser=await this.connect();
      this.browser=browser;
      browser.once('disconnected',()=>{
        if(this.browser!==browser) return;
        this.browser=null;
        this.panel?.close().catch(()=>{});this.panel=null;
        this.phase='disconnected';
        this.message='Collegamento interrotto. Verifica le schede rimaste aperte prima di ricollegare.';
        this.pages.clear();this.health.clear();this.ctx=null;this.specs.clear();this.pendingPages.clear();this.temporary.clear();
        this.events();
      });
      if(panelOnly) {
        this.panel=new PanelPages(browser);
        await this.panel.initialize();
        this.ctx=this.panel.ctx;
      }
      await this.open(specs,true);
      if(this.browser!==browser) throw Error();
      this.phase='linked';
      this.message=panelOnly?'Ivan collegato. Le pagine delle dirette e i controlli Drop lavorano in background.':'Ivan collegato. Accedi ai siti che lo richiedono.';
      this.events();
    } catch (error) {
      await this.close();
      this.phase='error';
      this.message=error?.panel ? error.message+' Puoi scegliere Schede visibili.' : 'Verifica che il profilo Ivan sia aperto e che Chrome consenta il collegamento locale. Riprova dal pannello.';
      this.events();
      throw Error(this.message);
    }
  }
  async open(specs,newWindow=false) {
    const browser=this.browser;
    if(!browser?.isConnected()) throw Error('Chrome non collegato.');
    await this.check();
    if(this.panelOnly) {
      const panel=this.panel;
      if(!panel || panel.browser!==browser) throw Error('Sessione di Ivan interrotta.');
      const opened=[];
      for (const spec of specs) {
        if(spec.platform==='askell') {
          this.specs.set(spec.id,spec);
          continue;
        }
        const page=await panel.open();
        if(this.browser!==browser || this.panel!==panel) throw Error('Sessione di Ivan interrotta.');
        this.pages.set(spec.id,page);
        this.specs.set(spec.id,spec);
        this.health.delete(spec.id);
        page.on('crash',()=>panel.release(page).catch(()=>{}));
        await page.goto('about:blank',{timeout:6000});
        opened.push(page);
      }
      return opened;
    }
    const markers=specs.map(()=>prefix+randomUUID());
    await this.launch(markers,newWindow);
    const deadline=Date.now()+12000;
    while(Date.now()<deadline && browser===this.browser && browser.isConnected()){
      // Nessuna adozione di schede preesistenti, neppure se vuote o sul canale desiderato.
      const pages=browser.contexts().flatMap(c=>c.pages());
      const matches=markers.map(url=>pages.filter(p=>p.url()===url));
      if(matches.every(a=>a.length===1)) {
        const created=matches.map(a=>a[0]);
        if(new Set(created.map(p=>p.context())).size!==1) throw Error('Profili diversi.');
        if(this.ctx && this.ctx!==created[0].context()) throw Error('Il profilo è cambiato.');
        this.ctx=created[0].context();
        for(const [i,page] of created.entries()){
          const spec=specs[i];
          if(page.url()!==markers[i]) throw Error('Scheda non confermata.');
          if(spec.temporary) this.temporary.add(page);
          else {
            this.pages.set(spec.id,page);
            this.specs.set(spec.id,spec);
            this.health.delete(spec.id);
            page.on('crash',()=>page.close().catch(()=>{}));
          }
        }
        await Promise.all(created.map(p=>p.goto('about:blank',{timeout:6000})));
        return created;
      }
      await delay(150);
    }
    throw Error('Chrome non ha confermato le schede di Ivan.');
  }
  async pageFor(spec) {
    if(this.phase!=='linked'||!this.browser?.isConnected()) throw Error('Chrome non collegato.');
    if(this.panelOnly && spec.platform==='askell' && this.specs.has(spec.id)) {
      const panel=this.panel;
      const frame=await panel.askellFrame();
      if(panel!==this.panel || this.phase!=='linked') throw Error('Sessione di Ivan interrotta.');
      this.pages.set(spec.id,frame);
      return frame;
    }
    const current=this.pages.get(spec.id);
    if(current&&!current.isClosed()) return current;
    if(!this.specs.has(spec.id)) throw Error('Scheda non prevista.');
    if(!this.pendingPages.has(spec.id)){
      const pending=this.open([spec]).then(a=>a[0]).finally(()=>this.pendingPages.delete(spec.id));
      this.pendingPages.set(spec.id,pending);
    }
    return this.pendingPages.get(spec.id);
  }
  async consult(read,language='it-IT,it;q=0.9') {
    const session=this.browser;
    // Una sola scheda di consultazione temporanea, sempre nella finestra di Ivan.
    const task=async()=>{
      if(!session||session!==this.browser||this.phase!=='linked'||!this.ctx) throw Error('Chrome non collegato.');
      await this.check();
      const context=this.ctx;
      if(!context || ![...this.pages.values()].some(p=>p.isClosed && !p.isClosed()&&p.context()===context))
        throw Error('Verifica il profilo Chrome Ivan.');
      const panel=this.panel;
      const page=this.panelOnly ? await panel.open() : await context.newPage({background:true});
      if(session!==this.browser || page.context()!==this.ctx) {
        await page.close().catch(()=>{});
        throw Error('Il profilo Chrome è cambiato.');
      }
      this.temporary.add(page);
      try {
        await page.setExtraHTTPHeaders({'Accept-Language':language});
        return await read(page);
      } finally {
        this.temporary.delete(page);
        if(panel) await panel.release(page);
        else if(!page.isClosed() && /^(about:blank$|chrome-error:|https:\/\/(?:www\.twitch\.tv\/(?:directory\/|drops\/(?:inventory|campaigns)(?:[?#/]|$))|kick\.com\/(?:category|browse|drops)\/))/.test(page.url()))
          await page.close().catch(()=>{});
      }
    };
    const previous=this.queue;
    this.queue=previous.then(task,task);
    return this.queue;
  }
  async verify(platform,category,names) {
    if(!names.length) return [];
    return this.consult(page=>(platform==='kick'?kickRewards:twitchRewards)(page,category,names),'en-US,en;q=0.9');
  }
  async close() {
    const current=this.browser;
    const panel=this.panel;
    this.panel=null;
    this.browser=null;
    this.phase='standby';
    this.message='Automazione in pausa. Chrome e le altre schede restano aperti.';
    const owned=panel?[]:[...this.pages.entries()].filter(([id,p])=>!p.isClosed()&&stillOwned(this.specs.get(id),p.url())).map(([,p])=>p);
    this.pages.clear();this.specs.clear();this.pendingPages.clear();this.health.clear();this.ctx=null;
    if(panel) await panel.close();
    else await Promise.allSettled([...owned,...this.temporary].map(page=>page.close()));
    this.temporary.clear();
    // Se il browser è collegato con connectOverCDP, close scollega il client.
    if(current) await current.close().catch(()=>{});
  }
}
