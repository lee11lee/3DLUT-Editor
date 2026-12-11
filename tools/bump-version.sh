#!/bin/sh
# Usage: tools/bump-version.sh 1.12
# Sets the version in index.html, grid.html, sw.js and version.json (all must match).
set -e
V="$1"; D=$(date +%Y-%m-%d)
[ -n "$V" ] || { echo "usage: $0 <version>"; exit 1; }
cd "$(dirname "$0")/.."
for f in index.html grid.html; do sed -i.bak -E "s/const APP_VERSION = '[^']*', APP_DATE = '[^']*'/const APP_VERSION = '$V', APP_DATE = '$D'/" $f; done
sed -i.bak -E "s/const V = 'lut-curves-[^']*'/const V = 'lut-curves-$V'/" sw.js
printf '{ "version": "%s", "date": "%s" }\n' "$V" "$D" > version.json
rm -f index.html.bak grid.html.bak sw.js.bak
grep -n "APP_VERSION = " index.html grid.html; grep -n "const V" sw.js; cat version.json
