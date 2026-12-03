// Integration tests against the real snapshot. Facet counts are checked against
// hand-written SQL that uses a different formulation from lib/search.js
// (LIKE on a delimiter-padded string instead of list_contains/unnest).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import algoliasearchHelper from 'algoliasearch-helper';
import { DuckDBInstance } from '@duckdb/node-api';
import { createDuckDBSearchClient } from '../public/search-client.js';

const DB_PATH = process.env.DB_PATH;
const skip = !DB_PATH || (!/^s3:\/\//i.test(DB_PATH) && !existsSync(DB_PATH)) ? 'set DB_PATH to the movies-2026.duckdb snapshot' : false;

const base = process.env.BASE_URL ?? 'http://127.0.0.1:13913';
let instance, conn;
before(async () => {
  if (skip) return;
  instance = await DuckDBInstance.create(DB_PATH, { access_mode: 'READ_ONLY', threads: '4' });
  conn = await instance.connect();
});
after(() => { conn?.closeSync(); instance?.closeSync(); });
const sql = async (text, params = []) => (await conn.runAndReadAll(text, params)).getRowObjectsJS()
  .map(row => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === 'bigint' ? Number(v) : v])));
const app = { async inject(input) {
  const {url, method, payload} = typeof input === 'string' ? {url: input} : input;
  const response = await fetch(base + url, {method, headers: {'Content-Type': 'application/json'},
    body: typeof payload === 'string' ? payload : JSON.stringify(payload)});
  const body = await response.text();
  return {body, headers: response.headers, statusCode: response.status, json: () => JSON.parse(body)};
}};
async function searchApi(requests) {
  const res = await app.inject({ method: 'POST', url: '/api/search', payload: { requests } });
  return { status: res.statusCode, body: res.json() };
}
// Independent membership test for ", "-delimited strings.
const hasGenre = (value) => `(', ' || genres || ', ') LIKE '%, ' || ${value} || ', %'`;
const TEXT = `(title ILIKE $1 OR original_title ILIKE $1 OR tagline ILIKE $1 OR overview ILIKE $1)`;

test('health and schema expose no embeddings', { skip }, async () => {
  const health = await app.inject('/health');
  assert.equal(health.json().status, 'ok');
  assert.equal(health.json().records, 1279518);
  const s = (await app.inject('/api/schema')).json();
  assert.equal(s.totalRecords, 1279518);
  const embedding = s.columns.find((c) => c.name === 'embedding');
  assert.equal(embedding.exposed, false);
  assert.ok(!s.displayAttributes.includes('embedding'));
  assert.ok(!s.facets.some((f) => f.attribute === 'embedding'));
  const genres = s.facets.find((f) => f.attribute === 'genres');
  assert.equal(genres.multiValued, true);
  assert.equal(genres.separator, ', ');
  assert.equal(s.facets.find((f) => f.attribute === 'year').type, 'range');
  assert.ok(s.provenance.validation.every((r) => r.actual === r.expected));
});

test('empty query browses everything with exact facet counts', { skip }, async () => {
  const { body } = await searchApi([{ indexName: 'movies', params: { hitsPerPage: 5, facets: ['genres', 'status'], maxValuesPerFacet: 30 } }]);
  const r = body.results[0];
  assert.equal(r.nbHits, 1279518);
  assert.equal(r.hits.length, 5);
  for (const [genre, count] of Object.entries(r.facets.genres)) {
    const [{ c }] = await sql(`SELECT count(*) AS c FROM movies WHERE ${hasGenre('$1')}`, [genre]);
    assert.equal(count, c, `genre ${genre}`);
  }
  const statuses = await sql(`SELECT status, count(*) AS c FROM movies WHERE status IS NOT NULL GROUP BY status`);
  for (const { status, c } of statuses) assert.equal(r.facets.status[status], c);
});

test('text query with numeric range matches direct SQL', { skip }, async () => {
  const { body } = await searchApi([{
    indexName: 'movies',
    params: { query: 'love', hitsPerPage: 10, facets: ['genres', 'original_language', 'vote_average'], numericFilters: ['year>=1990', 'year<=2010'] },
  }]);
  const r = body.results[0];
  const [{ c, lo, hi }] = await sql(
    `SELECT count(*) AS c, min(vote_average) AS lo, max(vote_average) AS hi FROM movies WHERE ${TEXT} AND year >= 1990 AND year <= 2010`, ['%love%']);
  assert.equal(r.nbHits, c);
  assert.equal(r.facets_stats.vote_average.min, lo);
  assert.equal(r.facets_stats.vote_average.max, hi);
  for (const [genre, count] of Object.entries(r.facets.genres)) {
    const [{ n }] = await sql(`SELECT count(*) AS n FROM movies WHERE ${TEXT} AND year BETWEEN 1990 AND 2010 AND ${hasGenre('$2')}`, ['%love%', genre]);
    assert.equal(count, n, `genre ${genre}`);
  }
  for (const hit of r.hits) {
    assert.ok(hit.year >= 1990 && hit.year <= 2010);
    assert.equal(hit.embedding, undefined);
    assert.equal(typeof hit.id, 'number');
  }
});

test('InstantSearch helper: disjunctive facets with multiple refinements', { skip }, async () => {
  const client = createDuckDBSearchClient({
    fetch: async (url, init) => {
      const res = await app.inject({ method: 'POST', url, payload: init.body, headers: init.headers });
      return new Response(res.body, { status: res.statusCode, headers: res.headers });
    },
  });
  const helper = algoliasearchHelper(client, 'movies', {
    disjunctiveFacets: ['genres', 'original_language', 'year'],
    hitsPerPage: 5,
  });
  helper.setQuery('star')
    .addDisjunctiveFacetRefinement('genres', 'Science Fiction')
    .addDisjunctiveFacetRefinement('genres', 'Adventure')
    .addDisjunctiveFacetRefinement('original_language', 'en')
    .addNumericRefinement('year', '>=', 1977);
  const results = await new Promise((resolve, reject) => {
    helper.once('result', ({ results }) => resolve(results));
    helper.once('error', ({ error }) => reject(error));
    helper.search();
  });

  const genreOr = `(${hasGenre("'Science Fiction'")} OR ${hasGenre("'Adventure'")})`;
  const [{ c }] = await sql(`SELECT count(*) AS c FROM movies WHERE ${TEXT} AND ${genreOr} AND original_language = 'en' AND year >= 1977`, ['%star%']);
  assert.equal(results.nbHits, c);

  // Genre counts ignore the genre refinement but keep every other one.
  for (const fv of results.getFacetValues('genres').slice(0, 8)) {
    const [{ n }] = await sql(`SELECT count(*) AS n FROM movies WHERE ${TEXT} AND original_language = 'en' AND year >= 1977 AND ${hasGenre('$2')}`, ['%star%', fv.name]);
    assert.equal(fv.count, n, `genre ${fv.name}`);
  }
  // Language counts ignore the language refinement but keep the genre OR.
  for (const fv of results.getFacetValues('original_language').slice(0, 8)) {
    const [{ n }] = await sql(`SELECT count(*) AS n FROM movies WHERE ${TEXT} AND ${genreOr} AND year >= 1977 AND original_language = $2`, ['%star%', fv.name]);
    assert.equal(fv.count, n, `language ${fv.name}`);
  }
  // Year stats ignore the year refinement.
  const [{ lo }] = await sql(`SELECT min(year) AS lo FROM movies WHERE ${TEXT} AND ${genreOr} AND original_language = 'en'`, ['%star%']);
  assert.equal(results.getFacetStats('year').min, lo);
});

test('negated facet filters', { skip }, async () => {
  const { body } = await searchApi([{ indexName: 'movies', params: { hitsPerPage: 0, facetFilters: ['-genres:Drama', 'original_language:fr'] } }]);
  const [{ c }] = await sql(`SELECT count(*) AS c FROM movies WHERE NOT coalesce(${hasGenre("'Drama'")}, false) AND original_language = 'fr'`);
  assert.equal(body.results[0].nbHits, c);
});

test('pagination is contiguous and sorting is applied', { skip }, async () => {
  const params = { query: 'war', hitsPerPage: 20, numericFilters: ['vote_count>=100'] };
  const { body } = await searchApi([
    { indexName: 'movies_rating_desc', params: { ...params, page: 0 } },
    { indexName: 'movies_rating_desc', params: { ...params, page: 1 } },
  ]);
  const [p0, p1] = body.results;
  assert.equal(p0.nbPages, Math.ceil(p0.nbHits / 20));
  const ids = [...p0.hits, ...p1.hits].map((h) => h.id);
  assert.equal(new Set(ids).size, 40);
  const expected = await sql(
    `SELECT id FROM movies WHERE ${TEXT} AND vote_count >= 100 ORDER BY vote_average DESC NULLS LAST, vote_count DESC NULLS LAST, id LIMIT 40`, ['%war%']);
  assert.deepEqual(ids, expected.map((r) => r.id));
});

test('a batch reuses a text match and returns the same rows', {skip}, async () => {
  const req = {indexName:'movies',params:{query:'space station',hitsPerPage:10,facets:['genres','year']}};
  const {body} = await searchApi([req,req]);
  const [a,b] = body.results;
  assert.deepEqual(b.hits, a.hits);
  assert.deepEqual(b.facets, a.facets);
  assert.ok('textMatchCached' in b.processingTimingsMS);
});

test('rejects unknown identifiers and malformed filters', { skip }, async () => {
  const bad = [
    { indexName: 'movies; DROP TABLE movies', params: {} },
    { indexName: 'movies', params: { facetFilters: ['embedding:1'] } },
    { indexName: 'movies', params: { facetFilters: ['title:Alien'] } },
    { indexName: 'movies', params: { numericFilters: ['year>=1990 OR 1=1'] } },
    { indexName: 'movies', params: { numericFilters: ['budget>0'] } },
    { indexName: 'movies', params: { filters: 'year > 2000' } },
    { indexName: 'movies', params: { page: 1000, hitsPerPage: 100 } },
  ];
  for (const request of bad) {
    const { status, body } = await searchApi([request]);
    assert.equal(status, 400, JSON.stringify(request));
    assert.ok(body.error);
  }
  const { status: s2 } = await searchApi('nope');
  assert.equal(s2, 400);
});

test('hostile query text is just data', { skip }, async () => {
  const { status, body } = await searchApi([{ indexName: 'movies', params: { query: "'; DROP TABLE movies; -- %_\\", hitsPerPage: 3 } }]);
  assert.equal(status, 200);
  assert.equal(body.results[0].nbHits, 0);
  const [{ c }] = await sql('SELECT count(*) AS c FROM movies');
  assert.equal(c, 1279518);
  // LIKE wildcards in user input are escaped: "100%" must not match "100 anything".
  const { body: pct } = await searchApi([{ indexName: 'movies', params: { query: '100%', hitsPerPage: 0 } }]);
  const [{ n }] = await sql(`SELECT count(*) AS n FROM movies WHERE (title ILIKE $1 ESCAPE '\\' OR original_title ILIKE $1 ESCAPE '\\' OR tagline ILIKE $1 ESCAPE '\\' OR overview ILIKE $1 ESCAPE '\\')`, ['%100\\%%']);
  assert.equal(pct.results[0].nbHits, n);
});

test('highlighting escapes HTML when emitting <mark>', { skip }, async () => {
  const { body } = await searchApi([{ indexName: 'movies', params: { query: 'love', hitsPerPage: 30 } }]);
  for (const hit of body.results[0].hits) {
    const v = hit._highlightResult.title.value;
    assert.ok(!/<(?!\/?mark>)/.test(v), v);
  }
});

