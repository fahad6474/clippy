#!/usr/bin/env bash
# Rebuilds the downloadable extension zip served by the Reelo site.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
"$root/node_modules/.bin/esbuild" "$root/src/web/lowRendition.ts" --bundle --format=esm --minify --outfile="$root/extension/lowrender.js" --log-level=warning
cd "$root/extension"
out="../services/recordly-share/worker/web/public/reelo-extension.zip"
rm -f "$out"
zip -qr "$out" . -x "*.DS_Store"
echo "wrote $out"
