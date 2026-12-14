import {readFileSync,writeFileSync,renameSync,unlinkSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {validName} from './core.mjs';

const hour=3600000;
const failures=new Set(['Errore Twitch #3','Player bloccato, limite tentativi']);

// Le due schede condividono la pausa solo per la scelta casuale finale.
// La lista, lo scambio fra liste e la ricerca degli stemmi restano indipendenti.
export function discoverPauses(slots,file,clock=Date.now) {
  const groups=new Map();
  for(const slot of slots) {
    const {profile,platform}=slot.spec;
    if(platform!=='twitch') continue;
    if(!groups.has(profile)) groups.set(profile,new Map());
    slot.openPauses=groups.get(profile);
  }
  const now=clock();
  if(file) {
    try {
      const entries=JSON.parse(readFileSync(file,'utf8'));
      if(Array.isArray(entries)) for(const item of entries) {
        if(!Array.isArray(item)) continue;
        const [profile,name,until]=item;
        if(groups.has(profile) && validName('twitch',name) && Number.isSafeInteger(until) &&
            until>now && until<=now+hour) groups.get(profile).set(name,until);
      }
    } catch(e) {
      if(e.code!=='ENOENT') console.warn('Storico delle pause Discover non disponibile.');
    }
  }
  function save(at) {
    const rows=[];
    for(const [profile,map] of groups) for(const [name,until] of map) {
      if(until<=at) map.delete(name);
      else rows.push([profile,name,until]);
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
      if(platform!=='twitch'||source!=='open'||!failures.has(reason)||!validName('twitch',target)) return false;
      const map=groups.get(profile),at=clock();
      if(!map || map.get(target)>at) return false;
      map.set(target,at+hour);
      save(at);
      return true;
    }
  };
}
