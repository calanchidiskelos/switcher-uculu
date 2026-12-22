import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config, makeSlot, select, batch, selectForSlot } from './core.mjs';
import { Gaming, compareRewards } from './gaming.mjs';
import { discoverPauses } from './discover-pauses.mjs';

const start = Date.UTC(2026, 11, 13, 12);
const minute = 60_000;
const campaign = (game, reward, minutes = 30) => ({
  game, reward, kind: 'badge', autoClaim: true, minutes, until: start + 120 * minute, href: '/directory/category/' + game,
});
const first = campaign('Gioco A', 'Apex Sigil', 30);
const second = campaign('Gioco B', 'Gold Recap', 45);
const third = campaign('Gioco C', 'RuneScape Santa Hat', 60);
const inventory = (earned = [], progress = []) => ({ earned, progress });

// Le chiamate di rete e le schede reali sono sostituite da sorgenti in memoria.
// Il batch e la selezione delle priorità sono quelli dell'applicazione.
function fixture(two = true) {
  const profiles = [
    { profile: 'demo', platform: 'twitch', slot: 'uno', channels: ['alpha', 'altra'], fallback: '' },
    { profile: 'demo', platform: 'twitch', slot: 'due', channels: ['beta'], fallback: '' },
  ];
  const slots = config({ mode: 'watch', intervalSeconds: 60, profiles: two ? profiles : profiles.slice(0, 1) })
    .profiles.map(makeSlot);
  const state = {
    now: start, online: [], open: [], list: [first, second, third], inventory: inventory(),
    channels: new Map([[first.game, ['canale_a']], [second.game, ['canale_b']], [third.game, ['canale_c']]]),
    approved: new Set(['canale_a', 'canale_b', 'canale_c']),
  };
  const calls = { list: 0, inventory: 0, pages: 0, live: [], games: [], open: [], verify: [], targets: [] };
  const players = { async consult(work) { calls.pages++; return work({}); } };
  const gaming = new Gaming(players, {
    time: () => state.now,
    catalog: async () => { calls.list++; return state.list; },
    inventory: async () => {
      calls.inventory++;
      if (state.inventory instanceof Error) throw state.inventory;
      return state.inventory;
    },
    verify: async (_, game, names) => {
      calls.verify.push({ game, names });
      return names.filter(name => state.approved.has(name));
    },
  });
  async function cycle() {
    const api = batch(slots, { twitch: {
      async live(names) { calls.live.push(names); return names.filter(n => state.online.includes(n)); },
      async categories(category) { calls.open.push(category); return state.open; },
      async discover() { throw Error('Ricerca generica inattesa'); },
    } });
    const badges = gaming.cycle(async game => {
      calls.games.push(game);
      return state.channels.get(game) ?? [];
    });
    const occupied = new Set(), decisions = [];
    try {
      for (const slot of slots) {
        const decision = await selectForSlot(slot, slots, api, badges, occupied, state.now, () => 0);
        // Una decisione deve risolversi prima di proporre la destinazione al player.
        calls.targets.push(decision.target);
        Object.assign(slot.status, decision);
        if (decision.target) occupied.add(decision.target);
        decisions.push(decision.target);
      }
      return decisions;
    } finally { badges.finish(); }
  }
  return { state, slots, calls, gaming, cycle };
}

test('Twitch senza filtro usa due canali diversi e mantiene quelli ancora live', async () => {
  const {state,slots,cycle,calls} = fixture();
  state.list = [];
  state.open = ['alpha','beta','login','../bad','bloccato','esterna','seconda'];
  for (const slot of slots) slot.cooldown.set('bloccato', start+minute);
  assert.deepEqual(await cycle(),['esterna','seconda']);
  assert.deepEqual(slots.map(s=>s.status.source),['open','open']);
  assert.deepEqual(calls.open,['']);
  assert.equal(calls.verify.length,0);
  state.online = ['esterna','seconda'];
  state.open = ['terza'];
  state.now += minute;
  assert.deepEqual(await cycle(),['esterna','seconda']);
  assert.deepEqual(calls.open,['']);
  state.online = ['seconda'];
  assert.deepEqual(await cycle(),['terza','seconda']);
});

test('La conferma del canale con Drop passa a un altro partecipante verificato della stessa campagna', async () => {
  const {state,slots,cycle,calls,gaming}=fixture();
  const pauses=discoverPauses(slots,null,()=>state.now);
  state.list=[first];
  state.channels.set(first.game,['canale_a','canale_b','estraneo']);
  assert.deepEqual(await cycle(),['canale_a',null]);
  assert.equal(pauses.pause(slots[0],'Conferma richiesta nel browser'),true);
  state.online=['canale_a','canale_b'];
  state.open=['canale_a','esterna'];
  state.now+=minute;
  assert.deepEqual(await cycle(),['canale_b','esterna']);
  assert.deepEqual(calls.verify.at(-1).names,['canale_b','estraneo']);
  assert.equal(gaming.status.reward,first.reward);
});

test('Un blocco rilevato nell’altra scheda durante la verifica non prenota la campagna esclusa',async()=>{
  const {state,slots,cycle,gaming}=fixture();
  const pauses=discoverPauses(slots,null,()=>state.now);
  Object.assign(slots[1].status,{source:'open',target:'canale_a'});
  state.list=[first,second];
  state.open=['canale_a'];
  const verify=gaming.verify;
  gaming.verify=async(...args)=>{
    if(args[1]===first.game) pauses.pause(slots[1],'Conferma richiesta nel browser');
    return verify(...args);
  };
  assert.deepEqual(await cycle(),['canale_b',null]);
  assert.equal(gaming.status.reward,second.reward);
});

test('La diretta casuale cede il posto all’altra lista, poi ai badge e alle proprie priorità', async () => {
  const {state,slots,cycle,calls} = fixture();
  slots[1].spec.channels = ['beta','gamma'];
  state.list = [first];
  state.inventory = inventory([first.reward]);
  state.open = ['senza_drop'];
  state.online = ['beta'];
  assert.deepEqual(await cycle(),['senza_drop','beta']);
  state.online.push('gamma','senza_drop');
  assert.deepEqual(await cycle(),['gamma','beta']);
  state.inventory = inventory();
  assert.deepEqual(await cycle(),['canale_a','beta']);
  state.online.push('alpha');
  assert.deepEqual(await cycle(),['alpha','beta']);
  assert.deepEqual(calls.open,['']);
  assert.equal(calls.inventory,3);
});

test('Una sola live esterna non viene duplicata e Discover spento non sceglie canali casuali', async () => {
  const {state,slots,cycle,calls} = fixture();
  state.list = [];
  state.open = ['esterna'];
  assert.deepEqual(await cycle(),['esterna',null]);
  slots[0].spec.fallback = slots[1].spec.fallback = null;
  state.online = ['esterna'];
  assert.deepEqual(await cycle(),[null,null]);
  assert.deepEqual(calls.open,['']);
});

test('Twitch 1 usa la lista 2 solo dopo Discover e le lascia la prima scelta', async () => {
  const {state,slots,cycle,calls} = fixture();
  slots[1].spec.channels = ['beta','gamma','delta'];
  state.online = ['delta','gamma','beta'];
  state.list = [first];
  assert.deepEqual(await cycle(), ['canale_a','beta']);
  state.inventory = inventory([first.reward]);
  state.now += minute;
  assert.deepEqual(await cycle(), ['gamma','beta']);
  assert.deepEqual(slots.map(s=>s.status.source), ['shared','priority']);
  assert.deepEqual(slots[0].status.live, []);
  assert.deepEqual(slots[1].spec.channels, ['beta','gamma','delta']);
  assert.equal(calls.live.length,2);
  state.online = ['delta','gamma'];
  state.now += minute;
  assert.deepEqual(await cycle(), ['delta','gamma']);
  state.online = ['gamma'];
  assert.deepEqual(await cycle(), [null,'gamma']);
});

test('Twitch 2 usa la lista 1, poi torna a Discover e infine alla propria lista', async () => {
  const {state,slots,cycle,calls} = fixture();
  state.online = ['altra','alpha'];
  state.list = [first];
  state.channels.set(first.game, ['altra']);
  state.approved.add('altra');
  assert.deepEqual(await cycle(), ['alpha','altra']);
  assert.equal(slots[1].status.source,'shared');
  state.now += 4*minute;
  state.channels.set(first.game, ['canale_a']);
  assert.deepEqual(await cycle(), ['alpha','canale_a']);
  assert.equal(slots[1].status.source,'fallback');
  state.online.push('beta');
  assert.deepEqual(await cycle(), ['alpha','beta']);
  assert.equal(calls.inventory,2);
  assert.equal(slots[1].status.source,'priority');
});

test('La riserva rispetta le pause di entrambe le schede e non duplica un canale', async () => {
  const {state,slots,cycle} = fixture();
  state.list = [];
  slots[1].spec.channels = ['beta','gamma','delta','epsilon'];
  state.online = [...slots[1].spec.channels];
  slots[1].cooldown.set('beta',start+minute);
  slots[0].cooldown.set('delta',start+minute);
  assert.deepEqual(await cycle(), ['epsilon','gamma']);
  state.now += minute;
  assert.deepEqual(await cycle(), ['gamma','beta']);
});

test('Inventario in errore lascia disponibili le liste e la ricerca casuale senza dichiarare badge', async () => {
  const {state,slots,cycle,gaming} = fixture();
  slots[1].spec.channels.push('gamma');
  state.online = ['beta','gamma'];
  state.open = ['esterna'];
  state.inventory = new Error('test');
  assert.deepEqual(await cycle(),['gamma','beta']);
  assert.equal(slots[0].status.source,'shared');
  state.online = ['beta'];
  assert.deepEqual(await cycle(),['esterna','beta']);
  assert.equal(slots[0].status.source,'open');
  assert.match(gaming.status.message,/Inventario Twitch non verificato/);
  assert.equal(gaming.status.remaining,null);
  state.inventory = inventory();
  assert.deepEqual(await cycle(),['canale_a','beta']);
});

test('Anche senza Discover lo scambio resta limitato a Twitch nello stesso profilo', async () => {
  const profiles = [['uno','twitch','prima',[]],['uno','twitch','seconda',['beta','gamma']],
    ['due','twitch','prima',[]],['uno','kick','kick1',[]],['uno','kick','kick2',['alfa','altro']]];
  const slots = config({mode:'watch', intervalSeconds:60,
    profiles:profiles.map(([profile,platform,slot,channels])=>({profile,platform,slot,channels}))}).profiles.map(makeSlot);
  const live = async names=>names;
  const api = batch(slots,{twitch:{live},kick:{live}});
  const pick = s=>selectForSlot(s,slots,api,null,new Set(),start).then(d=>d.target);
  assert.deepEqual(await Promise.all([pick(slots[0]),pick(slots[2]),pick(slots[3])]),['gamma',null,null]);
});

test('Gaming conta una sola volta gli stemmi acquisiti anche in altri giochi o canali', () => {
  const list = [first, { ...second, reward: ' APEX\u200b  SIGIL ' }, second, third,
    { ...third, reward: 'Scaduto', until: start - minute }, { ...third, reward: 'Invalido', minutes: 0 }];
  const summary = compareRewards(list, inventory(['apex sigil', 'RUNEscape santa hat', 'Estraneo'],
    [{ reward: 'Gold Recap', percent: 45 }]), start);
  assert.equal(summary.total, 3);
  assert.equal(summary.earned, 2);
  assert.equal(summary.remaining, 1);
  assert.deepEqual(summary.missing.map(c => [c.reward, c.percent]), [['Gold Recap', 45]]);
});

test('Discover cerca anche le emote, ignora i Drop di gioco e lascia invariati i dati degli stemmi per Telegram', async () => {
  const {state,cycle,calls,gaming} = fixture();
  state.list = [{...first,kind:'emote'},second,{...third,kind:'game'},{...third,kind:undefined}];
  state.inventory = inventory([], [{reward:first.reward,percent:65}]);
  assert.deepEqual(await cycle(),['canale_a','canale_b']);
  const g=gaming.status;
  assert.deepEqual(calls.games,[first.game,second.game]);
  assert.deepEqual([g.total,g.earned,g.remaining,g.reward,g.game],[1,0,1,second.reward,second.game]);
  assert.deepEqual([g.rewards.total,g.rewards.remaining,g.rewards.kind,g.rewards.progress],[2,2,'emote',65]);
  state.inventory=inventory([first.reward,second.reward]);
  state.now+=minute;
  assert.deepEqual(await cycle(),[null,null]);
  assert.equal(g.rewards.earned,2);
  assert.equal(g.earned,1);
  assert.equal(g.reward,null);
  assert.equal(g.rewards.kind,undefined);
  state.online=['alpha','beta'];
  assert.deepEqual(await cycle(),['alpha','beta']);
  assert.equal(g.rewards,null);
});

test('Emote al 100% in attesa di riscatto, nessuna nuova ricerca e nessun falso stemma', async () => {
  const {state,cycle,calls,gaming}=fixture(false);
  state.list=[{...first,kind:'emote',autoClaim:false}];
  assert.deepEqual(await cycle(),['canale_a']);
  assert.doesNotMatch(gaming.status.message,/automatic/i);
  assert.equal(gaming.status.reward,null);
  assert.equal(gaming.status.total,0);
  state.inventory=inventory([],[{reward:first.reward,percent:100}]);
  assert.deepEqual(await cycle(),[null]);
  assert.deepEqual(gaming.status.rewards.pending,[first.reward]);
  assert.equal(gaming.status.rewards.earned,0);
  assert.equal(calls.games.length,1);
  state.inventory=inventory([first.reward]);
  assert.deepEqual(await cycle(),[null]);
  assert.deepEqual(gaming.status.rewards.pending,[]);
  assert.equal(gaming.status.rewards.earned,1);
  state.inventory=new Error();
  await cycle();
  assert.equal(gaming.status.rewards,null);
});

test('Due livelli di emote della stessa campagna occupano una sola scheda', async () => {
  const {state,cycle,gaming}=fixture();
  const emote={...first,kind:'emote',campaignKey:'campagna'};
  state.list=[emote,{...emote,reward:'Seconda',minutes:60},third];
  state.channels.set(first.game,['canale_a','canale_b']);
  assert.deepEqual(await cycle(),['canale_a','canale_c']);
  state.online=['canale_a','canale_c'];
  state.inventory=inventory([first.reward]);
  assert.deepEqual(await cycle(),['canale_a','canale_c']);
  assert.equal(gaming.status.rewards.reward,'Seconda');
  assert.equal(gaming.status.rewards.earned,1);
});

test('Due liste con priorità attive non aprono campagne, inventario o directory', async () => {
  const { state, calls, slots, cycle } = fixture();
  state.online = ['beta', 'altra', 'alpha'];
  assert.deepEqual(await cycle(), ['alpha', 'beta']);
  state.now += minute;
  state.online = ['beta', 'altra'];
  assert.deepEqual(await cycle(), ['altra', 'beta']);
  assert.deepEqual(slots.map(s => s.status.source), ['priority', 'priority']);
  assert.equal(calls.live.length, 2);
  assert.equal(calls.pages + calls.list + calls.inventory + calls.verify.length + calls.games.length, 0);
});

test('Ogni scheda interrompe Discover indipendentemente quando torna una propria priorità', async () => {
  const { state, cycle, slots, calls, gaming } = fixture();
  state.channels.set(first.game, ['alpha', 'beta', 'canale_a']);
  state.approved.add('alpha').add('beta');
  state.online = ['beta'];
  assert.deepEqual(await cycle(), ['canale_a', 'beta']);
  assert.deepEqual(calls.verify[0].names, ['canale_a']);
  assert.deepEqual(slots.map(s => s.status.source), ['fallback', 'priority']);
  state.now += minute;
  state.online = ['alpha', 'canale_a'];
  assert.deepEqual(await cycle(), ['alpha', 'canale_a']);
  assert.deepEqual(slots.map(s => s.status.source), ['priority', 'fallback']);
  state.online.push('beta');
  assert.deepEqual(await cycle(), ['alpha', 'beta']);
  assert.equal(calls.inventory, 2);
  assert.equal(gaming.status.reward, null);
});

test('Due schede scelgono due stemmi e due canali distinti con una lettura condivisa per ciclo', async () => {
  const { state, cycle, calls, gaming } = fixture();
  state.list = [first, { ...first, game: 'Alternativo' }, second];
  state.channels.set(second.game, ['canale_a', 'canale_b']);
  assert.deepEqual(await cycle(), ['canale_a', 'canale_b']);
  assert.deepEqual(calls.games, [first.game, second.game]);
  assert.equal(gaming.status.total, 2);
  assert.equal(gaming.status.remaining, 2);
  assert.equal(calls.inventory, 1);
  assert.equal(calls.list, 1);
  state.now += minute;
  state.online = ['canale_a', 'canale_b'];
  assert.deepEqual(await cycle(), ['canale_a', 'canale_b']);
  assert.equal(calls.live.length, 2);
  assert.equal(calls.list, 1);
  assert.equal(calls.inventory, 2);
  state.now += 15 * minute;
  await cycle();
  assert.equal(calls.list, 2);
  assert.equal(calls.inventory, 3);
});

test('Un solo stemma mancante non viene assegnato due volte, anche con più dirette disponibili', async () => {
  const { state, cycle, gaming } = fixture();
  state.inventory = inventory([second.reward, third.reward]);
  state.channels.set(first.game, ['canale_a', 'canale_b']);
  assert.deepEqual(await cycle(), ['canale_a', null]);
  assert.equal(gaming.status.reward, first.reward);
  assert.equal(gaming.status.earned, 2);
});

test('Riscatto in inventario cambia campagna anche se la vecchia diretta continua', async () => {
  const { state, calls, cycle, gaming } = fixture(false);
  state.inventory = inventory([third.reward], [{ reward: second.reward, percent: 42 }]);
  assert.deepEqual(await cycle(), ['canale_b']);
  assert.equal(gaming.status.progress, 42);
  state.online = ['canale_b'];
  state.now += minute;
  state.inventory = inventory([second.reward, third.reward]);
  assert.deepEqual(await cycle(), ['canale_a']);
  assert.equal(gaming.status.reward, first.reward);
  state.online.push('canale_a');
  state.now += minute;
  state.inventory = inventory([first.reward, second.reward, third.reward]);
  assert.deepEqual(await cycle(), [null]);
  assert.equal(gaming.status.remaining, 0);
  assert.equal(gaming.status.reward, null);
  assert.deepEqual(calls.games, [second.game, first.game]);
});

test('Il 100% in attesa di accredito non è un riscatto e non richiede altri canali', async () => {
  const { state, calls, cycle, gaming } = fixture(false);
  state.list = [first];
  state.inventory = inventory([], [{ reward: first.reward, percent: 100 }]);
  assert.deepEqual(await cycle(), [null]);
  assert.equal(gaming.status.earned, 0);
  assert.equal(gaming.status.remaining, 1);
  assert.equal(calls.games.length, 0);
  assert.match(gaming.status.message, /attesa/i);
  state.now += minute;
  state.inventory = inventory([first.reward]);
  assert.deepEqual(await cycle(), [null]);
  assert.equal(gaming.status.earned, 1);
  assert.equal(gaming.status.remaining, 0);
});

test('Inventario inaffidabile non consente di riproporre come valido uno stemma precedente', async () => {
  for (const bad of [null, { earned: [] }, new Error('dettagli privati')]) {
    const { state, calls, cycle, gaming } = fixture(false);
    assert.deepEqual(await cycle(), ['canale_a']);
    state.now += minute;
    state.online = ['canale_a'];
    state.inventory = bad;
    assert.deepEqual(await cycle(),[null]);
    assert.match(gaming.status.message,/inventario twitch/i);
    assert.doesNotMatch(gaming.status.message,/privati/);
    assert.deepEqual(calls.targets, ['canale_a',null]);
    assert.equal(calls.verify.length, 1);
    assert.equal(gaming.status.reward, null);
    assert.equal(gaming.status.remaining, null);
    state.now += minute;
    state.inventory = inventory([first.reward]);
    assert.deepEqual(await cycle(), ['canale_b']);
  }
});

test('Nessuna destinazione senza conferma del canale, anche se il primo continua a trasmettere', async () => {
  const { state, cycle } = fixture(false);
  state.list = [first];
  assert.deepEqual(await cycle(), ['canale_a']);
  state.now += minute;
  state.online = ['canale_a'];
  state.approved.clear();
  assert.deepEqual(await cycle(), [null]);
});

test('Lo stesso stemma rimane raggiungibile su un secondo gioco se il primo non ha canali confermati', async () => {
  const { state, cycle, gaming, calls } = fixture();
  state.list = [first, campaign(second.game, first.reward, 40)];
  state.approved.delete('canale_a');
  assert.deepEqual(await cycle(), ['canale_b', null]);
  assert.deepEqual(calls.games, [first.game, second.game]);
  assert.equal(gaming.status.total, 1);
  assert.equal(gaming.status.game, second.game);
  state.inventory = inventory([first.reward]);
  state.now += minute;
  assert.deepEqual(await cycle(), [null, null]);
  assert.equal(gaming.status.earned, 1);
  assert.equal(calls.games.length, 2);
});

test('Con il lettore reale simulato, i soli progressi non convalidano la griglia dei riscatti', async () => {
  const { slots } = fixture(false);
  const page = {
    goto: async () => ({ ok: () => true }),
    evaluate: async () => ({
      observed: true, end: true, height: 900, busy: false, earned: [],
      progress: [{ reward: first.reward, percent: 35 }],
    }),
    waitForTimeout: async () => {},
  };
  const players = { consult: work => work(page) };
  const gaming = new Gaming(players, { catalog: async () => [first], time: () => start });
  let queries = 0;
  const cycle = gaming.cycle(async () => { queries++; return ['canale_a']; });
  const api = batch(slots, { twitch: { live: async () => [] } });
  await assert.rejects(select(slots[0], cycle.forSlot(slots[0], api, new Set()), start), /inventario twitch/i);
  assert.equal(queries, 0);
  assert.equal(gaming.status.checkedAt, null);
});

test('Un controllo già avviato non propone canali dopo lo scollegamento', async () => {
  const { cycle, gaming } = fixture(false);
  const entered = Promise.withResolvers(), decision = Promise.withResolvers();
  gaming.verify = async () => { entered.resolve(); return decision.promise; };
  const pending = cycle();
  await entered.promise;
  gaming.reset();
  decision.resolve(['canale_a']);
  assert.deepEqual(await pending, [null]);
  assert.equal(gaming.status.reward, null);
  assert.equal(gaming.status.total, null);
});
