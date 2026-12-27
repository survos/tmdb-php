// node bin/build-browser-index.js MOVIES.duckdb [index folder]    Builds the files the /browser page searches.
import { mkdir, rm } from 'node:fs/promises';
import { DuckDBInstance } from '@duckdb/node-api';
import { buildSegmentsV2, fsStoreV2 } from '@edge-search/segments/node';
import { NAME, schema } from '../assets/browser-schema.js';

const [database, out = 'var/browser-index'] = process.argv.slice(2);
if (!database) throw new Error('usage: node bin/build-browser-index.js MOVIES.duckdb [index folder]');
const db = await DuckDBInstance.create(database, { access_mode: 'READ_ONLY' });
const connection = await db.connect();
const result = await connection.stream(`
  SELECT CAST(id AS INTEGER) AS id, title, nullif(original_title, title) AS original_title, tagline, overview,
    list_filter(string_split(genres, ', '), lambda x: x <> '') AS genres, original_language AS language,
    CAST(year // 10 * 10 AS INTEGER) AS decade, CAST(year AS INTEGER) AS year, CAST(runtime AS INTEGER) AS runtime,
    round(vote_average, 1) AS rating, CAST(vote_count AS INTEGER) AS votes, poster_path AS poster,
    CAST(round(20 * ln(1 + greatest(coalesce(popularity, 0), 0))) AS INTEGER) AS pop
  FROM movies ORDER BY popularity DESC NULLS LAST, id`);
async function* rows() {
  for await (const batch of result.yieldRowObjectJson()) yield* batch;
}
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const started = performance.now();
const { docs } = await buildSegmentsV2(rows(), {
  schema, store: fsStoreV2(out), name: NAME,
  segmentDocs: 2_000_000, // one segment: every search has a fixed cost per segment
  primarySort: [{ field: 'pop', dir: 'desc' }], // likely results sit together, so they take fewer requests
});
console.log(`${docs} movies in ${Math.round((performance.now() - started) / 1000)} s`);
connection.closeSync();
db.closeSync();
