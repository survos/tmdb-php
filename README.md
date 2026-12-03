# TMDB PHP

Symfony 8.2, PHP 8.5 and native PDO DuckDB serving the same 1,279,518 movies and InstantSearch client as [survos/tmdb-node](https://github.com/survos/tmdb-node/tree/a67a301161c22df963bfa3bfb908f5341ccb5d28). [PHP app](https://tmdb-php.survos.com/) · [Node app](https://tmdb.survos.com/).

## Run locally

Install PHP 8.5 with mbstring and [pdo_duckdb](https://github.com/thomas-0816/pdo-duckdb-php). Point both servers at the existing v2 movie snapshot. On a local development machine:

~~~sh
composer install
export DB_PATH=/absolute/path/to/movies-2026.v2.duckdb
symfony server:start
~~~

The search page, schema, and keyword search work entirely from the local file. Movie cards link to the original site's film pages. The Meaning tab uses the matching Nomic v1.5 model at OLLAMA_URL (default http://127.0.0.1:11434). The model digest is checked against the snapshot. The /ask page uses the AI Chat bundle's Twig composer and Stimulus controller, retrieves five records via the same DuckDB search, and answers using Ollama's CHAT_MODEL (default gpt-oss:20b) with catalog sources. Its bounded history lives in the browser's server-side session.

## Request path

POST /api/search accepts 1–50 InstantSearch requests. GET /api/schema returns the reference schema. GET /health opens the mounted database and checks its identity and row count. Its timing reports distinguish the PDO open time, offline profile time and current request initialization. Pool counters and process measurements vary by runtime. The PHP pool entry describes the request's connection, and rss reports the FPM worker's high-water RSS.

SearchBundle's native DuckDbAdapter runs every search, including counts, sorted pages and categorical facet counts. The app uses the adapter directly with a read-only PDO connection, without configuring a Doctrine connection. SearchBundle brings DBAL and DoctrineBundle as Composer dependencies. Doctrine ORM, Messenger, Elasticsearch and FrankenPHP are unnecessary. The Symfony AI libraries required by AI Chat are pinned beta releases in composer.lock. Symfony FrameworkBundle itself is stable.

The reference HTTP contract is wider than SearchBundle's standard InstantSearch gateway. SearchRequest validates each entire batch and supplies parameterized predicates through the adapter's table/where/params options. Each disjunctive helper request has its own scope. The app supplies all-token literal substring matching, title relevance, delimited list membership, range min/max/avg/sum, highlights and snippets. LIMIT/OFFSET and the ID tie-breaker run in the adapter. Per-batch temporary row-ID tables avoid rescanning text for each refinement. All filter identifiers come from the schema.

Semantic mode uses Node's 2,000-candidate packed-bit Hamming shortlist, exact cosine rerank and vote prior. PHP adds ID as a secondary shortlist sort to keep successive FPM requests deterministic. Node leaves equal Hamming distances unordered. Boundary ties can change individual semantic hits and facet counts across implementations. The parity suite checks exact lexical results, totals, facets, stats, highlights and ordering, plus the semantic candidate count and a top match. Timing fields are implementation-specific.

The DuckDB column profile in config/snapshot.json was generated with the Node implementation from the actual v2 snapshot. Local and production v2 files were independently built from the same source. The app checks their source metadata, row count and model digest and reads build timestamps from the open file. To update the snapshot or dataset configuration, regenerate and review the profile as part of the release:

~~~sh
TMDB_NODE=/path/to/tmdb-node DB_PATH=/absolute/path/to/movies-2026.v2.duckdb node bin/profile.mjs
~~~

## Verification and benchmarks

Node tooling is for development only. With PHP and Node serving the same local snapshot:

~~~sh
npm ci
DB_PATH=/absolute/path/to/movies-2026.v2.duckdb BASE_URL=http://127.0.0.1:13913 NODE_URL=http://127.0.0.1:13912 npm test
BASE_URL=http://127.0.0.1:13912 BENCH_NAME=node-fpm-comparison npm run bench
BASE_URL=http://127.0.0.1:13913 BENCH_NAME=php-fpm npm run bench
~~~

The search tests come from the reference repo and check independent SQL answers. The parity tests call both real HTTP servers. The benchmark uses the reference helper-generated batches, 20 warm iterations, fresh text, and 4- and 16-client mixes. Run against already listening servers. Its first timing is the first scenario request, not a cold boot. PHP opens one PDO connection per batch. The driver rejects PDO::ATTR_PERSISTENT. Each FPM child has its own DuckDB instance during a request, so configure memory_limit per child and WEB_CONCURRENCY together.

## Dokku

Procfile uses the stock heroku/php buildpack's nginx and PHP-FPM. Select herokuish on heroku-24 amd64 with AVX2, set the PHP buildpack explicitly, and use this [extension repository](https://github.com/survos/heroku-php-extensions):

~~~sh
dokku config:set tmdb-php 'HEROKU_PHP_PLATFORM_REPOSITORIES=https://raw.githubusercontent.com/survos/heroku-php-extensions/main/heroku-24-amd64/packages.json?composer-repository-only=ext-pdo_duckdb'
~~~

The repository supplies pdo_duckdb 2.0.1.2 for PHP 8.5, with DuckDB 2.0.1 statically linked. Mount the existing volume read-only at /data in deploy and run phases, set DB_PATH=/data/movies-2026.v2.duckdb, DUCKDB_THREADS=4, DUCKDB_MEMORY_LIMIT=1GB and WEB_CONCURRENCY=2. Configure OLLAMA_URL on the private Ollama network for semantic search and chat. The app needs neither a snapshot download nor a database migration.
