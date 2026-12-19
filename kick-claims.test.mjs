import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {readKickClaims} from './kick-rewards.mjs';

const url='https://kick.com/drops/campaigns';
const sunset={key:'some-id',category:'Grand Theft Auto VI (GTA)',title:'Sunset Drop',
  start:Date.UTC(2026,10,18,2),end:Date.UTC(2026,11,31,15)};
const header='Drop e ricompense\nCampagne\nProssimamente\nRiscattato\nScaduto\nRicompense';
const card=[sunset.category,'1 drop attivo','Watch to redeem',sunset.title,
  '18 nov 2026, 02:00 - 31 dic 2026, 15:00','Partecipa','Ricompense disponibili',
  'Distintivo','SunsetK','Riscattato','Maggiori dettagli'].join('\n');
const italian=header+'\n'+card;
const english=['Drops & Rewards','Campaigns','Upcoming','Claimed','Expired','Rewards',
  sunset.category,'1 active drop','Watch to redeem',sunset.title,
  'Nov 18, 2026, 2:00 AM – Dec 31, 2026, 3:00 PM','Participate','Available Rewards',
  'Badge','SunsetK','Claimed','More details'].join('\n');

// Solo testo visibile. Nessuna richiesta reale, credenziale o azione di riscatto.
function fixture(innerText,{failed=false,redirect,main=true}={}) {
  const visits=[];
  return {
    visits,
    async goto(href) { visits.push(href); return {ok:()=>!failed}; },
    url() { return redirect??visits.at(-1); },
    async waitForTimeout() {},
    async evaluate(fn,arg) {
      const location=new URL(this.url());
      const body={innerText,querySelectorAll:()=>[],closest:()=>null,getClientRects:()=>[{}]};
      const document={location,body,querySelectorAll:()=>[],
        querySelector:s=>main&&s.includes('main')?body:null};
      body.ownerDocument=document;
      return structuredClone(runInNewContext('('+fn.toString()+')(arg)',
        {document,location,arg,URL},{timeout:1000}));
    },
  };
}

test('Kick conferma il riscatto italiano e inglese leggendo solo la pagina campagne',async()=>{
  for(const [text,main] of [[italian,true],[english,false]]) {
    const page=fixture(text,{main});
    assert.deepEqual(await readKickClaims(page,[sunset]),new Set([sunset.key]));
    assert.deepEqual(page.visits,[url]);
  }
});

test('La voce del menu e il pulsante Riscatta non sono conferme',async()=>{
  for(const text of [header+'\n'+card.replace('Riscattato','Riscatta'),
    english.replace('SunsetK\nClaimed','SunsetK\nClaim')]) {
    assert.deepEqual(await readKickClaims(fixture(text),[sunset]),new Set());
  }
});

test('Kick conferma un premio al 100% solo insieme al suo riscatto',async()=>{
  for(const [text,marker,done] of [[italian,'Riscattato','Riscattata'],[english,'Claimed','Redeemed']]) {
    const read=state=>readKickClaims(fixture(text.replace('SunsetK\n'+marker,'SunsetK\n'+state)),[sunset]);
    for(const state of ['100%\n'+marker,done+'\n100 %','100% · '+done,marker+' 100%']) {
      assert.deepEqual(await read(state),new Set([sunset.key]),state);
    }
    for(const state of ['100%','100%\nClaim','100 %\nRiscatta','99%\n'+marker]) {
      assert.deepEqual(await read(state),new Set(),state);
    }
  }
});

test('Kick mantiene la priorità se resta un altro premio da ottenere nella stessa campagna',async()=>{
  const first='100%\nRiscattato';
  const read=(a,b)=>readKickClaims(fixture(header+'\n'+card.replace('Riscattato',
    a+'\nDistintivo\nWinterK\n'+b)),[sunset]);
  for(const pending of ['30%','100%','Riscatta','Guarda 20 minuti']) {
    assert.deepEqual(await read(first,pending),new Set(),pending);
    assert.deepEqual(await read(pending,first),new Set(),pending);
  }
  assert.deepEqual(await read(first,'Riscattato\n100%'),new Set([sunset.key]));
  assert.deepEqual(await read('Riscattato','100%'),new Set());
});

test('Kick non trasferisce il riscatto di una campagna alla scheda vicina',async()=>{
  const other={...sunset,title:'Winter Drop',key:'winter'};
  const page=fixture([header,card.replace('Riscattato','Riscatta'),
    card.replace(sunset.title,other.title).replace('SunsetK','WinterK')].join('\n'));
  assert.deepEqual(await readKickClaims(page,[sunset,other]),new Set([other.key]));
});

test('Il riscatto deve corrispondere a categoria, titolo ed entrambe le date',async()=>{
  for(const patch of [{category:'Special Events'},{title:'Sunset Drop 2'},
    {start:sunset.start-60000},{end:sunset.end+60000}]) {
    const result=await readKickClaims(fixture(italian),[{...sunset,...patch}]);
    assert.ok(result===null || (result instanceof Set && result.size===0));
  }
});

test('Pagina non leggibile, errore HTTP o reindirizzamento non provano lo stato dei riscatti',async()=>{
  for(const page of [fixture('Caricamento…'),fixture(italian,{failed:true}),
    fixture(italian,{redirect:'https://kick.com/login'}),fixture(italian,{redirect:'https://example.org/drops/campaigns'})]) {
    assert.equal(await readKickClaims(page,[sunset]),null);
  }
});
