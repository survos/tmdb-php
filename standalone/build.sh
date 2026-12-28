#!/usr/bin/env bash
set -euo pipefail
root=$PWD
work=$(mktemp -d "$RUNNER_TEMP/native.XXXXXX")
prefix=$work/php
mkdir -p "$root/dist" "$work/app/bin"
fetch() { curl --fail --location --retry 3 --silent --show-error "$1" | tar xz -C "$2" --strip-components=1; }
cd "$work"
mkdir source franken
fetch https://www.php.net/distributions/php-8.5.13.tar.gz source
fetch "https://github.com/php/frankenphp/archive/$FRANKENPHP.tar.gz" franken
driver=$work/source/ext/pdo_duckdb
mkdir "$driver"
fetch "https://github.com/thomas-0816/pdo-duckdb-php/archive/$DRIVER.tar.gz" "$driver"
cd "$driver"
platform=linux-amd64
options=(--enable-zend-max-execution-timers)
if [[ $RUNNER_OS == macOS ]]; then
    platform=osx-arm64
    options=()
    export PKG_CONFIG_PATH="$(xcrun --show-sdk-path)/usr/lib/pkgconfig:$(brew --prefix oniguruma)/lib/pkgconfig"
fi
curl -fsSL --retry 3 "https://github.com/duckdb/duckdb/releases/download/v2.0.1/duckdb-static-libs-$platform.tar.gz" | tar xz
tar xzf libduckdb-src.tar.gz
# Pass the archives once, at the final link. php-config otherwise emits relative
# paths from the PHP source tree, which are unusable inside the Go build cache.
archives=$(sed -n 's/^PDO_DUCKDB_ARCHIVE_FLAGS="[^ ]* //p' config.m4 | tr -d '"' | sed "s|\$ext_srcdir|$driver|g")
test -n "$archives"
for file in $archives; do test -f "${file#-Wl,}"; done
sed '/^dnl For static builds/,$d' config.m4 > config.tmp
mv config.tmp config.m4
cd "$work/source"
./buildconf --force
./configure --prefix="$prefix" --disable-all --disable-cli --disable-cgi --disable-phpdbg \
    --enable-embed=static --enable-zts --disable-zend-signals "${options[@]}" \
    --enable-pdo --with-pdo-duckdb --enable-mbstring --enable-ctype --enable-filter \
    --enable-session --enable-tokenizer --enable-fileinfo --with-libxml --enable-xml \
    --enable-dom --enable-simplexml --with-iconv --with-zlib --enable-posix
make -j2 > "$work/make.log" || { tail -60 "$work/make.log"; exit 1; }
make install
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
    go build -p 2 -tags nowatcher,nobrotli,netgo,osusergo \
        -ldflags "-s -w -linkmode external -extldflags '$duck $("$config" --ldflags) $libs'" -o "$1" .
}
touch ../../app.tar ../../app_checksum.txt
link "$work/probe"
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
