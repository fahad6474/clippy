#!/usr/bin/env bash
# Rebuilds the downloadable extension zip served by the Reelo site.
set -euo pipefail
cd "$(dirname "$0")/../extension"
out="../services/recordly-share/worker/web/public/reelo-extension.zip"
rm -f "$out"
zip -qr "$out" . -x "*.DS_Store"
echo "wrote $out"
