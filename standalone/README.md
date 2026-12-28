# Standalone TMDB proof of concept

Open [Standalone TMDB](https://github.com/survos/tmdb-php/actions/workflows/standalone.yml), choose **Run workflow**, select main and start the run. Alternatively use an authenticated GitHub CLI.

    gh workflow run standalone.yml -R survos/tmdb-php --ref main

Each native runner compiles PHP 8.5.13 ZTS with PDO DuckDB 2.0.1.2 and links the DuckDB 2.0.1 archives into FrankenPHP. We use the upstream Go entry point directly to control the final C++ link. The first build probes in-memory SQL. The second embeds the production app and adds a Symfony console entry point. Neither changes the FPM deployment.

Tests use a disposable synthetic database with the release identity and row count, three searchable examples and compressible filler. It omits semantic vectors. Never distribute this fixture. Inspect the job log for linked system libraries, binary size, first HTTP response, RSS and repeated search timings. These timings are diagnostics, not a full-snapshot benchmark.

Download the successful job's artifact and unzip it. From that folder on Apple Silicon use the commands below. On Ubuntu 24.04 x86-64-v3 substitute tmdb-linux-amd64. The macOS executable is unsigned by a Developer ID and is not notarized.

    name=tmdb-darwin-arm64
    shasum -a 256 -c "$name.tar.gz.sha256"
    tar xzf "$name.tar.gz"
    export TMPDIR="$(mktemp -d)"
    export DB_PATH=/absolute/path/to/movies-2026.v2.duckdb
    "./$name" php-cli bin/console about
    "./$name" php-server --root public --listen 127.0.0.1:18080

Open http://127.0.0.1:18080/ and check /health. Keep TMPDIR private and writable for extraction and cache. Stop the process before switching DB_PATH to a different copy of the same profiled release. Different releases require updating the embedded profile. Ollama and remote media are outside offline keyword search.

For acceptance, repeat on clean target machines offline with the real read-only snapshot. Compare HTTP results and timings to FPM using the benchmark instructions in the project README. Verify the snapshot checksum before and after, and record system library requirements and peak RSS on each OS. The CI fixture does not replace this check.
