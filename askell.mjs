// Adattato da https://github.com/calanchidiskelos/askell-auto-lurk
// Solo la pagina di Askell gestisce l'accesso, il lurk e le frasi del canale.
const home = 'https://askell.it/#lurk';
const pages = [home, 'https://www.askell.it/#lurk'];
const pending = new WeakSet();
const lastAttempt = new WeakMap();
const awaitingRestart = new WeakSet();
const result = (live, state, error = null) => ({ live, state, error });

// Legge solo lo stato visibile del collegamento. Il sito continua a gestire
// la sessione, la finestra Twitch e le eventuali conferme dell'utente.
export async function askellLinked(page) {
  if(!page || page.isClosed?.() || page.isDetached?.() || !pages.includes(page.url())) return null;
  return page.evaluate(allowed=>{
    if(!allowed.includes(location.href)) return null;
    const profile=document.querySelector('#live .profilo');
    if(!profile?.getClientRects().length) return null;
    if(profile.classList.contains('collegato')) return true;
    return /collegati con twitch/i.test(profile.innerText)?false:null;
  },pages).catch(()=>null);
}
export async function requestAskellLink(page) {
  if(await askellLinked(page)!==false) return false;
  const action=page.locator('#live .profilo').getByText('Collegati con Twitch',{exact:true});
  if(await action.count()!==1 || !pages.includes(page.url())) return false;
  await action.click({timeout:5000});
  for(let i=0;i<20;i++) {
    if(await askellLinked(page)===true) return true;
    await page.waitForTimeout(350);
  }
  return false;
}

async function pauseEmbed(page) {
  const main=page.mainFrame?.()??page;
  for (const frame of page.frames?.()??main.childFrames()) {
    if (frame.parentFrame() !== main || !pages.includes(page.url())) continue;
    const url = new URL(frame.url());
    if (url.origin !== 'https://player.twitch.tv' ||
        url.searchParams.get('channel')?.toLowerCase() !== 'askelll') continue;
    const handle = await frame.frameElement();
    try {
      const embedded = await handle.evaluate((element, allowed) => {
        if (!allowed.includes(location.href) || !element.matches('#live .player-video iframe[src]')) return false;
        const src = new URL(element.src);
        return src.origin === 'https://player.twitch.tv' && src.searchParams.get('channel')?.toLowerCase() === 'askelll';
      }, pages);
      if (!embedded) continue;
      await frame.evaluate(() => {
        if (window.parent === window || (window.parent!==window.top &&
            !['http://127.0.0.1:17841','http://localhost:17841'].includes(location.ancestorOrigins[1])) ||
            !['https://askell.it', 'https://www.askell.it'].includes(location.ancestorOrigins[0]) ||
            location.origin !== 'https://player.twitch.tv' ||
            new URL(location.href).searchParams.get('channel')?.toLowerCase() !== 'askelll') return;
        document.querySelectorAll('video').forEach(video => { if (!video.paused) video.pause(); });
      });
    } finally {
      await handle.dispose();
    }
  }
}

// Tutto il controllo della pagina avviene nello stesso documento. Nessun dato
// personale o valore dei campi di testo viene restituito al processo Node.
async function inspect({ allowed, auto, waiting, restartPending }) {
  const here = location.href;
  if (!allowed.includes(here)) return 'away';
  const badge = () => document.querySelector('#live .monitor-stato')?.getAttribute('data-campo');
  const before = badge();
  const start = Date.now();
  const response = await fetch('/api/canale', {
    credentials: 'omit', cache: 'no-store', redirect: 'error',
    headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return 'unknown';
  const data = await response.json();
  if (location.href !== here) return 'away';
  if (typeof data?.inOnda !== 'boolean' || Date.now() - start > 15_000 || before !== badge()) return 'unknown';
  if (!data.inOnda) return 'offline';
  if (before && before !== 'diretta.testi.inOnda') return 'unknown';

  const visible = el => el && !el.closest('[hidden],[inert],[aria-hidden="true"]') &&
    el.getClientRects().length > 0 && (!el.checkVisibility || el.checkVisibility({ checkOpacity: true }));
  const text = el => (el.innerText || '').replace(/\s+/g, ' ').trim();
  const panel = document.querySelector('#live #lurk');
  if (!visible(panel)) return 'panel';
  const switches = panel.querySelectorAll('button[role="switch"][aria-labelledby="lurk-titolo"]');
  const control = switches[0];
  const active = switches.length === 1 && control.getAttribute('aria-checked') === 'true';
  if (!auto) return active ? 'active' : 'observe';
  const restartLabel = 'Riattiva la modalità lurk';
  const expired = 'Non hai risposto: lurk spento';
  const prompts = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"], .lurk-avviso, ' +
    'iframe[src*="captcha" i], iframe[src*="challenges.cloudflare.com" i], [id*="captcha" i], ' +
    '[class*="captcha" i], input[type="password"]';
  // La finestra di ripristino può essere esterna a #lurk. Non rispondere
  // alle domande di presenza, ai consensi o a una seconda finestra aperta.
  const open = [...document.querySelectorAll(prompts)].filter(visible);
  let restart = null;
  if (open.length) {
    const notice = open[0];
    if (open.length !== 1 || !notice.matches?.('.lurk-avviso') || active) return 'manual';
    const expected = expired + '. Clicca per riattivarla. ' + restartLabel + ' Lascia spenta';
    const compact = s => s.replace(/\s+/g, '');
    if (compact(text(notice)) !== compact(expected)) return 'manual';
    const buttons = [...notice.querySelectorAll('button')].filter(visible);
    if (buttons.length !== 2 || text(buttons[0]) !== restartLabel || text(buttons[1]) !== 'Lascia spenta') return 'manual';
    restart = buttons[0];
  }
  if (active) return 'active';
  if (waiting) return 'wait';
  if (restartPending) return 'manual';
  if (!visible(document.querySelector('#live .profilo.collegato'))) return 'link';

  const info = text(panel);
  const fields = [...panel.querySelectorAll('textarea,input:not([type]),input[type="text"],[contenteditable="true"]')];
  const counts = [...info.matchAll(/\b(\d+)\s*\/\s*200\b/g)];
  if (!info.includes('Finché non ne salvi uno, il lurk usa le frasi del canale.') ||
      counts.length !== 2 || counts.some(match => match[1] !== '0') ||
      fields.length !== 2 || !fields.every((field, i) => visible(field) && field.value === '' &&
        !field.defaultValue && (i === 1 || /^Per esempio:/i.test(field.placeholder)) &&
        info.includes('Messaggio ' + (i + 1)))) return 'custom';

  const stopped = restart !== null || info.includes(expired);
  const retries = [...panel.querySelectorAll('button')].filter(button =>
    visible(button) && text(button) === restartLabel);
  if (switches.length > 1 || (control && control.getAttribute('aria-checked') !== 'false')) return 'panel';
  if (restart) {
    if (retries.some(button => button !== restart)) return 'manual';
  } else if (retries.length !== (stopped ? 1 : 0)) return 'manual';
  const action = restart || (stopped ? retries[0] : control);
  if (!visible(action) || action.matches(':disabled,[aria-disabled="true"]') ||
      (action.form && action.type !== 'button')) return 'panel';
  // Non aggirare una finestra di consenso che copre il pulsante.
  if (!restart) action.scrollIntoView({ block: 'center', behavior: 'instant' });
  const r = action.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  if (!hit || !action.contains(hit) || location.href !== here || Date.now() - start > 15_000) return 'manual';
  action.click();
  return stopped ? 'restart' : 'start';
}

export async function checkAskell(page, auto = false) {
  if (pending.has(page)) return result(null, 'Controllo già in corso');
  pending.add(page);
  const enabled = auto === true;
  const waiting = Date.now() - (lastAttempt.get(page) ?? -Infinity) < 60_000;
  try {
    if (page.url() === 'about:blank') {
      await page.goto(home, { waitUntil: 'domcontentloaded', timeout: 15_000 });
    }
    if (!pages.includes(page.url())) return result(null, 'Torna alla sezione lurk di Askell');
    if (enabled) await pauseEmbed(page).catch(() => false);
    const decision = await page.evaluate(inspect, {
      allowed: pages, auto: enabled, waiting, restartPending: awaitingRestart.has(page),
    });
    if (decision === 'active' || decision === 'offline') awaitingRestart.delete(page);
    switch (decision) {
      case 'offline': return result(false, 'Askelll offline');
      case 'active': return result(true, 'Lurk attivo');
      case 'observe': return result(true, 'In diretta · sola osservazione');
      case 'wait': return result(true, 'In attesa della conferma del sito');
      case 'away': return result(null, 'Torna alla sezione lurk di Askell');
      case 'panel': return result(true, 'In attesa del comando lurk');
      case 'manual': return result(true, 'Verifica la richiesta aperta su Askell');
      case 'link': return result(true, 'Collega personalmente Twitch su Askell');
      case 'custom': return result(true, 'Controlla i messaggi', 'Frasi predefinite non confermate. Nessun clic.');
      case 'restart':
      case 'start':
        // Un solo tentativo per episodio. Il controllo successivo deve
        // osservare il lurk attivo o la fine della diretta prima di riprovare.
        if (decision === 'restart') awaitingRestart.add(page);
        lastAttempt.set(page, Date.now());
        return result(true, decision === 'restart' ? 'Riattivazione richiesta' : 'Attivazione richiesta');
      default: return result(null, 'Diretta da verificare', 'Stato di Askell non confermato.');
    }
  } catch {
    // Anche se la pagina si chiude subito dopo un clic non ripeterlo subito.
    if (enabled && !waiting) lastAttempt.set(page, Date.now());
    return result(null, 'Controllo non riuscito', 'Pagina o stato di Askell non disponibili.');
  } finally {
    pending.delete(page);
  }
}
