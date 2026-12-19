import { test } from 'node:test';
import assert from 'node:assert/strict';
import { batch, config, makeSlot, select, selectForSlot, validName } from './core.mjs';

const twitch = { profile: 'uno', platform: 'twitch', channels: ['alpha', 'beta'] };
const kick = { profile: 'uno', platform: 'kick', channels: ['demo-tv'] };
const options = { mode: 'observe', intervalSeconds: 60, profiles: [twitch, kick] };
const slotsOf = (...profiles) => config({ ...options, profiles }).profiles.map(makeSlot);
const mockApi = (online, candidates) => ({
  async live() { return new Set(online); },
  async discover() {
    assert.ok(candidates, 'La ricerca di alternative deve rimanere inattiva.');
    return candidates;
  },
});

test('Tre schede nello stesso profilo conservano identità, priorità e cronologie separate', () => {
  const [first, second, third] = slotsOf(
    { ...twitch, channels: [' Alpha ', 'Beta', 'ALPHA'], points: true },
    { ...twitch, slot: 'secondo', channels: ['beta', 'alpha'], fallback: ' Chess ' },
    { ...kick, points: true, fallback: ' ' },
  );
  assert.deepEqual([first, second, third].map(s => s.status.id), ['uno / twitch', 'uno / secondo', 'uno / kick']);
  assert.deepEqual(first.spec.channels, ['alpha', 'beta']);
  assert.deepEqual(second.spec.channels, ['beta', 'alpha']);
  assert.equal(first.spec.points, true);
  assert.equal(third.spec.points, false);
  assert.equal(first.spec.fallback, null);
  assert.equal(second.spec.fallback, 'Chess');
  assert.equal(third.spec.fallback, '');
  first.cooldown.set('beta', 100);
  first.recent.set('alpha', 0);
  assert.equal(second.cooldown.size, 0);
  assert.equal(second.recent.size, 0);
});

test('Una coppia profilo e slot deve essere unica anche tra piattaforme diverse', () => {
  assert.throws(() => slotsOf(twitch, twitch));
  assert.throws(() => slotsOf(twitch, { ...kick, slot: 'twitch' }));
  assert.doesNotThrow(() => slotsOf(twitch, { ...twitch, profile: 'due' }));
  for (const slot of ['../test', 'A B', 'ConMaiuscole', 3]) {
    assert.throws(() => slotsOf({ ...twitch, slot }));
  }
});

test('Modalità, intervalli e configurazioni errate vengono rifiutati prima delle richieste', () => {
  assert.doesNotThrow(() => config({ ...options, mode: 'watch', intervalSeconds: 600 }));
  for (const bad of [{ mode: 'other' }, { profiles: [] }, ...[59, 601, 60.5, '60'].map(intervalSeconds => ({ intervalSeconds }))]) {
    assert.throws(() => config({ ...options, ...bad }));
  }
  for (const bad of [
    { profile: '../uno' }, { platform: 'toString' }, { channels: 'alpha' },
    { channels: ['https://kick.com/alpha'] }, { channels: ['@alpha'] },
    { fallback: 'x'.repeat(81) }, { fallback: false }, { points: 'true' },
  ]) assert.throws(() => slotsOf({ ...twitch, ...bad }));
});

test('I nomi canale ammessi rispettano le regole della piattaforma', () => {
  assert.equal(validName('kick', 'demo-tv'), true);
  assert.equal(validName('twitch', 'demo-tv'), false);
  assert.equal(validName('twitch', 'a_b'), true);
  assert.equal(validName('twitch', 'ab'), false);
  for (const platform of ['twitch', 'kick']) {
    for (const name of ['', 'settings', 'login', 'foo/bar', 'bar?x', 'abc#x', 'x'.repeat(26), null]) {
      assert.equal(validName(platform, name), false);
    }
  }
});

test('Una sola verifica per piattaforma include anche la live alternativa attuale', async () => {
  const slots = slotsOf(twitch, { ...twitch, slot: 'due', channels: ['beta', 'terzo'] }, kick);
  slots[0].status.target = 'extra';
  const calls = [];
  const client = { async live(names) { calls.push(names); return names; } };
  const api = batch(slots, { twitch: client, kick: client });
  const [a, b, c] = await Promise.all([api.live('twitch'), api.live('twitch'), api.live('kick')]);
  assert.equal(calls.length, 2);
  assert.deepEqual(a, new Set(['alpha', 'beta', 'terzo', 'extra']));
  assert.deepEqual(c, new Set(['demo-tv']));
  a.clear();
  assert.equal(b.size, 4);
  assert.deepEqual(await batch(slotsOf({ ...kick, channels: [] }), {}).live('kick'), new Set());
});

test('La ricerca di alternative viene condivisa solo per stessa piattaforma, categoria e ciclo', async () => {
  const calls = [];
  const client = { async discover(category) { calls.push(category); return ['third']; } };
  const clients = { twitch: client, kick: client };
  const api = batch([], clients);
  await Promise.all([api.discover('twitch', 'Chess'), api.discover('twitch', 'Chess'),
    api.discover('kick', 'Chess'), api.discover('kick', '')]);
  await batch([], clients).discover('kick', '');
  assert.deepEqual(calls, ['Chess', 'Chess', '', '']);
});

test('La priorità segue la lista della singola scheda, anche dopo la scadenza della pausa', async () => {
  const [first, second] = slotsOf(twitch, { ...twitch, slot: 'due', channels: ['beta', 'alpha'] });
  const api = mockApi(['beta', 'alpha']);
  assert.deepEqual(await select(first, api, 1), { target: 'alpha', source: 'priority', live: ['alpha', 'beta'] });
  assert.equal((await select(second, api, 1)).target, 'beta');
  first.cooldown.set('alpha', 100);
  assert.equal((await select(first, api, 99)).target, 'beta');
  assert.equal((await select(first, api, 100)).target, 'alpha');
  assert.equal(first.cooldown.size, 0);
  assert.deepEqual(await select(first, mockApi([])), { target: null, source: null, live: [] });
});

test('Una live alternativa rimane attiva finché non torna un canale prioritario', async () => {
  const [slot] = slotsOf({ ...twitch, fallback: 'Chess' });
  Object.assign(slot.status, { target: 'extra', source: 'fallback' });
  assert.deepEqual(await select(slot, mockApi(['extra'],['extra','newlive'])), { target: 'extra', source: 'fallback', live: [] });
  assert.equal((await select(slot, mockApi(['extra'],[]))).target,null);
  assert.equal((await select(slot, mockApi(['extra', 'beta']))).target, 'beta');
});

test('Esclude percorsi, canali in pausa e priorità offline. Evita le visite recenti se possibile', async () => {
  const [slot] = slotsOf({ ...kick, fallback: '' });
  slot.cooldown.set('skip', 200);
  slot.recent.set('seen', 50);
  const api = mockApi([], ['skip', 'login', 'demo-tv', '../bad', 'seen', 'fresh', 'ultimo']);
  assert.deepEqual(await select(slot, api, 100, () => 0.9), { target: 'ultimo', source: 'fallback', live: [] });
  assert.equal((await select(slot, api, 101, () => 0)).target, 'fresh');
  assert.equal((await select(slot, api, 102, () => 0)).target, 'seen');
  assert.equal((await select(slot, mockApi([], []), 103)).target, null);
});

test('Lo storico delle alternative tiene al massimo cinquanta canali e scade dopo un giorno', async () => {
  const [slot] = slotsOf({ ...twitch, fallback: 'Chess' });
  for (let n = 0; n < 51; n++) await select(slot, mockApi([], ['canale' + n]), n);
  assert.equal(slot.recent.size, 50);
  assert.equal(slot.recent.has('canale0'), false);
  await select(slot, mockApi(['alpha']), 86_400_050);
  assert.equal(slot.recent.size, 0);
});

test('Un errore API non significa offline e lascia invariata la scelta corrente', async () => {
  const slots = slotsOf({ ...twitch, fallback: '' });
  const [slot] = slots;
  Object.assign(slot.status, { target: 'beta', source: 'priority' });
  const error = new Error('test offline');
  const failed = batch(slots, { twitch: { async live() { throw error; } } });
  await assert.rejects(select(slot, failed), error);
  assert.equal(slot.status.target, 'beta');
  assert.equal((await select(slot, mockApi(['alpha']))).target, 'alpha');
});

test('Kick rispetta lista, Drop, categoria, poi tutto il sito. Riusa la categoria una volta per ciclo',async()=>{
  const slots=slotsOf({...kick,fallback:'Gioco'});
  const [slot]=slots, calls=[];
  let live=[], local=[], eligible=[], global=['altrove'];
  const client={
    live:async()=>live,
    categories:async category=>{calls.push(category);return category?local:global;},
    verify:async()=>eligible
  };
  const check=async (occupied=[])=>{
    const result=await selectForSlot(slot,slots,batch(slots,{kick:client}),null,new Set(occupied),100,()=>0);
    Object.assign(slot.status,result);
    return [result.target,result.source];
  };
  assert.deepEqual(await check(),['altrove','open']);
  assert.deepEqual(calls.splice(0),['Gioco','']);
  local=['locale','premio'];
  assert.deepEqual(await check(),['locale','category']);
  assert.deepEqual(calls.splice(0),['Gioco']);
  live=['locale'];
  local.reverse();
  assert.deepEqual(await check(),['locale','category']);
  eligible=['premio','estraneo'];
  assert.deepEqual(await check(),['premio','fallback']);
  live=['premio'];
  eligible=[];
  assert.deepEqual(await check(),['premio','category']);
  live=['demo-tv'];
  calls.length=0;
  assert.deepEqual(await check(),['demo-tv','priority']);
  assert.deepEqual(calls,[]);
  live=[];
  slot.cooldown.set('premio',101);
  local.push('login','demo-tv','../no');
  assert.deepEqual(await check(['locale']),['altrove','open']);
  global=[];
  const empty=await selectForSlot(slot,slots,batch(slots,{kick:client}),null,new Set(['locale']),100);
  assert.equal(empty.target,null);
  assert.match(empty.error,/Kick/);
  slot.spec.fallback=null;
  calls.length=0;
  const off=await selectForSlot(slot,slots,batch(slots,{kick:client}),null,new Set(),100);
  assert.deepEqual(off,{target:null,source:null,live:[]});
  assert.deepEqual(calls,[]);
});

test('Kick scarta il canale corrente offline dai Drop, dalla categoria e dalla ricerca globale',async()=>{
  for(const [eligible,local,global,target,source] of [
    [['fermo','altro'],['fermo','altro'],[],'altro','fallback'],
    [['fermo'],['fermo','altro'],[],'altro','category'],
    [[],['fermo','altro'],[],'altro','category'],
    [[],['fermo'],['fermo','altro'],'altro','open'],
    [['fermo'],['fermo'],['fermo'],null,null],
  ]) {
    const slots=slotsOf({...kick,channels:[],fallback:'Gioco'}), [slot]=slots;
    Object.assign(slot.status,{target:'fermo',source:'category'});
    const calls=[];
    const api=batch(slots,{kick:{
      live:async names=>{calls.push(names);return [];},
      categories:async category=>category?local:global,
      verify:async()=>eligible,
    }});
    const result=await selectForSlot(slot,slots,api,null,new Set(),100,()=>0);
    assert.deepEqual([result.target,result.source],[target,source]);
    assert.deepEqual(calls,[['fermo']]);
    if(!target) assert.match(result.error,/Kick/);
  }
});

test('Kick non riseleziona una voce obsoleta al ciclo successivo e la riammette al ritorno in diretta',async()=>{
  const slots=slotsOf({...kick,channels:[],fallback:'Gioco'}), [slot]=slots;
  Object.assign(slot.status,{target:'fermo',source:'fallback'});
  const check=async online=>{
    const api=batch(slots,{kick:{
      live:async names=>names.filter(name=>online.includes(name)),
      categories:async()=>['fermo','altro'],
      verify:async()=>['fermo'],
    }});
    const result=await selectForSlot(slot,slots,api,null,new Set(),100,()=>0);
    Object.assign(slot.status,result);
    return [result.target,result.source];
  };
  assert.deepEqual(await check([]),['altro','category']);
  assert.deepEqual(await check(['altro']),['altro','category']);
  assert.deepEqual(await check(['altro','fermo']),['fermo','fallback']);
});

test('Kick non copre gli errori API con una ricerca globale',async()=>{
  const slots=slotsOf({...kick,fallback:'Gioco'});
  const api=batch(slots,{kick:{live:async()=>[],verify:async()=>[],
    categories:async category=>{if(category) throw Error('Errore di rete');return ['altrove'];}}});
  await assert.rejects(selectForSlot(slots[0],slots,api,null,new Set()),/Errore di rete/);
});
