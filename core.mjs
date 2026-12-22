// Adattato dai due Switcher allegati. Una lista ordinata per ogni scheda.
export const bases = { twitch: 'https://www.twitch.tv/', kick: 'https://kick.com/' };
const blocked = new Set(('login logout settings drops inventory directory search videos browse dashboard downloads account ' +
  'auth api signup subscriptions wallet password privacy oauth clips following categories rewards payments register').split(' '));
export function validName(platform, name) {
  return typeof name === 'string' && !blocked.has(name) &&
    (platform === 'twitch' ? /^[a-z0-9_]{3,25}$/ : /^[a-z0-9_-]{1,25}$/).test(name);
}
export function config(input) {
  if (!['watch','observe'].includes(input.mode)) throw Error('Modalità richiesta: watch oppure observe.');
  if (!Number.isInteger(input.intervalSeconds) || input.intervalSeconds < 60 || input.intervalSeconds > 600)
    throw Error('Intervallo consentito da 60 a 600 secondi.');
  if (!Array.isArray(input.profiles) || !input.profiles.length) throw Error('Configura almeno una scheda.');
  const keys = new Set();
  const profiles = input.profiles.map(({ profile, platform, slot=platform, channels, fallback = null, points = false }) => {
    if (![profile,slot].every(s=>typeof s==='string' && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(s)) ||
         typeof platform!=='string' || !Object.hasOwn(bases,platform))
      throw Error('Usa un profilo di lettere minuscole, numeri, - o _ e una piattaforma twitch o kick.');
    const id = profile + ' / ' + slot;
    if (keys.has(id)) throw Error('Scheda duplicata: '+id);
    keys.add(id);
    if (!Array.isArray(channels) || channels.some(x => typeof x!=='string' || !validName(platform,x.trim().toLowerCase())))
      throw Error('Controlla i nomi dei canali per '+id+'. Usa nomi semplici senza URL o @.');
    if (fallback !== null && (typeof fallback !== 'string' || fallback.length>80)) throw Error('Categoria non valida per '+id);
    if (typeof points !== 'boolean') throw Error('points deve essere true o false.');
    return { profile, platform, slot, id, channels: [...new Set(channels.map(x=>x.trim().toLowerCase()))],
      fallback: fallback?.trim() ?? null, points: points && platform==='twitch' };
  });
  return {mode:input.mode, intervalSeconds:input.intervalSeconds, profiles};
}

export function makeSlot(spec) {
  return {spec, recent:new Map(), cooldown:new Map(), status:{
    id:spec.id, platform:spec.platform, target:null, source:null, live:[],
    state:'In attesa', error:null, checkedAt:null
  }};
}

// Condivide lo stesso controllo tra profili. Un errore non equivale a offline.
export function batch(slots, clients) {
  const queries = new Map(), categories = new Map(), streams = new Map();
  // Discover e la scelta senza Drop condividono la stessa risposta delle live.
  function pool(platform,category) {
    const key=platform+'|'+category;
    if(!streams.has(key)) streams.set(key,clients[platform].categories(category));
    return streams.get(key);
  }
  async function discover(platform,category) {
    const client=clients[platform];
    if(!client.verify) return client.discover(category);
    const names=await pool(platform,category);
    if(!names.length) return [];
    const eligible=new Set(await client.verify(category,names));
    return names.filter(n=>eligible.has(n));
  }
  let openPool;
  return {
    async live(platform) {
      if (!queries.has(platform)) {
        const names = new Set();
        for (const {spec,status,kickOffline} of slots) if (spec.platform===platform) {
          for (const name of spec.channels) names.add(name);
          if (status.target) names.add(status.target);
          if (platform==='kick' && spec.fallback!==null) {
            for (const name of kickOffline??[]) names.add(name);
          }
        }
        queries.set(platform, names.size ? clients[platform].live([...names]) : Promise.resolve([]));
      }
      return new Set(await queries.get(platform));
    },
    async openTwitch() {
      // Solo l'ultima scelta Twitch usa la directory senza filtro di gioco o Drop.
      return openPool??=clients.twitch.categories('');
    },
    async openKick(category) {
      return clients.kick?.categories ? pool('kick',category) : [];
    },
    async discover(platform,category) {
      const key = platform+'|'+category;
      if (!categories.has(key)) categories.set(key,discover(platform,category));
      return categories.get(key);
    }
  };
}
function draw(pool,recent,now,random) {
  if (!pool.length) return null;
  const fresh = pool.filter(name=>!recent.has(name));
  const choices = fresh.length ? fresh : pool;
  const target = choices[Math.floor(random()*choices.length)];
  recent.delete(target);
  recent.set(target,now);
  if (recent.size>50) recent.delete(recent.keys().next().value);
  return target;
}
// Un raid mette in pausa il canale nella sola scheda. Una conferma sui
// contenuti vale per tutto il profilo e resta valida anche cambiando lista.
export function channelPaused(slot,name,now) {
  return slot.cooldown.get(name)>now || slot.confirmationPauses?.get(name)>now;
}
export async function select(slot, api, now=Date.now(), random=Math.random, occupied=new Set()) {
  const {spec,status,recent,cooldown} = slot;
  for (const [k,v] of cooldown) if (v<=now) cooldown.delete(k);
  for (const [k,v] of recent) if (now-v>=86400000) recent.delete(k);
  const online = await api.live(spec.platform);
  const live = spec.channels.filter(name=>online.has(name));
  const allowed = name=>!channelPaused(slot,name,now) && !occupied.has(name);
  const preferred = live.find(allowed);
  const kick=spec.platform==='kick';
  const previous=slot.kickOffline;
  if (kick) slot.kickOffline=new Set();
  if (preferred) return {target:preferred,source:'priority',live};
  if (spec.fallback!==null) {
    // Kick può ancora elencare una live terminata. Se la verifica diretta
    // la smentisce, escludila anche dal sorteggio e ricontrollala nel batch
    // successivo finché la directory continua a proporla.
    const candidate=name=>{
      if (!validName(spec.platform,name) || !allowed(name) || spec.channels.includes(name)) return false;
      if (kick && (name===status.target || previous?.has(name)) && !online.has(name)) {
        slot.kickOffline.add(name);
        return false;
      }
      return true;
    };
    const pool = (await api.discover(spec.platform,spec.fallback)).filter(candidate);
    if ((status.source==='fallback'||kick) && online.has(status.target) && pool.includes(status.target))
      return {target:status.target,source:'fallback',live};
    const target = draw(pool,recent,now,random);
    if (target) return {target,source:'fallback',live};
    if (kick && api.openKick) {
      // Stessi filtri sui Drop, sulla categoria e sulla ricerca globale.
      for (const category of spec.fallback ? [spec.fallback,''] : ['']) {
        const names=(await api.openKick(category)).filter(candidate);
        if (!names.length) continue;
        const chosen=names.includes(status.target)?status.target:draw(names,recent,now,random);
        return {target:chosen,source:category?'category':'open',live};
      }
      return {target:null,source:null,live,error:'Kick non ha trovato una diretta disponibile nella categoria o nel resto del sito. Riprovo al prossimo controllo.'};
    }
  }
  return {target:null,source:null,live};
}

// Le liste rimangono indipendenti. La ricerca di riserva non modifica la coda
// né i risultati di Discover e riusa lo stesso controllo live del ciclo.
export async function selectForSlot(slot, slots, api, badges, occupied, now=Date.now(), random=Math.random) {
  const {spec} = slot;
  const group = slots.filter(s=>s.spec.profile===spec.profile && s.spec.platform===spec.platform);
  const reserved = new Set(occupied);
  const own = new Set(spec.channels);
  for (const other of group) if (other!==slot) {
    for (const name of other.spec.channels) if (!own.has(name)) reserved.add(name);
  }
  const twitch = spec.platform==='twitch';
  const source = twitch && badges ? badges.forSlot(slot,api,reserved) : api;
  let choice;
  try {
    choice = await select(slot,source,now,random,reserved);
  } catch (error) {
    // Un controllo badge non riuscito rimane visibile nel riquadro Gaming.
    // Le altre scelte richiedono comunque una risposta valida sulle live.
    if (!twitch || error.code!=='TWITCH_BADGES_UNAVAILABLE') throw error;
    const live = await api.live('twitch');
    choice = {target:null,source:null,live:spec.channels.filter(n=>live.has(n))};
  }
  if (choice.target || !twitch) return choice;

  const online = await api.live('twitch');
  const busy = new Set(occupied);
  // Le schede precedenti hanno già scelto. Alle successive riserviamo la
  // prima priorità disponibile, anche se la prima scheda è quella vuota.
  for (const next of group.slice(group.indexOf(slot)+1)) {
    const first = next.spec.channels.find(n=>online.has(n) && !busy.has(n) && !channelPaused(next,n,now));
    if (first) busy.add(first);
  }
  for (const peer of group) if (peer!==slot) {
    const free = peer.spec.channels.find(n=>online.has(n) && !busy.has(n) && !own.has(n) &&
      !channelPaused(slot,n,now) && !channelPaused(peer,n,now));
    if (free) return {...choice,target:free,source:'shared'};
  }
  if (spec.fallback===null) return choice;
  // Mantieni una diretta casuale ancora attiva anche se esce dai primi 100.
  const allowed = n=>validName('twitch',n) && !reserved.has(n) && !own.has(n) &&
    !channelPaused(slot,n,now) && !(slot.openPauses?.get(n)>now);
  const current = slot.status.target;
  if (slot.status.source==='open' && online.has(current) && allowed(current))
    return {...choice,target:current,source:'open'};
  const pool = (await api.openTwitch()).filter(allowed);
  const free = pool.filter(name=>!group.some(s=>s!==slot && s.status.target===name));
  const target = draw(free.length?free:pool,slot.recent,now,random);
  return target ? {...choice,target,source:'open'} : choice;
}
