// The browser search, run in Node over HTTP. Set BROWSER_INDEX_URL to the folder that holds movies/CURRENT.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openMovies } from '../assets/browser-index.js';

const url = process.env.BROWSER_INDEX_URL;
const skip = url ? false : 'set BROWSER_INDEX_URL';

test('finds, filters, sorts and pages movies', { skip }, async () => {
  const movies = openMovies(url);
  const matrix = await movies.search({ q: 'the matrix' });
  assert.equal(matrix.hits[0].doc.title, 'The Matrix');
  assert.match(matrix.hits[0].highlights.title, /<mark>Matrix<\/mark>/);
  const all = await movies.search({});
  assert.equal(all.total, 1279518);
  const first = await movies.search({ q: 'war', genre: 'Drama', decade: '1990', language: 'fr', sort: 'year' });
  assert.ok(first.total > 24);
  for (const { doc } of first.hits) assert.ok(doc.genres.includes('Drama') && doc.decade === 1990 && doc.language === 'fr', doc.title);
  const years = first.hits.map((h) => h.doc.year);
  assert.deepEqual(years, years.toSorted((a, b) => b - a));
  const second = await movies.search({ q: 'war', genre: 'Drama', decade: '1990', language: 'fr', sort: 'year', page: 2 });
  assert.equal(new Set([...first.hits, ...second.hits].map((h) => h.id)).size, first.hits.length + second.hits.length);
});

test('looks for misspellings only when nothing matches', { skip }, async () => {
  const movies = openMovies(url);
  const typo = await movies.search({ q: 'godfahter' });
  assert.equal(typo.corrected, true);
  assert.match(typo.hits[0].doc.title, /Godfather/i);
  assert.equal((await movies.search({ q: 'godfather' })).corrected, false);
});

test('a search stays a small download', { skip }, async () => {
  const movies = openMovies(url);
  await movies.search({ q: 'matrix' });
  assert.ok(movies.used.bytes < 7e6, `first search: ${movies.used.bytes} bytes`);
  const before = movies.used.bytes;
  await movies.search({ q: 'volcano' });
  assert.ok(movies.used.bytes - before < 2e6, `next search: ${movies.used.bytes - before} bytes`);
});
