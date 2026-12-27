// The two keyword engines, asked through the PHP app. Needs edge-search-server and EDGE_SEARCH_DSN; see README.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import algoliasearchHelper from 'algoliasearch-helper';
import { createDuckDBSearchClient } from '../assets/search-client.js';

const base = process.env.BASE_URL ?? 'http://127.0.0.1:13913';
const page = await fetch(base + '/search').then((r) => r.text()).catch(() => '');
const skip = page.includes('data-engines="duckdb,edge,standalone"') ? false : 'set BASE_URL to an app with EDGE_SEARCH_DSN';
const search = async (engine, params, indexName = 'movies') => {
  const res = await fetch(`${base}/api/search?engine=${engine}`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requests: [{ indexName, params }] }) });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  return body.results[0];
};
const both = (...args) => Promise.all(['edge', 'duckdb'].map((engine) => search(engine, ...args)));
const ids = (r) => r.hits.map((h) => h.id);

test('without words, both engines agree on everything', { skip }, async () => {
  for (const [params, index] of [
    [{}], [{ facetFilters: [['original_language:fr']] }], [{ numericFilters: ['year>=1990', 'year<=1999'] }],
    [{}, 'movies_rating_desc'], [{}, 'movies_votes_desc'], [{ page: 3 }, 'movies_popularity_desc'],
  ]) {
    const [edge, duck] = await both({ hitsPerPage: 5, facets: ['genres', 'status', 'runtime'], maxValuesPerFacet: 60, ...params }, index);
    const label = JSON.stringify([params, index]);
    assert.equal(edge.engine, 'edge', label);
    assert.equal(edge.nbHits, duck.nbHits, label);
    assert.deepEqual(edge.facets, duck.facets, label);
    for (const end of ['min', 'max']) assert.equal(edge.facets_stats.runtime[end], duck.facets_stats.runtime[end], label);
    // Movies with the same rating and votes may come in either order.
    const shown = (r) => (index === 'movies_rating_desc' ? r.hits.map((h) => [h.vote_average, h.vote_count]) : r.hits);
    assert.deepEqual(shown(edge), shown(duck), label);
  }
});

test('every keyword sort finds the same movies', { skip }, async () => {
  const totals = [];
  for (const sort of ['', '_popularity_desc', '_rating_desc', '_votes_desc', '_year_desc', '_year_asc', '_title_asc']) {
    const r = await search('edge', { query: 'samurai', hitsPerPage: 5 }, 'movies' + sort);
    assert.equal(r.engine, 'edge', sort);
    totals.push(r.nbHits);
  }
  assert.deepEqual([...new Set(totals)], [1068]);
});

test('words match whole words, in any script', { skip }, async () => {
  const [edge, duck] = await both({ query: 'matrix', hitsPerPage: 3 });
  assert.equal(edge.hits[0].title, 'The Matrix');
  assert.match(edge.hits[0]._highlightResult.title.value, /<mark>Matrix<\/mark>/);
  assert.ok(edge.nbHits < duck.nbHits); // DuckDB also finds the letters inside longer words
  const seven = await search('edge', { query: '七人の侍', facets: ['genres', 'year'] });
  assert.ok(ids(seven).length && Object.keys(seven.facets.genres).length && seven.facets_stats.year.min);
  assert.equal((await search('edge', { query: 'zzqxv' })).nbHits, 0);
});

test('requests edge-search cannot express go to DuckDB', { skip }, async () => {
  for (const params of [{ facetFilters: ['-genres:Drama'] }, { facetFilters: ['genres:Drama', 'genres:Comedy'] },
    { facetFilters: [['genres:Drama', 'original_language:fr']] }, { numericFilters: ['vote_count<200'] }, { query: '!!!' }]) {
    const [edge, duck] = await both({ hitsPerPage: 5, ...params });
    assert.equal(edge.engine, 'duckdb', JSON.stringify(params));
    assert.deepEqual([edge.nbHits, edge.hits], [duck.nbHits, duck.hits], JSON.stringify(params));
  }
});

test('InstantSearch disjunctive facets agree', { skip }, async () => {
  const run = (engine) => new Promise((resolve, reject) => {
    const client = createDuckDBSearchClient({ endpoint: `${base}/api/search`, engine: () => engine });
    const helper = algoliasearchHelper(client, 'movies', { disjunctiveFacets: ['genres', 'original_language', 'year'], hitsPerPage: 5 });
    helper.addDisjunctiveFacetRefinement('genres', 'Western').addDisjunctiveFacetRefinement('genres', 'War')
      .addDisjunctiveFacetRefinement('original_language', 'en').addNumericRefinement('year', '>=', 1977);
    helper.once('result', ({ results }) => resolve(results));
    helper.once('error', ({ error }) => reject(error));
    helper.search();
  });
  const [edge, duck] = await Promise.all([run('edge'), run('duckdb')]);
  assert.equal(edge.nbHits, duck.nbHits);
  // Values with equal counts may be cut off differently at the end of the list.
  const top = (r, facet) => Object.fromEntries(r.getFacetValues(facet).slice(0, 5).map((v) => [v.name, v.count]));
  for (const facet of ['genres', 'original_language']) assert.deepEqual(top(edge, facet), top(duck, facet), facet);
  assert.equal(edge.getFacetStats('year').min, duck.getFacetStats('year').min);
});

test('rejects bad requests and unknown engines', { skip }, async () => {
  const post = (engine, params) => fetch(`${base}/api/search?engine=${engine}`, { method: 'POST',
    body: JSON.stringify({ requests: [{ indexName: 'movies', params }] }) });
  assert.equal((await post('nope', {})).status, 400);
  assert.equal((await post('edge', { facetFilters: ['title:Alien'] })).status, 400);
  assert.equal((await post('edge', { numericFilters: ['year>=1990 OR 1=1'] })).status, 400);
});

test('EdgeSearch alone returns what EdgeSearch with DuckDB does', { skip }, async () => {
  for (const [params, index] of [
    [{}], [{ query: 'matrix' }], [{ query: 'love', page: 7 }], [{ query: '七人の侍' }], [{ query: 'samurai' }, 'movies_year_asc'], [{}, 'movies_title_asc'],
    [{ query: 'war', facetFilters: [['genres:Drama', 'genres:History'], ['original_language:fr']], numericFilters: ['year>=1960'] }],
    [{}, 'movies_rating_desc'], [{ query: 'zzqxv' }], [{ hitsPerPage: 0 }],
  ]) {
    const [alone, edge] = await Promise.all(['standalone', 'edge'].map((engine) => search(engine, { hitsPerPage: 24, facets: ['genres', 'status', 'year'], ...params }, index)));
    const label = JSON.stringify([params, index]);
    assert.equal(alone.engine, 'standalone', label);
    for (const key of ['nbHits', 'facets', 'facets_stats', 'hits']) assert.deepEqual(alone[key], edge[key], `${label} ${key}`);
  }
  assert.equal((await search('standalone', { query: 'a lonely robot', hitsPerPage: 1 }, 'movies_semantic')).engine, 'duckdb');
});
