import { test } from 'node:test';
import assert from 'node:assert/strict';

const reference = process.env.NODE_URL;
const target = process.env.BASE_URL ?? 'http://127.0.0.1:13913';
const skip = reference ? false : 'set NODE_URL for direct API parity';
const fetchJson = async (base, path, options) => {
  const res = await fetch(base + path, options);
  assert.equal(res.status, 200, base + path);
  return res.json();
};
const post = (base, requests) => fetchJson(base, '/api/search', {
  method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({requests}),
});
function equivalent(actual, expected, path = '') {
  if (typeof expected === 'number') {
    assert.ok(typeof actual === 'number' && Math.abs(actual - expected) <= 1e-10 * Math.max(1, Math.abs(expected)), path + ': ' + actual + ' vs ' + expected);
  } else if (expected !== null && typeof expected === 'object') {
    assert.equal(Array.isArray(actual), Array.isArray(expected), path);
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), path);
    for (const k of Object.keys(expected)) equivalent(actual[k], expected[k], path + '.' + k);
  } else {
    assert.equal(actual, expected, path);
  }
}
test('the mounted snapshot has the same public schema as Node', {skip}, async () => {
  const [a,b] = await Promise.all([target,reference].map(base => fetchJson(base,'/api/schema')));
  delete a.introspectionMs;
  delete b.introspectionMs;
  equivalent(a,b);
});
const cases = {
  'multi-token relevance and marks': [{params:{query:'Space station',facets:['genres','year']}}],
  'encoded params and snippets': [{params:'query=war&hitsPerPage=3&highlightPreTag=__ais-highlight__&highlightPostTag=__%2Fais-highlight__'}],
  'negation and cross-field OR': [{params:{facetFilters:[['genres:Drama','original_language:fr'],'-genres:Comedy'],facets:['original_language','genres']}}],
  'exclusive bounds, not equal, range and numeric OR': [{params:{numericFilters:[['year:1990 TO 1993','year>2020'],'vote_average!=7','vote_count<200'], facets:['vote_average','year']}}],
  'all facets and empty page': [{params:{facets:['*'],page:40,hitsPerPage:5}},{params:{query:'no-such-movie-o0jz7',facets:['*']}}],
  'zero hits per page and only object IDs': [{params:{hitsPerPage:0,facets:['year']}},{params:{attributesToRetrieve:[]}}],
  'every lexical sort': ['movies','movies_year_asc','movies_year_desc','movies_votes_desc','movies_rating_desc','movies_popularity_desc','movies_title_asc']
    .map(indexName => ({indexName,params:{query:'star',hitsPerPage:3,page:2}})),
  
};
for (const [name,requests] of Object.entries(cases)) test(name, {skip}, async () => {
  const normalize = ({results}) => results.map(({processingTimingsMS,processingTimeMS,...result}) => result);
  const actual = normalize(await post(target,requests));
  const expected = normalize(await post(reference,requests));
  equivalent(actual,expected);
});

// Node's packed-bit shortlist has no ID tie-breaker. Facet counts at the
// distance boundary vary between connections, even on the same runtime.
test('semantic candidates, top match and score on the pinned model', {skip}, async () => {
  const batch = [{indexName:'movies_semantic',params:{query:'human isolation in space',hitsPerPage:1,facets:['genres']}}];
  const [a,b] = await Promise.all([target, reference].map(base => post(base,batch).then(r=>r.results[0])));
  assert.equal(a.nbHits,b.nbHits);
  assert.equal(a.nbHits,2000);
  assert.equal(a.hits[0].id,b.hits[0].id);
  equivalent(a.hits[0]._score,b.hits[0]._score);
  assert.ok(a.facets.genres.Drama > 0);
});
