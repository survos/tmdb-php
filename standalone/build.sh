#!/usr/bin/env bash
set -euo pipefail
work=$(mktemp -d "$RUNNER_TEMP/native.XXXXXX")
prefix=$work/php
mkdir -p "$work/app/bin"
fetch() { curl --fail --location --connect-timeout 30 --max-time 300 --retry 2 --silent --show-error "$1" | tar xz -C "$2" --strip-components=1; }
cd "$work"
mkdir source franken
fetch https://www.php.net/distributions/php-8.5.13.tar.gz source
fetch "https://github.com/php/frankenphp/archive/$FRANKENPHP.tar.gz" franken
driver=$work/source/ext/pdo_duckdb
mkdir "$driver"
fetch "https://github.com/thomas-0816/pdo-duckdb-php/archive/$DRIVER.tar.gz" "$driver"
cd "$driver"
platform=linux-amd64
timer_flag=--enable-zend-max-execution-timers
if [[ $RUNNER_OS == macOS ]]; then
    platform=osx-arm64
    timer_flag=--disable-zend-max-execution-timers
    export PKG_CONFIG_PATH="$(xcrun --show-sdk-path)/usr/lib/pkgconfig:$(brew --prefix oniguruma)/lib/pkgconfig"
fi
curl -fsSL --connect-timeout 30 --max-time 300 --retry 2 "https://github.com/duckdb/duckdb/releases/download/v2.0.1/duckdb-static-libs-$platform.tar.gz" | tar xz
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
    --enable-embed=static --enable-zts --disable-zend-signals "$timer_flag" \
    --enable-pdo --with-pdo-duckdb --enable-mbstring --enable-ctype --enable-filter \
    --enable-session --enable-tokenizer --enable-fileinfo --with-libxml --enable-xml \
    --enable-dom --enable-simplexml --with-iconv --with-zlib --enable-posix
echo "Compiling PHP and PDO DuckDB"
make -j"$(getconf _NPROCESSORS_ONLN)" > "$work/make.log" || { tail -60 "$work/make.log"; exit 1; }
make install
printf 'PHP_PREFIX=%s\nBUILD_DIR=%s\n' "$prefix" "$work" >> "$GITHUB_ENV"
printf 'DUCK_ARCHIVES=%s\n' "$archives" >> "$GITHUB_ENV"
