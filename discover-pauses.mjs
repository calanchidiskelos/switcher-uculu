import {readFileSync,writeFileSync,renameSync,unlinkSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {validName} from './core.mjs';

const hour=3600000;
const failures=new Set(['Errore Twitch #3','Player bloccato, limite tentativi']);
const confirmation='Conferma richiesta nel browser';

// Gli errori del Discover casuale riguardano solo quella ricerca. Una conferma
// sui contenuti blocca invece lo stesso canale in entrambe le schede del profilo.
export function discoverPauses(slots,file,clock=Date.now) {
  const groups=new Map();
  // n8n legge lo stato ogni minuto. Il passaggio a un'altra diretta può
  // concludersi fra due letture, quindi teniamo anche gli esiti recenti.
  const changes=new Map();
  function recent(slot) {
    const now=clock();
    const items=(changes.get(slot)??[]).filter(e=>now-Date.parse(e.at)<600000);
    if(items.length) changes.set(slot,items);
    else changes.delete(slot);
    return items;
  }
  for(const slot of slots) {
    const {profile,platform}=slot.spec;
    if(platform!=='twitch') continue;
    if(!groups.has(profile)) groups.set(profile,{open:new Map(),confirmation:new Map()});
    const group=groups.get(profile);
    slot.openPauses=group.open;
    slot.confirmationPauses=group.confirmation;
  }
  const now=clock();
  if(file) {
    try {
      const entries=JSON.parse(readFileSync(file,'utf8'));
      if(Array.isArray(entries)) for(const item of entries) {
        if(!Array.isArray(item)) continue;
        const [profile,name,until,kind='open']=item;
        if((kind==='open'||kind==='confirmation') && groups.has(profile) && validName('twitch',name) &&
            Number.isSafeInteger(until) && until>now && until<=now+hour) groups.get(profile)[kind].set(name,until);
      }
    } catch(e) {
      if(e.code!=='ENOENT') console.warn('Storico delle pause Discover non disponibile.');
    }
  }
  function save(at) {
    const rows=[];
    for(const [profile,group] of groups) for(const [kind,map] of Object.entries(group)) {
      for(const [name,until] of map) {
        if(until<=at) map.delete(name);
        else rows.push(kind==='open' ? [profile,name,until] : [profile,name,until,kind]);
      }
    }
    if(!file) return;
    const temp=file+'.'+randomUUID()+'.tmp';
    try {
      writeFileSync(temp,JSON.stringify(rows),{flag:'wx',mode:0o600});
      renameSync(temp,file);
    } catch {
      try {unlinkSync(temp);} catch {}
      console.warn('Pause Discover disponibili solo in memoria.');
    }
  }
  return {
    pause(slot,reason) {
      const {platform,profile}=slot.spec;
      const {target,source}=slot.status;
      if(platform!=='twitch'||!validName('twitch',target)) return false;
      const gate=reason===confirmation;
      if(!gate && (source!=='open'||!failures.has(reason))) return false;
      const map=groups.get(profile)?.[gate?'confirmation':'open'],at=clock();
      if(!map || map.get(target)>at) return false;
      map.set(target,at+hour);
      save(at);
      if(gate) changes.set(slot,[...recent(slot),{
        channel:target,at:new Date(at).toISOString(),outcome:'searching',replacement:null
      }]);
      return true;
    },
    recent,
    resetSession(){changes.clear();},
    settle(slot) {
      if(!changes.has(slot)) return;
      const {state,error,target,playback}=slot.status;
      if(error) return;
      const empty=!target && state==='Nessuna diretta idonea';
      const playing=state==='In riproduzione' && validName('twitch',target) && playback?.seconds>=1;
      if(!empty && !playing) return;
      let updated=false;
      for(const event of recent(slot)) {
        if(event.outcome!=='searching' || event.channel===target) continue;
        if(playing && !(Date.parse(playback.checkedAt)>Date.parse(event.at))) continue;
        event.outcome=empty?'empty':'playing';
        event.replacement=empty?null:target;
        updated=true;
      }
      if(updated) return empty?'Nessuna diretta alternativa idonea':'Riproduzione ripresa su '+target;
    },
  };
}
