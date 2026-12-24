#!/usr/bin/env bash
# Boots a built image the way the Helm chart runs it (production, read-only filesystem, not root, only the required
# secrets) and checks that it becomes ready, answers and stops cleanly. It removes what it creates.
#
#   tools/image-smoke.sh zenith-backend:local
set -euo pipefail
image="${1:?usage: tools/image-smoke.sh IMAGE}"
mongo_image="${MONGO_IMAGE:-mongo:8}"
id="zenith-smoke-$$"
trap 'docker rm -f "$id" "$id-mongo" >/dev/null 2>&1 || true; docker network rm "$id" >/dev/null 2>&1 || true' EXIT
key() { openssl rand -hex 40; }

docker network create "$id" >/dev/null
docker run -d --name "$id-mongo" --network "$id" "$mongo_image" >/dev/null
docker run -d --name "$id" --network "$id" -p 127.0.0.1::1409 --read-only --cap-drop ALL \
  --security-opt no-new-privileges --tmpfs /tmp:exec --tmpfs /data:uid=10001,gid=10001,mode=0700 \
  -e MONGO_URI="mongodb://$id-mongo:27017/" -e APP1_MASTER_KEY="$(key)" -e APP2_MASTER_KEY="$(key)" \
  -e FILE_SIGNING_KEY="$(key)" -e AUDIT_SIGNING_KEY="$(key)" -e WEBHOOK_SECRETS_KEY="$(openssl rand -hex 32)" \
  "$image" >/dev/null
fail() {
  echo "✗ $1" >&2
  docker logs --tail 30 "$id" >&2
  exit 1
}
url="http://$(docker port "$id" 1409/tcp | head -1)"
for i in $(seq 90); do
  [ "$(docker inspect -f '{{.State.Running}}' "$id")" = true ] || fail "the server ended while booting"
  curl -fs -m 3 "$url/ready" >/dev/null 2>&1 && break
  [ "$i" = 90 ] && fail "not ready after 90 s"
  sleep 1
done
echo "ready after ${i} s"
code="$(curl -s -m 5 -o /dev/null -w '%{http_code}' -H 'X-Parse-Application-Id: myAppId1' "$url/parse/health")"
[ "$code" = 200 ] || fail "/parse/health answered $code"
docker stop -t 20 "$id" >/dev/null
code="$(docker inspect -f '{{.State.ExitCode}}' "$id")"
[ "$code" = 0 ] || fail "SIGTERM ended it with $code"
echo "✓ boots read-only, answers and stops cleanly"
