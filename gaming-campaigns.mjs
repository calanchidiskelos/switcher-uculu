// Usa soltanto il contenuto reso visibile da Twitch nella pagina delle campagne.
const url = 'https://www.twitch.tv/drops/campaigns';
const months = 'gen feb mar apr mag giu lug ago set ott nov dic'.split(' ');

// Twitch spesso omette l'anno. Verifichiamo le due estremità insieme, anche a Capodanno.
function dates(range, now) {
  const times = [...range.toLowerCase().matchAll(
    /(\d{1,2})\s+([a-z]{3})[a-z]*\.?(?:\s+(20\d\d))?,?\s+(\d{1,2}):(\d\d)\s*(?:gmt|utc)(?:\s*([+\-−])(\d{1,2})(?::?(\d\d))?)?/g
  )];
  if (times.length !== 2) return { until: null };
  function stamp(match, year) {
    const [,day,mon,full,h,m,sign,zone='0',minutes='0'] = match;
    const month = months.indexOf(mon);
    if (month < 0 || +h > 23 || +m > 59 || +zone > 14 || +minutes > 59) return NaN;
    const local = Date.UTC(Number(full || year), month, +day, +h, +m);
    if (new Date(local).getUTCMonth() !== month) return NaN;
    const offset = (sign === '+' ? 1 : -1) * (Number(zone) * 60 + Number(minutes));
    return local - offset * 60000;
  }
  const year = new Date(now).getUTCFullYear();
  const possible = [];
  for (const y of [year - 1, year, year + 1]) {
    const start = stamp(times[0], y);
    let until = stamp(times[1], y);
    if (until < start) until = stamp(times[1], y + 1);
    if (until >= start && until - start < 366 * 86400000) possible.push({start, until});
  }
  if (!possible.length) return {until: null};
  return possible.find(period => period.start <= now && now <= period.until + 59999) ?? null;
}

// Funzione serializzata da Playwright. Non consulta dati dell'applicazione o di sessione.
function inspect({action, key}) {
  const flat = value => String(value || '').replace(/[\u200b\u200e\u200f]/g, '').replace(/\s+/gu, ' ').trim();
  const visible = el => el && el.getClientRects().length &&
    !el.closest('[hidden],[inert],[aria-hidden=true]') &&
    (!el.checkVisibility || el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}));
  const elementText = el => flat(el.innerText);
  const root = document.querySelector('main,[role=main]') || document.body;
  if (location.origin !== 'https://www.twitch.tv' || location.pathname.replace(/\/$/,'') !== '/drops/campaigns') {
    throw Error();
  }
  if (!root) return null;
  const open = /^(?:apri campagne drops?|campagne (?:di )?drops? (?:aperte|attive)|campagne aperte|open (?:drops? )?campaigns)$/i;
  const closed = /^(?:(?:chiudi|chiuse) campagne drops?|campagne (?:di )?(?:drops? )?(?:chiuse|terminate|concluse|scadute|passate|future)|(?:closed|past|upcoming) (?:drops? )?campaigns)$/i;
  const labels = [];
  const publisher = 'Twitch Gaming';
  for (const el of root.querySelectorAll('h1,h2,h3,h4,h5,h6,[role=heading],p,span,div,strong,b,button,a')) {
    const text = flat(el.textContent);
    if (text !== publisher && !open.test(text) && !closed.test(text)) continue;
    if (!visible(el) || [...el.children].some(child => flat(child.textContent) === text && visible(child))) continue;
    labels.push({el, text});
  }
  const first = labels.findIndex(x => open.test(x.text));
  if (first < 0) return null;
  const last = labels.findIndex((x,i) => i > first && closed.test(x.text));
  const title = labels[first].el;
  const interval = /(?:[a-zà-ú]{2,10}\.?\s+)?\d{1,2}\s+[a-zà-ú]{3,10}\.?(?:\s+20\d\d)?,?\s+\d{1,2}:\d\d(?:\s*(?:GMT|UTC|CEST|CET)(?:\s*[+−-]\d{1,2}(?::?\d\d)?)?)?\s*(?:–|—|-|al)\s*(?:[a-zà-ú]{2,10}\.?\s+)?\d{1,2}\s+[a-zà-ú]{3,10}\.?(?:\s+20\d\d)?,?\s+\d{1,2}:\d\d(?:\s*(?:GMT|UTC|CEST|CET)(?:\s*[+−-]\d{1,2}(?::?\d\d)?)?)?/i;
  if (action === 'scan') {
    let scroller = title.parentElement;
    while (scroller && !(scroller.scrollHeight > scroller.clientHeight &&
        /auto|scroll|overlay/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
    scroller ||= document.scrollingElement;
    const end = !scroller || scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 3;
    if (last < 0) {
      if (!end) scroller.scrollTop += Math.max(450, scroller.clientHeight * 0.9);
      return null;
    }
    labels[last].el.scrollIntoView({block:'end'});
    const allText = elementText(root);
    const section = allText.split(labels[first].text)[1]?.split(labels[last].text)[0] || '';
    if (!interval.test(section) && !/(?:nessuna campagna|non ci sono campagne)/i.test(section)) return null;
  }
  if (last < 0) return null;
  const headers = [];
  const publishers = labels.slice(first + 1, last).filter(item => item.text === publisher);
  const duplicates = new Set();
  for (const item of publishers) {
    let header, game, range;
    for (let el = item.el.parentElement; el && el !== root; el = el.parentElement) {
      const text = elementText(el);
      if (el.contains(title) || el.contains(labels[last].el)) break;
      // Il piè di pagina «Visualizza ulteriori dettagli forniti da Twitch Gaming»
      // non è una seconda intestazione, neanche se il riquadro è già aperto.
      if (publishers.find(other => el.contains(other.el)) !== item) break;
      const pos = text.indexOf(publisher);
      if (pos <= 0) continue;
      if (/ulteriori dettagli forniti da\s*$/i.test(text.slice(0,pos))) break;
      const after = text.slice(pos + publisher.length).trim();
      const found = interval.exec(after);
      if (!found || found.index !== 0) continue;
      game = text.slice(0, pos).trim();
      if (!game || game.length > 150 || interval.test(game)) break;
      header = el;
      range = found[0];
      break;
    }
    if (!header) continue;
    const id = game + '\n' + range;
    if (action === 'scan') {
      if (headers.some(x => x.key === id)) duplicates.add(id);
      headers.push({game, range, key:id});
      continue;
    }
    if (id !== key) continue;
    let button = item.el.closest('button,[role=button],summary,[aria-expanded]');
    for (let el = header; el && el !== root; el = el.parentElement) {
      if (el.contains(title) || el.contains(labels[last].el)) break;
      const text = elementText(el);
      const parts = text.split(range);
      // Twitch ripete lo stesso intervallo accanto al titolo della campagna.
      // Le altre date appartengono a schede adiacenti e delimitano la ricerca.
      if (parts.length < 2 || parts.length > 3 || parts[0].replace(publisher,'').trim() !== game) break;
      if (parts.length === 3 && /Twitch Gaming|Progressi e riscossioni/.test(parts[1])) break;
      const rest = flat(parts.slice(1).join(' '));
      if (interval.test(rest)) break;
      if (/(?:come guadagnare|progressi e riscossioni|abbonati per|acquista per)/i.test(rest)) {
        const card = el;
        if (!/progressi e riscossioni/i.test(rest) && !/abbonat|acquist/i.test(rest)) return null;
        const links = [...card.querySelectorAll('a[href]')].filter(visible);
        const participant = links.find(a => /canali (?:live |in diretta )?partecipanti/i.test(elementText(a)));
        let href = '';
        if (participant) {
          try {
            const u = new URL(participant.href, location.origin);
            if (u.origin === location.origin && !u.username && !u.password && u.pathname.startsWith('/directory/') &&
                ![...u.searchParams.keys()].some(field => /token|oauth|secret|passw|auth|code/i.test(field))) {
              u.hash = '';
              href = u.href;
            }
          } catch { /* Il collegamento è facoltativo. */ }
        }
        const images = [];
        for (const img of card.querySelectorAll('img')) {
          if (!visible(img) || header.contains(img) && header !== card) continue;
          try {
            const src = new URL(img.currentSrc || img.src);
            if (src.protocol === 'https:' && !src.username && !src.password &&
                /(?:^|\.)(?:jtvnw\.net|twitchcdn\.net|ttvnw\.net|twitch\.tv)$/i.test(src.hostname)) {
              images.push({alt: flat(img.alt), url: src.origin + src.pathname});
            }
          } catch { /* Immagine facoltativa. */ }
        }
        return {text:rest, href, images};
      }
      if (!button && !rest) {
        const controls = [...el.querySelectorAll('button[aria-expanded],[role=button][aria-expanded],summary')].filter(visible);
        if (controls.length === 1) button = controls[0];
      }
    }
    if (action !== 'open') return null;
    // Un clic sul solo controllo dell'intestazione. Nessun clic nel corpo della campagna.
    const control = button || item.el;
    if (control.getAttribute('aria-expanded') === 'true') return null;
    if (!visible(control) || control.disabled || control.closest('a,form,input,[role=link],[aria-disabled=true]') ||
        /riscatt|riscuot|abbon|acquist|compra|regala|claim|subscrib|purchase/i.test(
          elementText(control) + ' ' + (control.getAttribute('aria-label') || ''))) throw Error();
    if (button && !button.contains(item.el) && elementText(button)) throw Error();
    control.scrollIntoView({block:'center'});
    control.click();
    return null;
  }
  if (action === 'scan') {
    const recognised = headers.filter(item => !duplicates.has(item.key));
    if (publishers.length && !recognised.length) throw Error();
    return recognised;
  }
  throw Error();
}

function badge({game}, {text, href, images}, until) {
  if (!/questa campagna include (?:uno stemma|un badge) di twitch come ricompensa,? che (?:verrà|viene) (?:riscattat[oa]|riscoss[oa]) automaticamente\b/i.test(text)) return null;
  if (/\b(?:abbon\w*|regal[ai]|acquist\w*|compra|subscribe\w*|gift\w*|bits?|segui|collega)\b/i.test(text)) return null;
  if (!href && /\b(?:canali|streamer) (?:live )?(?:specifici|selezionati|indicati|seguenti)|solo (?:su|per) (?:i |alcuni )?canali/i.test(text)) return null;
  const title = /^(.{1,180}?)\s+Guarda per riscattare\s+Ricompense\b/i.exec(text);
  const instruction = /Come guadagnare il Drop\s+(.+?)\s+Progressi e riscossioni/i.exec(text)?.[1];
  if (!title || !instruction) return null;
  const watch = /^(?:Vai sui canali (?:live |in diretta )?partecipanti[. ]+)?Guarda per\s+(?:(\d{1,3})\s*(?:ora|ore|h)\s*(?:e\s+)?)?(?:(\d{1,4})\s*(?:minuto|minuti|min|m)\s*)?e (?:riscuoti|riscatta) la ricompensa (.{1,180})$/i.exec(instruction);
  if (!watch) return null;
  const minutes = Number(watch[1] || 0) * 60 + Number(watch[2] || 0);
  const reward = watch[3].replace(/\.$/, '').trim();
  if (!minutes || !reward || /Guarda per/i.test(reward)) return null;
  const image = images.find(x => x.alt.toLowerCase() === reward.toLowerCase()) ||
    images.find(x => /reward|drop|badge/i.test(x.url)) || (images.length === 1 ? images[0] : null);
  return {game, campaign:title[1].trim(), reward, minutes, until, href, icon:image?.url || ''};
}

export async function readGamingCampaigns(page) {
  try {
    const response = await page.goto(url, {waitUntil:'domcontentloaded', timeout:15000});
    if (!response?.ok()) throw Error();
    let headers;
    for (let i=0; i<45; i++) {
      const next = await page.evaluate(inspect, {action:'scan'});
      if (next && JSON.stringify(next) === JSON.stringify(headers)) break;
      headers = next;
      if (i === 44) throw Error();
      await page.waitForTimeout(300);
    }
    const result = [];
    let failed = 0;
    for (const header of headers) {
      const period = dates(header.range, Date.now());
      if (!period) continue;
      try {
        let details = await page.evaluate(inspect, {action:'open', key:header.key});
        for (let i=0; !details && i<12; i++) {
          await page.waitForTimeout(300);
          details = await page.evaluate(inspect, {action:'read', key:header.key});
        }
        if (!details) throw Error();
        const item = badge(header, details, period.until);
        if (item) result.push(item);
      } catch {
        // Il cambio di layout di un riquadro non invalida gli altri.
        failed++;
      }
    }
    if (failed && failed === headers.length) throw Error();
    return result;
  } catch {
    throw new Error('Twitch non ha mostrato un elenco affidabile delle campagne Drop attive.');
  }
}
