#!/bin/sh
# Uploads everything in published/ to the R2 bucket the Worker serves at /data/*.
#   npm run data:upload            -> Cloudflare (needs `npx wrangler login`)
#   npm run data:upload -- --local -> the local emulator used by `wrangler dev`
set -eu
BUCKET=no-signal-data
TARGET=${1:---remote}
cd "$(dirname "$0")/../published"
find . -type f \( -name '*.pmtiles' -o -name '*.geojson' \) | sed 's#^\./##' | sort | while read -r key; do
  echo "Uploading $key"
  npx wrangler r2 object put "$BUCKET/$key" --file "$key" "$TARGET" >/dev/null
done
echo "Done."
