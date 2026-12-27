// Times the same searches on every search method that is running, for the cards on the home page.
// TARGETS is "name=url,…"; the url may carry a query string. Results go to config/methods-speed.json.
import { readFile, writeFile } from 'node:fs/promises';
import { cpus } from 'node:os';

const out = new URL('../config/methods-speed.json', import.meta.url);
const WORDS = ['volcano', 'detective', 'submarine', 'orchestra', 'desert', 'vampire', 'lighthouse', 'chess', 'pirate', 'glacier', 'boxer', 'circus'];
// The time of day keeps the descriptions new, so no run is answered from an earlier one's cache.
const stamp = new Date().toTimeString().slice(0, 8);
const PHRASES = ['a baker wins the lottery', 'sailors lost in the fog', 'a dog finds its way home', 'a spy retires to a farm', 'a town without electricity', 'twins swap lives', 'a pianist loses her hearing'].map((text) => `${text} at ${stamp}`);
const facets = ['genres', 'original_language', 'certification_us', 'production_countries', 'status', 'year', 'vote_average', 'vote_count', 'popularity', 'runtime'];
const median = (list) => Math.round(list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)]);

async function ask(url, params, indexName = 'movies') {
  const started = performance.now();
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requests: [{ indexName, params: { hitsPerPage: 24, maxValuesPerFacet: 60, facets, ...params } }] }) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status} ${text.slice(0, 200)}`);
  return { ms: performance.now() - started, result: JSON.parse(text).results[0] };
}
async function times(url, list, index) {
  const all = [];
  for (const params of list) all.push((await ask(url, params, index)).ms);
  return median(all);
}

const speeds = await readFile(out, 'utf8').then(JSON.parse, () => ({ methods: {} }));
speeds.machine = cpus()[0].model;
speeds.date = new Date().toISOString().slice(0, 10);
for (const target of process.env.TARGETS.split(',')) {
  const [, name, url] = /^([\w-]+)=(.+)$/.exec(target);
  const meaning = name === 'meaning';
  for (const query of ['warm', 'up']) await ask(url, { query }, meaning ? 'movies_semantic' : 'movies');
  if (meaning) {
    const sample = (await ask(url, { query: 'a thief enters other people’s dreams' }, 'movies_semantic')).result;
    speeds.methods[name] = { search: await times(url, PHRASES.map((query) => ({ query })), 'movies_semantic'), matches: sample.nbHits, first: `${sample.hits[0].title} (${sample.hits[0].year})` };
  } else {
    const sample = (await ask(url, { query: 'matrix' })).result;
    speeds.methods[name] = {
      search: await times(url, WORDS.map((query) => ({ query }))),
      filtered: await times(url, WORDS.map((query) => ({ query, facetFilters: [['genres:Drama', 'genres:Comedy']], numericFilters: ['year>=1980'] }))),
      browse: await times(url, Array(8).fill({})),
      matches: sample.nbHits, first: `${sample.hits[0].title} (${sample.hits[0].year})`,
    };
  }
  console.log(name, JSON.stringify(speeds.methods[name]));
}
await writeFile(out, JSON.stringify(speeds, null, 2) + '\n');
