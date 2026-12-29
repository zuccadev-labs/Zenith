#!/usr/bin/env bash
# The browser tests of the client SDK in Firefox and WebKit, inside Playwright's image: it has both browsers and what
# they need, so nothing comes from Ubuntu's mirrors, which have left CI without time more than once.
#   tools/browser-e2e.sh e2e | e2e:pq [firefox|webkit]
# Run `npm ci` in sdk/Typescript first. The image's version is that of playwright-core in its package-lock.json.
set -euo pipefail
image=mcr.microsoft.com/playwright:v1.66.1-noble@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199
script=$1
repo=$(cd "$(dirname "$0")/.." && pwd)
deno=$(command -v deno)
cache=$(deno info --json | node -p 'JSON.parse(require("fs").readFileSync(0)).denoDir')
args=(--rm --init --ulimit core=0 --network host --ipc host --user "$(id -u):$(id -g)" -e HOME=/tmp -e DENO_DIR="$cache" -e ZENITH_TEST_MONGO
  -v "$repo:$repo" -v "$cache:$cache" -v "$deno:/usr/local/bin/deno:ro" -w "$repo/sdk/Typescript")
# engine-auth, for the tests with users.
if [ -n "${ENGINE_AUTH_BIN:-}" ]; then
  args+=(-e ENGINE_AUTH_BIN -e ZUTOOL_LIB_DIR -v "$ENGINE_AUTH_BIN:$ENGINE_AUTH_BIN:ro" -v "$ZUTOOL_LIB_DIR:$ZUTOOL_LIB_DIR:ro")
fi
for browser in ${2:-firefox webkit}; do
  docker run "${args[@]}" -e E2E_BROWSER="$browser" "$image" npm run "$script"
done
