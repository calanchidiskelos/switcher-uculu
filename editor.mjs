import {randomUUID} from 'node:crypto';
import {writeFileSync,renameSync} from 'node:fs';
import {config} from './core.mjs';
export function editor(settings,ask,slots,demo,recheck) {
  let revision=randomUUID();
  return async (req,res)=>{
    const send=(code,obj)=>{
      res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      res.end(JSON.stringify(obj));
    };
    if(req.method==='GET') return send(200,{revision,profiles:settings.profiles});
    if(req.method!=='POST'||req.headers.origin!=='http://'+req.headers.host ||
       req.headers['x-switcher']!=='dashboard' || !/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))
      return send(403,{error:'Richiesta non consentita.'});
    try {
      let raw='';
      req.setEncoding('utf8');
      for await(const part of req) {
        raw+=part;
        if(raw.length>32000) return send(413,{error:'Lista troppo lunga.'});
      }
      const {id,revision:expected,channels,fallback,points}=JSON.parse(raw);
      if(expected!==revision) return send(409,{error:'Configurazione aggiornata altrove. Chiudi e riapri la finestra.'});
      const slot=slots.find(s=>s.spec.id===id);
      if(!slot || !Array.isArray(channels)||channels.length>300||
         (fallback!==null && (typeof fallback!=='string'|| (!fallback.trim()&&slot.spec.platform!=='twitch')||/[\x00-\x1f]/.test(fallback))))
        return send(400,{error:'Controlla lista e categoria. Indica una categoria se Discover è attivo.'});
      let next;
      try {
        next=config({...settings,profiles:[{...slot.spec,channels,fallback,points:points??slot.spec.points}]}).profiles[0];
      } catch (e) {return send(400,{error:e.message});}
      const profiles=settings.profiles.map(p=>p.id===id?next:p);
      if(!demo){
        const tmp=new URL('config-'+randomUUID()+'.tmp',import.meta.url);
        const savable=profiles.map(({id,...spec})=>spec);
        writeFileSync(tmp,JSON.stringify({...settings,askell:ask,profiles:savable},null,2)+'\n',{mode:0o600,flag:'wx'});
        renameSync(tmp,new URL('config.json',import.meta.url));
      }
      settings.profiles=profiles;
      slot.spec=next;
      slot.cooldown.clear();
      slot.recent.clear();
      revision=randomUUID();
      send(200,{ok:true});
      recheck(slot);
    } catch { if(!res.headersSent) send(400,{error:'Salvataggio non riuscito. Controlla dati e permessi.'}); }
  };
}
