#!/usr/bin/env bash
# Container images pinned by digest: the Dockerfile's base images and every image the workflows and tools/mail-lab.sh run.
#
#   tools/supply-chain/image-pins.sh            # fails if any image is pinned only by tag
#   tools/supply-chain/image-pins.sh --latest   # also asks the registry whether each tag moved (needs docker buildx)
#
# Dependabot bumps the Dockerfile (`docker` ecosystem) and the actions, but not the images of `docker run` lines
# in the workflows: those are bumped by hand. `--latest` lists the ones whose tag now points to another digest;
# a new version means changing the tag and its digest together (`docker buildx imagetools inspect <image:tag>`
# prints the digest of the multi-arch index).
set -euo pipefail

cd "$(dirname "$0")/../.."
files=(.github/workflows/*.yml zenith-backend/Dockerfile tools/mail-lab.sh)

# name:tag where the tag starts with a digit (optionally after a v), not followed by a digest. The lookbehind
# skips URLs, host:port pairs and JSON such as {ping:1}; rsa:2048 and localhost:port are not images.
ref='(?<![\w./@:{-])(?!rsa:|localhost:)[a-z][a-z0-9._/-]*:v?[0-9][\w.-]*'

unpinned="$(grep -HPon "$ref(?!@|[\w.:-])" "${files[@]}" || true)"
if [ -n "$unpinned" ]; then
  echo "Images pinned only by tag (add @sha256:<digest of the index>):" >&2
  echo "$unpinned" >&2
  exit 1
fi
echo "Every image is pinned by digest."

[ "${1:-}" = "--latest" ] || exit 0

status=0
while read -r pinned; do
  image="${pinned%@*}" digest="${pinned##*@}"
  current="$(docker buildx imagetools inspect "$image" --format '{{json .Manifest}}' | jq -r .digest)"
  if [ "$current" = "$digest" ]; then
    echo "ok      $image"
  else
    echo "moved   $image: pinned $digest, registry $current"
    status=1
  fi
done < <(grep -hPo "$ref@sha256:[0-9a-f]{64}" "${files[@]}" | sort -u)
exit "$status"
