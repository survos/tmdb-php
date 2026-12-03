// Generate the immutable snapshot profile using the exact reference implementation.
import { resolve, join, basename } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const root = process.env.TMDB_NODE;
const path = process.env.DB_PATH;
if (!root || !path) throw Error('Set TMDB_NODE to the reference checkout and DB_PATH to the v2 snapshot');
const lib = file => import(pathToFileURL(join(resolve(root), 'lib', file)));
const { openDatabase } = await lib('duckdb.js');
const { introspect } = await lib('schema.js');
const db = await openDatabase({path, threads: 4, memoryLimit: '1GB', maxConcurrent: 1});
try {
  const config = JSON.parse(await readFile(new URL('../dataset.json', import.meta.url)));
  const {table, ...schema} = await introspect(db, config);
  schema.database = basename(path);
  await writeFile(new URL('../config/snapshot.json', import.meta.url), JSON.stringify(schema, null, 2) + '\n');
} finally {
  db.close();
}
