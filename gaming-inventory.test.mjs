import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { readGamingInventory } from './gaming-inventory.mjs';

const expected = 'https://www.twitch.tv/drops/inventory';
const header = 'Drop e ricompense\nInventario\nTutte le campagne\nStemma social media\nDrop\nIn avanzamento';
const history = 'Riscosso\nSaranno visibili solo le ricompense Drop riscattate entro gli ultimi sei mesi.';
const visible = { closest: () => null, getClientRects: () => [1] };
const claimed = name => ({ text: '10 giorni fa\n1\n' + name });

// Documenti simulati. Il mock non offre autenticazione, pulsanti, richieste o rete.
function fixture(cards, options = {}) {
  const visits = [];
  let time = 0;
  const area = { scrollTop: 0, scrollHeight: options.height ?? 480, clientHeight: 480,
    getBoundingClientRect: () => ({ bottom: 480 }) };
  const page = {
    async goto(url) { visits.push(url); return { ok: () => !options.failed }; },
    async waitForTimeout(ms) { time += ms; },
    async evaluate(fn) {
      const current = typeof cards === 'function' ? cards(area.scrollTop, time) : cards;
      const other = { ...visible, innerText: 'Altre ricompense',
        getBoundingClientRect: () => ({ top: 910 - area.scrollTop }) };
      const active = x => x.active ?? x.text.includes('%');
      const main = {
        ...visible, parentElement: area,
        innerText: [options.heading ?? header, ...current.filter(active).map(x => x.text),
          history, ...current.filter(x => !active(x) && !x.other).map(x => x.text),
          ...(options.other ? [other.innerText, ...current.filter(x => x.other).map(x => x.text)] : [])].join('\n'),
        querySelectorAll: selector => selector === 'img' ? images :
          selector.startsWith('h1') ? [other] : options.busy ? [visible] : [],
      };
      const images = current.map(({ text, hidden, check, extra, disabled }) => {
        const image = { ...visible, getClientRects: () => hidden ? [] : [1] };
        const wrap = { innerText: text, parentElement: main, querySelectorAll: selector =>
          selector === 'img' ? (extra ? [image, image] : [image]) :
          (selector.startsWith('button:disabled') ? disabled : check) ? [visible] : [] };
        image.parentElement = wrap;
        return image;
      });
      const document = {
        body: main, scrollingElement: area, querySelector: () => main,
        querySelectorAll: () => options.login ? [visible] : [],
      };
      const location = new URL(options.redirect ?? expected);
      return runInNewContext('(' + fn.toString() + ')()', {
        document, location, innerHeight: 480, getComputedStyle: () => ({ overflowY: 'auto' }),
      });
    },
  };
  return { page, area, visits };
}

test('Inventario legge i nomi esatti e le quantità non duplicano i riscatti', async () => {
  const { page, visits } = fixture([
    claimed('RuneScape Santa Hat'), { text: '10 giorni fa\n2\nRuneScape Quest Icon' },
    claimed('RuneScape Santa Hat'), { text: 'BADGE\nProva 2026', check: true },
    { text: 'Un’ora fa\n1\nAltra icona' }, { text: 'l’altro ieri\n1\nGold Recap' },
    { text: '7 ore fa\n1\nExtraction_in' },
  ]);
  assert.deepEqual(await readGamingInventory(page), {
    earned: ['RuneScape Santa Hat', 'RuneScape Quest Icon', 'Prova 2026', 'Altra icona', 'Gold Recap', 'Extraction_in'], progress: [],
  });
  assert.deepEqual(visits, [expected]);
});

test('Inventario mantiene le percentuali separate dai riscatti anche al 100%', async () => {
  const { page } = fixture([
    { text: 'Common\n10% di 1 ora' }, { text: 'Rare\n5% di 2 ore' }, { text: 'Seconda icona\n100%\nRiscatta' },
    { text: 'Terza icona\n0,5 %' }, { text: 'Fuori intervallo\n101%' },
    { text: 'Senza spunta\nBADGE' }, { text: 'CODICE\nPremio\nRiscatta' },
    { text: '5 giorni fa\n2\nPremio in sospeso\nRiscatta' },
    { ...claimed('Nascosto'), hidden: true }, { ...claimed('Gruppo ambiguo'), extra: true },
  ]);
  assert.deepEqual(await readGamingInventory(page), {
    earned: [],
    progress: [{ reward: 'Common', percent: 10 }, { reward: 'Rare', percent: 5 }, { reward: 'Seconda icona', percent: 100 },
      { reward: 'Terza icona', percent: 0.5 }],
  });
});

test('Le emote della cronologia richiedono una data o una conferma di riscatto', async () => {
  const { page } = fixture([
    { text: 'Emote\nGattoBlu', check: true }, { text: 'Emote di Twitch\nGattoVerde\nRiscattata' },
    { text: 'Un’ora fa\nEmote Twitch\nGattoViola' }, { text: 'Ieri\n1\nGattoRosa\nEmote' },
    { text: 'Emote\nSenza conferma' }, { text: 'Emote\nSolo progressi\nRiscattata', active: true },
    { text: 'Emote\nDa riscuotere\nRiscuoti ora', check: true },
    { text: 'Ieri\nEmote\nNon collegata\nCollega account' },
  ]);
  assert.deepEqual(await readGamingInventory(page), {
    earned: ['GattoBlu', 'GattoVerde', 'GattoViola', 'GattoRosa'], progress: [],
  });
});

test('Le emote pronte al riscatto rimangono in avanzamento al 100% senza interazioni', async () => {
  const { page } = fixture([
    claimed('Stemma dorato'),
    { text: 'Emote\nPrima\nRiscuoti ora', active: true },
    { text: 'Emote di Twitch\nSeconda\nRiscatta', active: true },
    { text: 'Terza\n100% di 1 ora\nRiscatta ora' },
    { text: 'Emote\nQuarta\n45% di 2 ore\nRiscuoti', disabled: true },
    { text: 'Emote\nQuinta\nRiscuoti', active: true, disabled: true },
    { text: 'Emote\nSesta\nRiscatta\nCollega account', active: true },
    { text: 'Emote\nSettima\nRiscuoti con un abbonamento', active: true },
  ]);
  assert.deepEqual(await readGamingInventory(page, ['Stemma dorato', 'Prima', 'Seconda', 'Terza', 'Quarta']), {
    earned: ['Stemma dorato'], progress: [
      { reward: 'Prima', percent: 100 }, { reward: 'Seconda', percent: 100 },
      { reward: 'Terza', percent: 100 }, { reward: 'Quarta', percent: 45 },
    ],
  });
});

test('Inventario si ferma prima dei premi non pertinenti anche se sembrano schede valide', async () => {
  const { page, area } = fixture([claimed('Apex Sigil'), { ...claimed('Altro premio'), other: true }],
    { other: true, height: 3000 });
  assert.deepEqual((await readGamingInventory(page)).earned, ['Apex Sigil']);
  assert.equal(area.scrollTop, 430);
});

test('Inventario scorre il contenitore, aspetta il caricamento e conserva le schede già viste', async () => {
  const { page, area } = fixture((scroll, time) => {
    if (scroll < 500) return [claimed('Prima')];
    if (time < 1300) return [];
    return [claimed('Seconda')];
  }, { height: 1650 });
  assert.deepEqual((await readGamingInventory(page)).earned, ['Prima', 'Seconda']);
  assert.ok(area.scrollTop >= 1000);
});

test('Smette di scorrere solo se trova tutti i badge cercati fra i riscossi', async () => {
  const {page,area}=fixture([claimed('Primo'),claimed('Secondo')],{height:60000});
  assert.deepEqual((await readGamingInventory(page,['primo','Secondo'])).earned,['Primo','Secondo']);
  assert.ok(area.scrollTop<500);
  await assert.rejects(readGamingInventory(fixture([claimed('Primo'),{text:'Secondo\n100%'}],
    {height:60000}).page,['Primo','Secondo']),/non verificato/);
});

test('Inventario rifiuta pagine non verificate e non propaga dati privati negli errori', async () => {
  const invalid = [{ redirect: 'https://example.net/drops/inventory' }, { login: true }, { failed: true },
    { heading: 'Inventario' }, { busy: true }];
  for (const bad of invalid) {
    await assert.rejects(readGamingInventory(fixture([claimed('Prova')], bad).page), /non verificato/);
  }
  await assert.rejects(readGamingInventory(fixture([]).page), /non verificato/);
  await assert.rejects(readGamingInventory({ goto() { throw Error('token-riservato'); } }),
    e => e.message.includes('non verificato') && !e.message.includes('token-riservato'));
});
