#!/usr/bin/env bash
set -euo pipefail
root=$PWD
cd "$RUNNER_TEMP/check"
cp "$root/dist/$BINARY" .
cp "$root/standalone/smoke.mjs" .
if [[ $RUNNER_OS == macOS ]]; then
    otool -L "$BINARY" | tee dependencies
else
    ldd "./$BINARY" | tee dependencies
fi
if grep -Ei 'libphp|libduckdb|pdo_duckdb|not found|/opt/homebrew|/usr/local/|/Users/runner/|/home/runner/' dependencies; then
    exit 1
fi
mkdir -m 700 private
db="$PWD/fixture.duckdb"
app=(env -i HOME="$PWD/private" TMPDIR="$PWD/private" PATH=/usr/bin:/bin DB_PATH="$db" "./$BINARY")
"${app[@]}" php-cli "$root/standalone/fixture.php" "$root/config/snapshot.json"
chmod 444 "$db"
shasum -a 256 "$db" > before.sha256
"${app[@]}" php-cli bin/console about
"${app[@]}" php-server --root public --listen 127.0.0.1:18080 >server.log 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; cat server.log' EXIT
node smoke.mjs
shasum -a 256 -c before.sha256
wc -c "$BINARY"
COPYFILE_DISABLE=1 tar czf "$root/dist/$BINARY.tar.gz" "$BINARY"
cd "$root/dist"
shasum -a 256 "$BINARY.tar.gz" > "$BINARY.tar.gz.sha256"
cd "$RUNNER_TEMP/check"
