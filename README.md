# TMDB PHP

Symfony 8.2, PHP 8.5 and native PDO DuckDB serving the same 1,279,518 movies and InstantSearch client as [survos/tmdb-node](https://github.com/survos/tmdb-node/tree/a67a301161c22df963bfa3bfb908f5341ccb5d28). [PHP app](https://tmdb-php.survos.com/) · [Node app](https://tmdb.survos.com/).

## Run locally

Install PHP 8.5 with mbstring and [pdo_duckdb](https://github.com/thomas-0816/pdo-duckdb-php). Point both servers at the existing v2 movie snapshot. On a local development machine:

~~~sh
composer install
~/sites/docker/bin/secrets-pull
export APP_ENV=dev
export DB_PATH=/absolute/path/to/movies-2026.v2.duckdb
symfony server:start
~~~

On Survos machines, `secrets-pull` reads `APP_SECRET` and `MISTRAL_API_KEY` from OpenBao into the ignored `.env.local`. For an independent checkout, set your own persistent `APP_SECRET` there instead. You can also keep `APP_ENV` and `DB_PATH` there. Run `bin/console about` to check the active environment. The web debug toolbar is enabled in dev. Dokku uses a stable `APP_SECRET` and compiles the browser assets with AssetMapper during predeploy.

The search page, schema, and keyword search work entirely from the local file. Movie cards link to the original site's film pages. The Meaning tab uses the matching Nomic v1.5 model at OLLAMA_URL (default http://127.0.0.1:11434). The model digest is checked against the snapshot. The /ask page uses the AI Chat bundle's Twig composer and Stimulus controller, retrieves five records via the same DuckDB search, and answers with catalog sources. Set `CHAT_PROVIDER=mistral` in `.env.local` to use hosted `ministral-8b-latest` for answers. The default provider is `ollama` with `gpt-oss:20b`. Override either provider’s model with `CHAT_MODEL`. Both providers use the same local Nomic embeddings. If the configured chat model is missing, the composer labels the catalog matches and still links their sources. Its bounded history lives in the browser's server-side session.

## EdgeSearch

Keyword search can run on [edge-search](https://github.com/renruyi/edge-search) instead of DuckDB. `~/sites/edge-search-server` finds, counts and ranks movies in a small file index, SearchBundle's `edge-search://` adapter calls it, and DuckDB supplies the rows shown.

~~~sh
ln -s "$DB_PATH" var/movies.duckdb
cd ~/sites/edge-search-server
npm run build-index -- ../tmdb-php/config/edge-search.json   # both indexes: about 100 s, 290 MB and 570 MB
PORT=7802 npm start -- ../tmdb-php/config/edge-search.json
~~~

Set these in `.env.local`:

- `EDGE_SEARCH_DSN=edge-search://127.0.0.1:7802` offers EdgeSearch and shows a DuckDB / EdgeSearch / EdgeSearch only switch beside the search box. The browser remembers the choice.
- `SEARCH_ENGINE=edge` or `standalone` makes it the default. It is `duckdb` otherwise.

`POST /api/search?engine=duckdb` or `?engine=edge` picks an engine for one call, and each EdgeSearch result's `engine` field says which one answered. Meaning searches, excluded values, OR across facets and strict `<` or `>` bounds always go to DuckDB.

`?engine=standalone` uses the `movies_standalone` collection, which also holds the columns a result shows. PHP then opens DuckDB only for the searches listed above, and the search server never does.

The engines count differently: DuckDB matches letters anywhere, so "war" also finds "award", while EdgeSearch matches whole words. EdgeSearch facet counts always ignore the facet's own filter, and its ranges have only `min` and `max`.

The adapter is not in a SearchBundle release yet. Until it is, run `~/sites/mono/link .` after `composer install`.

## Home page

`/` compares the search methods; search itself is at `/search`. The text and sizes are in `config/methods.json`. The speeds come from `bench/methods.js`, which times the same searches on each running server:

~~~sh
TARGETS="scan=http://127.0.0.1:8140/api/search?engine=duckdb,edge-php=http://127.0.0.1:8140/api/search?engine=edge" node bench/methods.js
~~~

Use the ids from `methods.json` as names (`scan`, `fts`, `edge-php`, `edge-only`, `edge-node`, `meaning`) and run PHP in production mode. PHP's built-in server ignores the shell's `APP_ENV` unless it is started with `-d variables_order=EGPCS`.

## Search in the browser

`/browser` has no search server. PHP delivers the page, and `assets/browser.js` reads byte ranges of public index files with `@edge-search/segments`. Build the files (about 45 s, 450 MB):

~~~sh
node bin/build-browser-index.js var/movies.duckdb       # writes var/browser-index
ln -sfn ../var/browser-index public/movie-index          # local only
BROWSER_INDEX_URL=https://127.0.0.1:8138/movie-index node --test test/browser.test.js
~~~

`BROWSER_INDEX_URL` is the folder that holds `movies/CURRENT`; locally `/movie-index`. The host must allow byte ranges and, on another domain, cross-origin requests with a `Range` header. `movies/seg/*` never change once built, so they can be cached for good. `movies/CURRENT` names the current ones, so upload it last and cache it briefly. The files are at `https://movies-index.survos.com` (Cloudflare R2, bucket `survos-movie-index`), with a copy in the Hetzner bucket of the same name. To upload after a rebuild, run this for each file in `seg/`, then for `CURRENT` with `--cache-control "public, max-age=60"`:

~~~sh
npx wrangler r2 object put survos-movie-index/movies/seg/FILE --file var/browser-index/movies/seg/FILE --remote --cache-control "public, max-age=31536000, immutable"
~~~

## Request path

POST /api/search accepts 1–50 InstantSearch requests. GET /api/schema returns the reference schema. GET /health opens the mounted database and checks its identity and row count. Its timing reports distinguish the PDO open time, offline profile time and current request initialization. Pool counters and process measurements vary by runtime. The PHP pool entry describes the request's connection, and rss reports the FPM worker's high-water RSS.

SearchBundle's native DuckDbAdapter runs every search, including counts, sorted pages and categorical facet counts. The app uses the adapter directly with a read-only PDO connection, without configuring a Doctrine connection. SearchBundle brings DBAL and DoctrineBundle as Composer dependencies. Doctrine ORM, Messenger, Elasticsearch and FrankenPHP are unnecessary. The Symfony AI libraries required by AI Chat are pinned beta releases in composer.lock. Symfony FrameworkBundle itself is stable.

The reference HTTP contract is wider than SearchBundle's standard InstantSearch gateway. SearchRequest validates each entire batch and supplies parameterized predicates through the adapter's table/where/params options. Each disjunctive helper request has its own scope. The app supplies all-token literal substring matching, title relevance, delimited list membership, range min/max/avg/sum, highlights and snippets. LIMIT/OFFSET and the ID tie-breaker run in the adapter. Per-batch temporary row-ID tables avoid rescanning text for each refinement. All filter identifiers come from the schema.

Semantic mode uses Node's 2,000-candidate packed-bit Hamming shortlist, exact cosine rerank and vote prior. PHP adds ID as a secondary shortlist sort to keep successive FPM requests deterministic. Node leaves equal Hamming distances unordered. Boundary ties can change individual semantic hits and facet counts across implementations. The parity suite checks exact lexical results, totals, facets, stats, highlights and ordering, plus the semantic candidate count and a top match. Timing fields are implementation-specific.

Both live apps open the same physical `/data/movies-2026.v2.duckdb` file on fsn1. The [Hugging Face dataset](https://huggingface.co/datasets/tacman1123/tmdb-movies-2026-nomic) publishes `movies-2026.duckdb`. The [snapshot builder](https://github.com/survos/tmdb-node/blob/main/tools/build-snapshot.mjs) orders its rows by movie ID and adds the packed embedding index. The v2 file on the live host matches the SHA-256 in the Hetzner archive at `s3://survos-embeddings/tmdb/SHA256SUMS`.

The DuckDB column profile in config/snapshot.json was generated with the Node implementation from the actual v2 snapshot. Local and production v2 files were independently built from the same source. The app checks their source metadata, row count and model digest and reads build timestamps from the open file. To update the snapshot or dataset configuration, regenerate and review the profile as part of the release:

~~~sh
TMDB_NODE=/path/to/tmdb-node DB_PATH=/absolute/path/to/movies-2026.v2.duckdb node bin/profile.mjs
~~~

## Verification and benchmarks

Node tooling is for development only. With PHP and Node serving the same local snapshot:

~~~sh
npm ci
BASE_URL=http://127.0.0.1:13913 node --test test/edge.test.js   # needs EDGE_SEARCH_DSN
DB_PATH=/absolute/path/to/movies-2026.v2.duckdb BASE_URL=http://127.0.0.1:13913 NODE_URL=http://127.0.0.1:13912 npm test
BASE_URL=http://127.0.0.1:13912 BENCH_NAME=node-fpm-comparison npm run bench
BASE_URL=http://127.0.0.1:13913 BENCH_NAME=php-fpm npm run bench
~~~

The search tests come from the reference repo and check independent SQL answers. The parity tests call both real HTTP servers. The benchmark uses the reference helper-generated batches, 20 warm iterations, fresh text, and 4- and 16-client mixes. Run against already listening servers. Its first timing is the first scenario request, not a cold boot. PHP opens one PDO connection per batch. The driver rejects PDO::ATTR_PERSISTENT. Each FPM child has its own DuckDB instance during a request, so configure memory_limit per child and WEB_CONCURRENCY together.

## Measured baseline, December 3, 2026

Apple M4 Pro, same local v2 file, four DuckDB threads per instance. Node 26.8.1 used two pooled connections to one 1 GB instance. PHP 8.5.13 used two static FPM workers with a 1 GB limit per request, native driver 2.0.1.0 locally, and Caddy as the local FastCGI frontend. The production buildpack installs driver 2.0.1.2 and nginx. These are application-level HTTP measurements and include different connection and cache lifetimes.

| Scenario | Node warm p50 | PHP-FPM warm p50 |
|---|---:|---:|
| Browse with ten facets | 53.7 ms | 134.5 ms |
| Love with ten facets | 104.3 ms | 323.2 ms |
| Four refinements | 57.8 ms | 100.6 ms |
| War with four refinements | 135.1 ms | 396.5 ms |
| Rating sort, page 40 | 37.2 ms | 66.1 ms |
| The with ten facets | 351.4 ms | 469.6 ms |
| Fresh terms with a refinement, median of 12 | 263.8 ms | 308.4 ms |

At 16 clients, Node served 12.8 batches/s with p95 of 1.58 seconds. PHP served 7.4 with p95 of 2.70 seconds. Raw [Node](bench/results/node-fpm-comparison.json) and [FPM](bench/results/php-fpm.json) results include p95s, response sizes and query counts. The RSS numbers describe a Node process or one FPM child's high-water mark and cannot be compared as total service memory.

A temporary local FPM probe opened the actual file, checked for a named temp table, and created it. Across 20 requests the same two worker PIDs recurred, the marker was absent on every request, and median PDO open time was 6.8 ms. The driver rejected a persistent connection with SQLSTATE IM001. Query time and data access account for more of the measured difference than opening the handle alone; these measurements do not apportion the difference between cache lifetime and SQL plans.

## Dokku

Procfile uses the stock heroku/php buildpack's nginx and PHP-FPM. Select herokuish on heroku-24 amd64 with AVX2, set the PHP buildpack explicitly, and use this [extension repository](https://github.com/survos/heroku-php-extensions):

~~~sh
dokku config:set tmdb-php 'HEROKU_PHP_PLATFORM_REPOSITORIES=https://raw.githubusercontent.com/survos/heroku-php-extensions/main/heroku-24-amd64/packages.json?composer-repository-only=ext-pdo_duckdb'
~~~

The repository supplies pdo_duckdb 2.0.1.2 for PHP 8.5, with DuckDB 2.0.1 statically linked. Mount the existing volume read-only at /data in deploy and run phases, set DB_PATH=/data/movies-2026.v2.duckdb, DUCKDB_THREADS=4, DUCKDB_MEMORY_LIMIT=1GB and WEB_CONCURRENCY=2. Configure OLLAMA_URL on the private Ollama network for semantic search and chat. The app needs neither a snapshot download nor a database migration.

On fsn1 this app follows the existing TMDB Node, Harvest and Mastheads deployment convention. The proxied wildcard supplies public HTTPS at Cloudflare. Dokku serves the origin via the single mapping `http:80:5000`. It needs no per-app DNS record, origin certificate or custom edge proxy include. A DNS-only hostname with a Dokku certificate is a separate deployment pattern.
