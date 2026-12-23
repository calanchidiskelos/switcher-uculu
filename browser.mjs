import {bases,validName} from './core.mjs';
import {checkQuality} from './quality.mjs';

export function channelAt(platform,raw) {
  try {
    const u=new URL(raw);
    if(![bases[platform], platform==='twitch'?'https://twitch.tv/':'https://www.kick.com/'].includes(u.origin+'/')) return null;
    const name=u.pathname.match(/^\/([a-z0-9_-]+)\/?$/i)?.[1]?.toLowerCase();
    return validName(platform,name)?name:null;
  } catch {return null;}
}

export function videoStatus({platform,name,points,randomDiscover=false,kickPanel=false,retry}) {
  if(location.pathname.toLowerCase().replace(/\/$/,'')!=='/'+name) return {state:'Altro canale'};
  const twitch=platform==='twitch';
  if(twitch && !['https://www.twitch.tv','https://twitch.tv'].includes(location.origin)) return {state:'Altro canale'};
  if(kickPanel && (platform!=='kick' || !['https://kick.com','https://www.kick.com'].includes(location.origin)))
    return {state:'Altro canale'};
  const player=document.querySelector(twitch?'[data-a-target="video-player"]':'#injected-channel-player');
  const visible=e=>e && e.getClientRects().length && !e.closest('[inert],[hidden],[aria-hidden=true]') && !e.disabled;
  const info={};
  if(twitch) {
    const shown=e=>visible(e) && e.getAttribute('aria-disabled')!=='true' &&
      e.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})!==false;
    const banner=document.querySelector('[data-a-target="consent-banner"]');
    info.cookieBanner='absent';
    if(shown(banner)) {
      info.cookieBanner='visible';
      // Solo il pulsante di rifiuto del banner Twitch. Le altre scelte restano manuali.
      const buttons=[...banner.querySelectorAll('button')].filter(b=>{
        if(!shown(b)) return false;
        const label=(b.innerText??b.textContent??'').trim();
        const target=b.getAttribute('data-a-target')||'';
        const aria=b.getAttribute('aria-label')?.trim();
        return /^(rifiuta|reject)$/i.test(label) && (!aria || /^(rifiuta|reject)$/i.test(aria)) &&
          !/(accept|allow|agree|custom|manage|settings|prefer)/i.test(target);
      });
      if(buttons.length===1 && !buttons[0].dataset.switcherDeclined) {
        buttons[0].dataset.switcherDeclined='1';
        buttons[0].click();
        info.cookieBanner='declined';
      }
    }
    info.classification=!!shown(document.querySelector('[data-a-target="content-classification-gate-overlay-start-watching-button"]'));
    info.document=performance.timeOrigin;
    if(randomDiscover && player?.getClientRects && shown(player) && !info.classification) {
      // Solo il messaggio visibile nel lettore. Non leggere la chat o il resto della pagina.
      const notice=(player.innerText||'').replace(/\s+/g,' ');
      info.unavailable=/\b(?:errore|error)\s*#\s*3\b/i.test(notice) &&
        /\b(?:proxy|unblocker)\b/i.test(notice) && /\b(?:contenuto premium|premium content)\b/i.test(notice);
    }
  } else if(visible(document.querySelector('#injected-channel-player button[data-testid="mature"], #onetrust-banner-sdk'))) {
    return {state:'Conferma richiesta nel browser'};
  }
  if(points && twitch && !info.classification) {
    const button=document.querySelector('button:has(.claimable-bonus__icon)');
    if(visible(button) && button.getAttribute('aria-disabled')!=='true' && !button.dataset.switcherBonus) {
      button.dataset.switcherBonus='1';
      button.click();
    }
  }
  const v=player?.querySelector('video');
  // Solo nella pagina Kick senza scheda, mai nelle schede visibili. Il simbolo
  // distingue anche un nuovo video allo stesso istante nello stesso documento.
  if(kickPanel && v?.paused && v.played.length && !v.error && !v.ended && !v.seeking &&
      Number.isFinite(v.currentTime) && v.currentTime>=0 && player.querySelectorAll('video').length===1) {
    const prompts='#injected-channel-player button[data-testid="mature"], #onetrust-banner-sdk, dialog[open], [role="dialog"], [aria-modal="true"]';
    if([...document.querySelectorAll(prompts)].some(visible)) return {state:'Conferma richiesta nel browser'};
    const key=Symbol.for('switcher.kick.video');
    if(!v[key] || v[key].src!==v.currentSrc)
      Object.defineProperty(v,key,{configurable:true,value:{src:v.currentSrc,id:crypto.randomUUID()}});
    const pause={id:v[key].id,time:v.currentTime,document:performance.timeOrigin};
    if(!retry) return {state:'In pausa',pause};
    // Ripeti tutte le verifiche nello stesso passaggio che chiede la ripresa.
    if(retry.id===pause.id && retry.document===pause.document && retry.time===pause.time) {
      if(retry.reload) return {reload:true};
      v.play().catch(()=>{});
      return {state:'Ripresa Kick richiesta'};
    }
  }
  if(retry) return {state:'Verifica riproduzione'};
  if(!v || v.error || v.ended) return {...info,state:'Player in attesa',check:true};
  if(v.paused && (info.classification || info.unavailable || v.played.length)) return {...info,state:'In pausa'};
  if(v.paused) {
    const button=player.querySelector(twitch?'button[data-a-target="player-overlay-play-button"]':'button[data-slot="button"]:has(svg[data-ds-icon="Play"])');
    if(visible(button)) button.click();
    else v.play().catch(()=>{});
    return {...info,state:'Avvio video',check:true};
  }
  const time=v.currentTime;
  const sample={...info,state:v.readyState<3?'Caricamento':'In riproduzione',check:true,time};
  if(v.readyState>=3 && !v.seeking && v.playbackRate>0 && Number.isFinite(time)) {
    if(Number.isInteger(v.videoHeight) && v.videoHeight>0 && v.videoHeight<=8640) {
      sample.height=v.videoHeight;
      sample.document=performance.timeOrigin;
    }
    // Legge l'intervallo realmente riprodotto che contiene il punto attuale.
    // Un salto a un punto non visto crea un intervallo distinto.
    const ranges=v.played;
    for(let i=ranges.length-1;i>=0;i--) {
      if(ranges.start(i)<=time && ranges.end(i)>=time-0.25) {
        sample.played={start:ranges.start(i),end:ranges.end(i),document:performance.timeOrigin};
        break;
      }
    }
  }
  return sample;
}

function progress(health, result, now) {
  const previous=health.sample;
  delete health.sample;
  const {state,time,played}=result;
  if(state!=='In riproduzione' || !played || !Number.isFinite(time) || time<0 ||
      !Number.isFinite(played.document) || !Number.isFinite(played.start) || !Number.isFinite(played.end) ||
      played.start>time || played.end<time-0.25) return null;
  const current={at:now,time,document:played.document,seconds:0};
  health.sample=current;
  if(!previous || previous.document!==current.document || played.start>previous.time) return null;
  const elapsed=(now-previous.at)/1000;
  const delta=time-previous.time;
  // Non sommare buchi del monitor, salti in avanti, riavvii o tempo di buffering.
  if(elapsed<=0 || elapsed>30 || delta<=0 || delta>elapsed*1.1+0.25) return null;
  current.seconds=previous.seconds+Math.min(elapsed,delta);
  return {seconds:Math.floor(current.seconds),checkedAt:new Date(now).toISOString()};
}

function canRecover(health,now) {
  health.reloads=(health.reloads||[]).filter(t=>t>now-900000);
  return health.reloads.length<3;
}

export function watchdog(health,result,now) {
  if (!result.check || (Number.isFinite(result.time) && result.time!==health.time)) {
    health.since=now;
    health.time=result.time;
    return false;
  }
  health.since??=now;
  if(now-health.since<60000 || !canRecover(health,now)) return false;
  health.reloads.push(now);
  health.since=now;
  return true;
}

export class Players {
  constructor() {

    this.pages=new Map();
    this.health=new Map();

  }
  externalNavigation(slot) {
    const {spec,status}=slot;
    const page=this.pages.get(spec.id);
    if(!page || page.isClosed() || !status.target) return;
    const current=channelAt(spec.platform,page.url());
    if(current && current!==status.target && (spec.platform==='kick' || new URL(page.url()).searchParams.get('referrer')==='raid'))
      slot.cooldown.set(status.target,Date.now()+90000);
  }
  async point(slot,target) {
    const {spec}=slot;
    if(!target || target!==slot.status.target) {
      delete slot.status.playback;
      this.health.delete(spec.id);
    }
    const page=await this.pageFor(spec);
    if(target && !validName(spec.platform,target)) throw Error('Canale non valido.');
    const current=page.url();
    if(current!=='about:blank' && !channelAt(spec.platform,current) && !current.startsWith('chrome-error:'))
      return 'Scheda in uso manuale';
    if(target ? channelAt(spec.platform,current)!==target : current!=='about:blank') {
      delete slot.status.playback;
      this.health.delete(spec.id);
      await page.goto(target?bases[spec.platform]+target:'about:blank',{waitUntil:'domcontentloaded',timeout:25000});
    }
    return target?'Diretta selezionata':'Nessuna diretta idonea';
  }
  async inspect(slot) {
    const {spec,status}=slot;
    const page=this.pages.get(spec.id);
    const target=status.target;
    const linked=()=>this.phase===undefined || this.phase==='linked';
    const reset=state=>{
      delete status.playback;
      this.health.delete(spec.id);
      return state;
    };
    if(!linked()) return reset('Sessione non collegata');
    if(!page || page.isClosed()) return reset('Scheda da ripristinare');
    if(!target || status.error) return reset(status.state);
    if(channelAt(spec.platform,page.url())!==target) return reset('Navigazione in corso o manuale');
    let health=this.health.get(spec.id);
    if(!health || health.page!==page || health.target!==target) {
      delete status.playback;
      health={page,target};
      this.health.set(spec.id,health);
    }
    const kickPanel=()=>spec.platform==='kick' && this.phase==='linked' && this.panelOnly===true &&
      this.panel?.owned?.has(page)===true;
    const current=()=>linked() && this.health.get(spec.id)===health && this.pages.get(spec.id)===page &&
      !page.isClosed() && slot.spec===spec && status.target===target && !status.error &&
      channelAt(spec.platform,page.url())===target;
    let result;
    try {
      result=await page.evaluate(videoStatus,{platform:spec.platform,name:target,points:spec.points,
        randomDiscover:spec.platform==='twitch' && status.source==='open',kickPanel:kickPanel()});
    } catch(error) {
      if(this.health.get(spec.id)===health) {
        delete health.sample;
        delete health.blocked;
        delete health.unavailable;
        delete health.pause;
        delete status.playback;
      }
      throw error;
    }
    if(this.health.get(spec.id)!==health) return 'Verifica riproduzione';
    if(!current()) return reset('Navigazione in corso o manuale');
    const now=Date.now();
    const playback=progress(health,result,now);
    if(playback) status.playback=playback;
    else delete status.playback;
    const prevPause=health.pause;
    delete health.pause;
    if(result.pause && kickPanel() && !slot.scanning) {
      const {id,time,document}=result.pause;
      const same=prevPause && prevPause.id===id && prevPause.document===document && prevPause.time===time &&
        now>=prevPause.last && now-prevPause.last<=25000;
      const pause=same?prevPause:{id,time,document,since:now};
      pause.last=now;
      health.since=now;
      health.time=undefined;
      if(now-pause.since<60000) {
        health.pause=pause;
        return 'In pausa';
      }
      if(!canRecover(health,now)) {
        health.pause=pause;
        return 'Player bloccato, limite tentativi';
      }
      // Prima play(), poi una ricarica se la stessa pausa dura un altro minuto.
      // Entrambi usano il limite del recupero ordinario di questa navigazione.
      const action=await page.evaluate(videoStatus,{platform:'kick',name:target,kickPanel:true,
        retry:{id,time,document,reload:pause.requested}});
      if(action.state==='Ripresa Kick richiesta') health.reloads.push(now);
      if(!current() || !kickPanel() || slot.scanning) return 'Verifica riproduzione';
      if(action.reload) {
        health.reloads.push(now);
        await page.reload({waitUntil:'domcontentloaded',timeout:25000});
        return 'Player ricaricato';
      }
      if(action.state==='Ripresa Kick richiesta') health.pause={...pause,since:now,requested:true};
      return action.state;
    }
    if(spec.platform==='twitch') {
      if(result.cookieBanner==='declined') {
        health.declined=result.document;
        console.info('Twitch · Selezionato Rifiuta sul banner dei cookie.');
      } else if(health.declined!==undefined && result.cookieBanner==='absent' && health.declined===result.document) {
        delete health.declined;
        console.info('Twitch · Banner dei cookie chiuso dopo il rifiuto.');
      }
      if(status.source==='open' && result.unavailable && !result.classification && !playback) {
        delete health.blocked;
        const prev=health.unavailable;
        health.unavailable={at:now,document:result.document,time:result.time};
        health.since=now;
        if(prev && now-prev.at>=5000 && now-prev.at<=25000 && prev.document===result.document &&
            !(Number.isFinite(result.time) && result.time>prev.time)) return 'Errore Twitch #3';
        return 'Verifica riproduzione';
      }
      delete health.unavailable;
      // Un avviso sui contenuti deve essere visibile e il video fermo per
      // almeno 30 secondi consecutivi. Non confermare né ricaricare il lettore.
      if(result.classification && !playback) {
        const prev=health.blocked;
        // Un intervallo "played" incompleto impedisce il conteggio dei secondi.
        // Se il tempo del video si muove, il blocco non è però confermato.
        if(!prev || prev.document!==result.document || now-prev.last>25000 || now<prev.last ||
          (Number.isFinite(result.time) && result.time!==prev.time))
          health.blocked={since:now,document:result.document};
        health.blocked.last=now;
        health.blocked.time=result.time;
        health.since=now;
        return now-health.blocked.since>=30000?'Conferma richiesta nel browser':'Verifica riproduzione';
      }
      delete health.blocked;
    }
    if(watchdog(health,result,now) && status.target===target && channelAt(spec.platform,page.url())===target) {
      delete health.sample;
      delete status.playback;
      await page.reload({waitUntil:'domcontentloaded',timeout:25000});
      return 'Player ricaricato';
    }
    if(result.check && now-health.since>=60000) return 'Player bloccato, limite tentativi';
    if(result.check && now-health.since>20000) return 'Verifica riproduzione';
    if(result.height && !result.classification && !result.unavailable && (!result.cookieBanner||result.cookieBanner==='absent')) {
      const params={platform:spec.platform,name:target,epoch:result.document,measured:result.height};
      const quality=await checkQuality(page,health,params,current).catch(()=>null);
      if(!current())return 'Verifica riproduzione';
      if(quality && playback && status.playback===playback)playback.quality=quality;
    }
    if(result.state==='In riproduzione' && !playback) return 'Verifica riproduzione';
    return result.state;
  }
}
