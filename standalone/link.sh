#!/usr/bin/env bash
set -euo pipefail
root=$PWD
prefix=$PHP_PREFIX
work=$BUILD_DIR
archives=$DUCK_ARCHIVES
mkdir -p "$root/dist"
if [[ $RUNNER_OS == macOS ]]; then
    export PKG_CONFIG_PATH="$(xcrun --show-sdk-path)/usr/lib/pkgconfig:$(brew --prefix oniguruma)/lib/pkgconfig"
fi
config=$prefix/bin/php-config
test -f "$prefix/lib/libphp.a"
export CGO_ENABLED=1
export CGO_CFLAGS="$("$config" --includes)"
export CGO_LDFLAGS="-L$prefix/lib"
libs=$("$config" --libs)
if [[ $RUNNER_OS == macOS ]]; then
    libs=${libs//-lonig/$(brew --prefix oniguruma)\/lib\/libonig.a}
    duck="${archives//-Wl,/-Wl,-force_load,} -lc++"
else
    libs=${libs//-lonig/-l:libonig.a}
    duck="-Wl,--whole-archive $archives -Wl,--no-whole-archive -lstdc++"
fi
cd "$work/franken/caddy/frankenphp"
link() {
    go build -v -tags nowatcher,nobrotli,netgo,osusergo \
        -ldflags "-s -w -linkmode external -extldflags '$duck $("$config" --ldflags) $libs'" -o "$1" .
}
touch ../../app.tar ../../app_checksum.txt
echo "Linking native probe"
link "$work/probe"
echo "Checking PDO"
"$work/probe" php-cli -r 'exit(PHP_ZTS && (new PDO("duckdb::memory:"))->query("SELECT 42")->fetchColumn() === 42 ? 0 : 1);'
cd "$root"
cp -R composer.json composer.lock config src templates public dataset.json "$work/app/"
cp standalone/console "$work/app/bin/console"
cd "$work/app"
composer install --no-dev --no-interaction --no-plugins --no-scripts --prefer-dist --optimize-autoloader --ignore-platform-req=ext-pdo_duckdb
COPYFILE_DISABLE=1 tar -cf "$work/franken/app.tar" *
shasum -a 256 "$work/franken/app.tar" | awk '{printf "%s",$1}' > "$work/franken/app_checksum.txt"
cd "$work/franken/caddy/frankenphp"
link "$root/dist/$BINARY"
