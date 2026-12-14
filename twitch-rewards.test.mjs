import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {twitchRewards} from './twitch-rewards.mjs';

const origin = 'https://www.twitch.tv';
const pathname = '/directory/category/escape-from-tarkov';
const game = 'Escape from Tarkov';
const visible = {closest:()=>null,getClientRects:()=>[{}],checkVisibility:()=>true};
function article(name, textContent, options={}) {
  const link={...visible,origin,pathname:'/'+name,...options.link};
  const card={...visible,querySelectorAll(selector){
    if(selector.includes('preview-card-channel-link')) return options.links || [link];
    if(selector.includes('button.tw-tag')) return options.noTag ? [] :
      [{...visible,textContent,closest:s=>s==='article'?card:null,...options.tag}];
    return [];
  }};
  return card;
}
function fixture(articles, location={origin,pathname}) {
  const destinations=[];
  return {
    destinations,
    async goto(url){destinations.push(url);return {ok:()=>true}},
    async waitForSelector(){},
    async evaluate(fn,params){
      const document={querySelectorAll:selector=>selector.includes('article')?articles:[]};
      return runInNewContext('('+fn.toString()+')(params)',{document,location,params},{timeout:1000});
    }
  };
}
test('Twitch · directory ufficiale, chip esatti, ordine Helix, nessun accesso ai canali',async()=>{
  const page=fixture([article('other','DropsEnabled'),article('TWO','Drop abilitati'),
    article('one','DropsEnabled'),article('three','Drops Enabled')]);
  assert.deepEqual(await twitchRewards(page,game,['ONE','two','one','three']),['one','two','three']);
  assert.deepEqual(page.destinations,[origin+pathname+'?tl=DropsEnabled']);
});
test('Twitch · ignora titoli, tag simili, chip nascosti, ambigui o estranei',async()=>{
  const page=fixture([article('one','DropsEnabled',{noTag:true}),article('two','Drops'),
    article('three','DropsEnabledNow'),article('four','DropsEnabled',{tag:{checkVisibility:()=>false}}),
    article('five','DropsEnabled',{tag:{closest:()=>null}}),
    article('six','DropsEnabled',{links:[]}),article('seven','DropsEnabled',{link:{origin:'https://example.org'}}),
    article('eight/videos','DropsEnabled')]);
  assert.deepEqual(await twitchRewards(page,game,['one','two','three','four','five','six','seven','eight']),[]);
});
test('Twitch · nessun candidato senza schede verificate, anche dopo reindirizzamento o errore',async()=>{
  for(const page of [fixture([]),fixture([article('one','DropsEnabled')],{origin,pathname:'/directory/all'}),
    fixture([article('one','DropsEnabled')],{origin:'https://example.org',pathname}),
    {goto:async()=>{throw Error('offline')}},
    {...fixture([article('one','DropsEnabled')]),goto:async()=>({ok:()=>false})},
    {...fixture([article('one','DropsEnabled')]),waitForSelector:async()=>{throw Error('timeout')}}]){
    assert.deepEqual(await twitchRewards(page,game,['one']),[]);
  }
});
test('Twitch · nessuna navigazione con input non valido o elenco vuoto',async()=>{
  const page=fixture([]);
  for(const category of ['',null,'../one','https://example.org','one?tl=two']){
    assert.deepEqual(await twitchRewards(page,category,['one']),[]);
  }
  assert.deepEqual(await twitchRewards(page,game,[]),[]);
  assert.deepEqual(page.destinations,[]);
});
test('Twitch Gaming · link partecipanti limitato alla directory Twitch',async()=>{
  const page=fixture([article('one','DropsEnabled')]);
  for(const url of ['https://example.net'+pathname,'https://www.twitch.tv/settings','/directory/category/example?token=x']){
    assert.deepEqual(await twitchRewards(page,game,['one'],url),[]);
  }
  assert.equal(page.destinations.length,0);
  assert.deepEqual(await twitchRewards(page,game,['one'],pathname+'?tl=DropsEnabled'),['one']);
});
