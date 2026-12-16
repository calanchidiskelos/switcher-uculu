// Inventario italiano di Twitch. Si leggono le sole schede visualizzate dal
// sito. Nessun accesso alle API, alle credenziali o ai comandi di riscatto.
const inventory = 'https://www.twitch.tv/drops/inventory';

function inspectInventory() {
  if (location.origin !== 'https://www.twitch.tv' ||
      location.pathname.replace(/\/$/, '') !== '/drops/inventory') return { blocked: true };
  const visible = el => !el.closest('[hidden],[inert]') && el.getClientRects().length > 0 &&
    (!el.checkVisibility || el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
  const main = document.querySelector('main, [role="main"]') || document.body;
  if (!main) return null;
  if ([...document.querySelectorAll('input[type="password"], [data-a-target="login-button"], iframe[src*="captcha" i]')].some(visible)) {
    return { blocked: true };
  }
  const linesOf = el => el.innerText.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const lines = linesOf(main);
  const headings = lines.map(s => s.toLowerCase());
  const pageText = main.innerText.replace(/\s+/g,' ').toLowerCase();
  if (!['drop e ricompense', 'inventario', 'tutte le campagne'].every(s => pageText.includes(s))) return null;
  const start = headings.indexOf('in avanzamento');
  const history = headings.indexOf('riscosso');
  const other = /^(?:altre ricompense|altri premi|altre ricompense di twitch|altre offerte|altri drop)$/i;
  const stop = headings.findIndex((s, i) => i > history && other.test(s));
  const block = list => '\n' + list.join('\n') + '\n';
  const ongoing = start >= 0 ? block(lines.slice(start + 1, history < 0 ? undefined : history)) : '';
  const redeemed = history >= 0 ? block(lines.slice(history + 1, stop < 0 ? undefined : stop)) : '';
  const age = /^(?:(?:\d+|un|una|uno|alcuni|qualche)\s+(?:second[oi]|minut[oi]|or[ae]|giorn[oi]|settiman[ae]|mes[ei]|ann[oi]) fa|un['’]ora fa|l['’]altro ieri|ieri|oggi|adesso|ora|pochi secondi fa|poco fa|un minuto fa|meno di un minuto fa)$/i;
  const percent = /(?:^|\s|\()(\d{1,3}(?:[.,]\d+)?)\s*%/;
  const badge = /^(?:badge|stemma|stemma social media)$/i;
  const emote = /^(?:emote|emoticon)(?: (?:di )?Twitch)?$/i;
  const confirmed = /^(?:riscattat[oa]|riscoss[oa]|ottenut[oa]|[✓✔])$/i;
  const claim = /^(?:riscatta|riscuoti|ritira|richiedi|collega|visualizza codice|mostra codice)\b/i;
  const ready = /^(?:(?:riscatta|riscuoti|ritira|richiedi)(?: ora| (?:la )?ricompensa| (?:il )?drop)?|pront[oa] per il riscatto)$/i;
  const numeric = /^\d+$/;
  const metadata = /^(?:drop|ricompensa|in avanzamento|in corso|completat[oa]|(?:di )?\d+ (?:or[ae]|minuti?)\b.*)$/i;
  const images = [...main.querySelectorAll('img')].filter(visible);
  const earned = new Set();
  const progress = [];
  let observed = false, last;
  for (const image of images) {
    for (let box = image.parentElement; box && box !== main; box = box.parentElement) {
      if (box.querySelectorAll('img').length > 1) break;
      const original = linesOf(box);
      const lines = original.flatMap(s=>{
        const joined=s.match(/^(.+?)\s+([1-9]\d*)$/);
        return joined&&age.test(joined[1]) ? joined.slice(1) : [s];
      });
      if (lines.length > 12) break;
      if (!lines.length) continue;
      if (lines.some(s => /^codice\b/i.test(s))) break;
      const pct = lines.filter(s => percent.test(s));
      const dated = lines.some(s => age.test(s));
      const isEmote = lines.some(s => emote.test(s));
      const labelled = isEmote || lines.some(s => badge.test(s));
      const pending = lines.some(s => ready.test(s));
      if (!pct.length && !dated && !labelled && !pending) continue;
      const labels = [...new Set(lines.filter(s => ![age, percent, badge, emote, confirmed, claim, ready, numeric, metadata]
        .some(re => re.test(s)) && s.length <= 200 && !/(?:https?:\/\/|@)/i.test(s)))];
      if (labels.length !== 1) continue;
      const [reward] = labels;
      if (pct.length || pending) {
        // A visione conclusa il comando di riscatto può sostituire la percentuale.
        // Un comando disabilitato o un invito a collegare un account non basta.
        if (!pct.length && (lines.some(s => claim.test(s) && !ready.test(s)) ||
            [...box.querySelectorAll('button:disabled,[aria-disabled="true"]')].some(visible))) break;
        const value = pct.length ? Number(pct[0].match(percent)[1].replace(',', '.')) : 100;
        if (pct.length <= 1 && value >= 0 && value <= 100 && ongoing.includes(block(original))) {
          progress.push({ reward, percent: value });
          observed = true;
          last = image;
        }
        break; // Anche il 100% non prova che il premio sia stato riscattato.
      }
      if (lines.some(s => claim.test(s))) break;
      const quantity = lines.findIndex(s => /^[1-9]\d*$/.test(s));
      const datedCard = dated && ((quantity > 0 && age.test(lines[quantity - 1]) && lines[quantity + 1] === reward) ||
        (isEmote && quantity < 0));
      const checked = labelled && (lines.some(s => confirmed.test(s)) ||
        [...box.querySelectorAll('[aria-label="Riscattato" i], [aria-label="Riscattata" i], [aria-label="Riscosso" i], [aria-label="Riscossa" i], [data-a-target*="checkmark" i]')].some(visible));
      if ((datedCard || checked) && redeemed.includes(block(original))) {
        earned.add(reward);
        observed = true;
        last = image;
        break;
      }
    }
  }
  const empty = headings.some(s => /^(?:non hai ancora (?:ottenuto|riscattato) (?:nessun |alcun )?drop|nessun drop riscattato)[.!]?$/.test(s));
  const busy = [...main.querySelectorAll('[aria-busy="true"], [data-a-target="loading-spinner"]')].some(visible);
  // Twitch può far scorrere un contenitore interno al posto del documento.
  let area = last?.parentElement ?? main;
  while (area && !(area.clientHeight > 0 && area.scrollHeight > area.clientHeight &&
         /auto|scroll/.test(getComputedStyle(area).overflowY))) area = area.parentElement;
  area ||= document.scrollingElement;
  if (!area || !area.clientHeight) return null;
  const boundary = stop < 0 ? null : [...main.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')]
    .find(el => visible(el) && other.test(el.innerText.trim()));
  const gap = boundary ? boundary.getBoundingClientRect().top - Math.min(innerHeight, area.getBoundingClientRect().bottom) : Infinity;
  const end = gap <= 2 || area.scrollTop + area.clientHeight >= area.scrollHeight - 2;
  if (!end) area.scrollTop += Math.min(gap, Math.max(100, Math.floor(area.clientHeight * 0.85)));
  return { earned: [...earned], progress, observed: (history >= 0 && observed) || empty, empty, end, busy, height: area.scrollHeight };
}

export async function readGamingInventory(page, targets=[]) {
  try {
    const response = await page.goto(inventory, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    if (!response?.ok()) throw Error();
    const earned = new Set();
    const wanted = new Set(targets.map(name=>name.trim().toLowerCase()).filter(Boolean));
    const targeted = wanted.size>0;
    const progress = new Map();
    let tail = '', stable = 0, loaded = false;
    for (let step = 0; step < 70; step++) {
      const part = await page.evaluate(inspectInventory);
      if (part?.blocked) throw Error();
      if (part) {
        loaded ||= part.observed;
        for (const name of part.earned) {
          earned.add(name);
          wanted.delete(name.trim().toLowerCase());
        }
        for (const row of part.progress) progress.set(row.reward, row.percent);
        // Per escludere tutti i premi basta vederli fra i riscossi. Per
        // dichiararne uno mancante serve invece la fine della cronologia.
        if (targeted && !wanted.size && part.observed) return {earned:[...earned],progress:[]};
        const key = JSON.stringify([part.height, part.earned, part.progress]);
        stable = part.end && !part.busy && loaded && key === tail ? stable + 1 : 0;
        if (stable >= 2) {
          if (!earned.size && !part.empty && part.progress.length===0) throw Error();
          return { earned: [...earned], progress: [...progress].map(([reward, percent]) => ({ reward, percent })), ...(part.empty ? {empty:true}: {}) };
        }
        tail = part.end && !part.busy ? key : '';
      } else {
        stable = 0;
        tail = '';
      }
      await page.waitForTimeout(part?.end ? 500 : 200);
    }
  } catch { /* Non propagare dettagli del profilo o messaggi del browser. */ }
  throw Error('Inventario Twitch non verificato. Controlla l’accesso e la lingua italiana nel profilo dedicato.');
}
