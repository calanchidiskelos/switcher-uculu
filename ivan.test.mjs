import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {runInNewContext} from 'node:vm';
import {IvanPlayers,confirmProfile,prefix,stillOwned} from './ivan.mjs';
import {requestAskellLink} from './askell.mjs';
const specs=['twitch','twitch','kick','askell'].map((platform,i)=>({platform,id:'uculu-'+i}));
function fake() {
  const b=new EventEmitter();
  const tabs=[],added=[];
  const ctx={pages:()=>tabs.filter(x=>!x.isClosed())};
  b.contexts=()=>[ctx];
  b.isConnected=()=>true;
  b.close=async()=>b.emit('disconnected');
  function add(url){
    let closed=false;
    const page={url:()=>url,context:()=>ctx,goto:async next=>{url=next},isClosed:()=>closed,on(){},close:async()=>{closed=true}};
    tabs.push(page);return page;
  }
  const user=['about:blank','http://localhost:5678/assistant','https://www.twitch.tv/askelll','https://askell.it/#lurk'].map(add);
  const p=new IvanPlayers({check:async()=>{},connect:async()=>b,launch:async urls=>{for(const u of urls){assert.ok(u.startsWith(prefix));added.push(add(u))}}});
  return {p,b,user,added};
}
// Esegue le verifiche di Playwright sul solo DOM in memoria.
function panelHost(ctx) {
  const main={};
  const site={
    dashboard:'http://127.0.0.1:17841/',url:'https://askell.it/#lurk',parent:main,
    writes:[],handles:0,released:0,ready:0,readyReleased:0,navigations:0,
  };
  const section={hidden:true,querySelector:s=>s==='#askell-frame'?element:null};
  const element={
    isConnected:true,closest:s=>s==='section#askell-site'?section:null,
    hasAttribute:key=>key==='src'&&site.src!==undefined,
    get src(){return site.src;},set src(url){site.writes.push(url);site.src=url;},
    removeAttribute(key){if(key==='src') delete site.src;},
  };
  const navigate=async()=>{site.navigations++;};
  const frame={
    parentFrame:()=>site.parent,isDetached:()=>!!site.detached,url:()=>site.url,
    page:()=>undefined,goto:navigate,reload:navigate,
    waitForURL:async()=>assert.fail('Il frame recuperato non ha page()'),
    async waitForFunction(fn,urls,{timeout}) {
      assert.ok(timeout>0 && timeout<=15000);
      const check=readyState=>runInNewContext('('+fn+')(urls)',{
        urls,location:{href:site.url},document:{readyState},
      });
      assert.equal(check('loading'),false);
      if(!check('interactive')) throw Error('Documento non pronto.');
      await site.onReady?.();
      site.ready++;
      return {async dispose(){site.readyReleased++;}};
    },
  };
  site.frame=frame;
  const base={
    url:()=>site.dashboard,context:()=>ctx,isClosed:()=>!!site.closed,mainFrame:()=>main,
    frame:({name})=>name==='switcher-askell'?frame:null,goto:navigate,reload:navigate,
    locator(selector) {
      assert.equal(selector,'iframe#askell-frame[name="switcher-askell"]');
      return {async elementHandle() {
        site.handles++;
        return {
          evaluate:(fn,input)=>runInNewContext('('+fn+')(element,input)',{
            element,input,location:{href:site.dashboard},
          }),
          contentFrame:async()=>site.frame,
          async dispose(){site.released++;},
        };
      }};
    },
    evaluate:async(fn,urls)=>runInNewContext('('+fn+')(urls)',{
      urls,location:{href:site.dashboard},document:{getElementById:id=>id==='askell-site'?section:null},
    }),
  };
  return {base,site,element,section};
}
function singlePanel({reject=false,wrong=false,window=false}={}) {
  const {p,b,user,added}=fake();
  const ctx=b.contexts()[0];
  const hidden=new Map();
  const ids=new Map();
  const calls=[];
  let detached=false,seq=0;
  const original=ctx.pages;
  const {base,site,element,section}=panelHost(ctx);
  ctx.pages=()=>[...original(),base,...hidden.values()];
  ctx.newCDPSession=async page=>({
    async send(name) {
      assert.equal(name,'Target.getTargetInfo');
      return {targetInfo:{targetId:page===base?'panel':ids.get(page),url:page.url(),browserContextId:'ivan'}};
    },async detach(){}
  });
  const close=id=>{const page=hidden.get(id);hidden.delete(id);page?.emit('close');};
  b.newBrowserCDPSession=async()=>({
    async send(name,params) {
      if(name==='Target.createTarget'){
        calls.push(params);
        assert.ok(params.url.startsWith(prefix));
        assert.deepEqual(params,{hidden:true,background:true,browserContextId:'ivan',url:params.url});
        if(reject) throw Error('Not supported');
        const id='id'+ ++seq;
        let url=params.url;
        const page=Object.assign(new EventEmitter(),{
          url:()=>url,context:()=>ctx,async goto(next){url=next;},isClosed:()=>!hidden.has(id),
          async close(){close(id);},async setViewportSize(size){assert.equal(size.width,1280);},
          async setExtraHTTPHeaders(){},
        });
        ids.set(page,id);hidden.set(id,page);
        return {targetId:id};
      }
      if(name==='Target.getTargetInfo') return {targetInfo:{
        targetId:params.targetId,browserContextId:wrong?'estraneo':'ivan',type:window?'page':'other'
      }};
      if(name==='Browser.getWindowForTarget') return {windowId:3};
      if(name==='Target.closeTarget') {assert.ok(hidden.has(params.targetId));close(params.targetId);return {};}
      throw Error('Comando inatteso');
    },
    async detach(){detached=true;for(const id of hidden.keys()) close(id);}
  });
  return {p,b,user,added,hidden,calls,site,element,section,detached:()=>detached};
}
test('Solo pannello tiene tre pagine nel contesto corretto, integra Askell e nasconde anche Discover',async()=>{
  const {p,added,hidden,user,calls,detached}=singlePanel();
  const prior=process.env.PW_CHROMIUM_ATTACH_TO_OTHER;
  await p.start(specs,true);
  assert.equal(p.phase,'linked');assert.equal(p.panelOnly,true);
  assert.equal(added.length,0);assert.equal(hidden.size,3);
  assert.equal(await p.pageFor(specs[3]),p.panel.host.frame({name:'switcher-askell'}));
  const value=await p.consult(async page=>{
    assert.equal(hidden.size,4);
    await page.goto('https://www.twitch.tv/drops/inventory');
    return 42;
  });
  assert.equal(value,42);assert.equal(hidden.size,3);
  await assert.rejects(p.consult(()=>{throw Error('offline')}));
  assert.equal(hidden.size,3);
  const first=await p.pageFor(specs[0]);
  await first.close();
  const [a,c]=await Promise.all([p.pageFor(specs[0]),p.pageFor(specs[0])]);
  assert.equal(a,c);assert.notEqual(first,a);assert.equal(hidden.size,3);
  assert.equal(calls.length,6);
  assert.equal(process.env.PW_CHROMIUM_ATTACH_TO_OTHER,prior);
  await p.close();assert.ok(detached());assert.equal(hidden.size,0);
  assert.ok(user.every(t=>!t.isClosed()));assert.equal(added.length,0);
});
test('Askell recupera dal DOM il frame liberato da Playwright senza ricaricare il sito né aprire schede',async()=>{
  const {p,site,section,added,calls}=singlePanel();
  site.dashboard+='#askell-site';
  await p.start([specs[3]],true);
  const prior=await p.pageFor(specs[3]);
  assert.equal(section.hidden,false);
  site.frame={...prior};
  prior.evaluate=prior.waitForFunction=async()=>{throw Error('The object has been collected to prevent unbounded heap growth.');};
  assert.equal(p.panel.host.frame({name:'switcher-askell'}),prior);
  assert.equal(prior.isDetached(),false);
  site.dashboard='http://127.0.0.1:17841/#cards';
  assert.equal(await p.pageFor(specs[3]),site.frame);
  assert.equal(p.pages.get(specs[3].id),site.frame);
  assert.deepEqual(site.writes,['https://askell.it/#lurk']);
  assert.equal(site.navigations,0);
  assert.equal(site.released,2);assert.equal(site.readyReleased,2);
  assert.equal(added.length,0);assert.equal(calls.length,0);
  await p.close();
  assert.equal(section.hidden,true);assert.equal(site.src,undefined);
});
test('Askell accetta il sito www già caricato solo nel pannello locale previsto',async()=>{
  const {p,site}=singlePanel();
  site.dashboard='http://localhost:17841/#cards';
  site.url=site.src='https://www.askell.it/#lurk';
  await p.start([specs[3]],true);
  assert.equal(await p.pageFor(specs[3]),site.frame);
  for(const url of ['http://localhost:17841/#altro','http://localhost:17841/?x=1#cards','http://example.net:17841/#cards']){
    site.dashboard=url;
    await assert.rejects(p.pageFor(specs[3]),/Pannello chiuso/);
  }
  assert.equal(site.handles,1);assert.deepEqual(site.writes,[]);
  await p.close();
});
test('Askell scarta riquadri estranei, staccati o cambiati durante il caricamento e rilascia gli handle',async()=>{
  for(const [change,expected] of [
    [({element})=>{element.isConnected=false;},/non verificato/],
    [({site})=>{site.src='https://example.net/#lurk';},/non verificato/],
    [({site})=>{site.frame=null;},/non disponibile/],
    [({site})=>{site.parent={};},/non disponibile/],
    [({site})=>{site.detached=true;},/non disponibile/],
    [({site})=>{site.url='https://askell.it/?x=1#lurk';},/non pronto/],
    [({site})=>{site.onReady=()=>{site.url='https://example.net/#lurk';};},/cambiato/],
    [({site})=>{site.onReady=()=>{site.detached=true;};},/cambiato/],
    [({site})=>{site.onReady=()=>{site.frame={...site.frame};};},/cambiato/],
    [({site})=>{site.onReady=()=>{site.closed=true;};},/cambiato/],
    [({site,p})=>{site.onReady=()=>p.close();},/cambiato/],
  ]){
    const fixture=singlePanel();
    const {p,site,added,calls}=fixture;
    site.src=site.url;
    await p.start([specs[3]],true);
    change(fixture);
    await assert.rejects(p.pageFor(specs[3]),expected);
    assert.equal(p.pages.has(specs[3].id),false);
    assert.equal(site.released,1);assert.equal(site.readyReleased,site.ready);
    assert.deepEqual(site.writes,[]);assert.equal(site.navigations,0);
    assert.equal(added.length,0);assert.equal(calls.length,0);
    await p.close();
  }
});
test('Se Chrome non supporta la modalità o il contesto è diverso non ripiega su schede visibili',async()=>{
  for(const opts of [{reject:true},{wrong:true},{window:true}]) {
    const {p,added,user,hidden,detached}=singlePanel(opts);
    await assert.rejects(p.start(specs,true));
    assert.equal(p.phase,'error');assert.equal(hidden.size,0);
    assert.equal(added.length,0);assert.ok(detached());assert.ok(user.every(t=>!t.isClosed()));
    assert.match(p.message,/Schede visibili/);
  }
});
test('Senza il pannello nel profilo la modalità in background non parte',async()=>{
  const {p,added}=fake();
  await assert.rejects(p.start(specs,true));
  assert.equal(added.length,0);assert.match(p.message,/StreamTurn/);
});
test('Collegamento Askell solo su richiesta con pulsante univoco del sito, senza leggere credenziali',async()=>{
  let clicks=0,buttons=2,linked=false,url='https://example.net/';
  const page={isClosed:()=>false,url:()=>url,evaluate:async()=>linked,locator:()=>({getByText:()=>({
    count:async()=>buttons,click:async()=>{clicks++;linked=true;}
  })})};
  assert.equal(await requestAskellLink(page),false);
  url='https://askell.it/#lurk';
  assert.equal(await requestAskellLink(page),false);
  buttons=1;
  assert.equal(await requestAskellLink(page),true);
  assert.equal(await requestAskellLink(page),false);
  assert.equal(clicks,1);
});
test('Solo Default con nome Ivan',()=>{
  assert.throws(()=>confirmProfile({profile:{info_cache:{Default:{name:'Altro'}}}}));
  assert.doesNotThrow(()=>confirmProfile({profile:{info_cache:{Default:{name:'Ivan'}}}}));
});
test('Nessuna adozione o chiusura di schede utente. Riapertura solo per la scheda mancante',async()=>{
  const {p,user,added}=fake();
  assert.equal(added.length,0);
  await p.start(specs);assert.equal(p.phase,'linked');assert.equal(added.length,4);
  for(const [i,spec] of specs.entries()) assert.equal(await p.pageFor(spec),added[i]);
  await added[0].close();
  const [a,b]=await Promise.all([p.pageFor(specs[0]),p.pageFor(specs[0])]);
  assert.equal(a,b);assert.equal(added.length,5);
  await added[1].goto('https://www.twitch.tv/drops/inventory');
  await p.close();
  assert.equal(added[1].isClosed(),false);assert.equal(added[4].isClosed(),true);
  assert(user.every(t=>!t.isClosed()));assert.equal(p.phase,'standby');
});
test('Se Chrome si disconnette non viene forzata una nuova connessione',async()=>{
  const {p,b,added}=fake();await p.start(specs);b.emit('disconnected');
  await assert.rejects(p.pageFor(specs[0]));assert.equal(p.phase,'disconnected');assert.equal(added.length,4);
});
test('Il primo ricollegamento manuale usa il nuovo contesto di Ivan',async()=>{
  const {p,b,added}=fake();
  await p.start(specs);b.emit('disconnected');
  const next=fake();
  p.connect=next.p.connect;p.launch=next.p.launch;
  await p.start(specs);
  assert.equal(p.phase,'linked');assert.equal(next.added.length,4);
  assert.equal(await p.pageFor(specs[0]),next.added[0]);
  assert.ok(added.every(page=>!page.isClosed()));
  await p.close();
});
test('Un rifiuto non apre schede',async()=>{
  const {p,added}=fake();p.connect=async()=>{throw Error('refused')};
  await assert.rejects(p.start(specs));assert.equal(p.phase,'error');assert.equal(added.length,0);
});
test('Esclude pagine terze e destinazioni fuori piattaforma',()=>{
  assert.equal(stillOwned(specs[0],'https://kick.com/demo_tv'),false);
  assert.equal(stillOwned(specs[3],'https://askell.it/#lurk'),true);
  assert.equal(stillOwned(specs[3],'https://example.com/'),false);
});
test('Discover apre una pagina in background di Ivan per volta e la richiude anche in errore',async()=>{
  const {p,added,user}=fake();
  await p.start(specs);
  const opened=[];
  p.ctx.newPage=async options=>{
    assert.deepEqual(options,{background:true});
    assert.ok(opened.every(page=>page.isClosed()));
    let closed=false;
    const page={isClosed:()=>closed,context:()=>p.ctx,close:async()=>{closed=true},
      setExtraHTTPHeaders:async()=>{},url:()=> 'https://www.twitch.tv/drops/inventory'};
    opened.push(page);return page;
  };
  const first=p.consult(async()=>{throw Error('offline')});
  const second=p.consult(async()=>42);
  await assert.rejects(first);
  assert.equal(await second,42);
  assert.equal(opened.length,2);
  assert.ok(opened.every(page=>page.isClosed()));
  assert.equal(p.temporary.size,0);
  assert.ok([...user,...added].every(page=>!page.isClosed()));
  await p.close();
});
