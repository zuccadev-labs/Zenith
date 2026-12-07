#!/usr/bin/env bash
# The plan of a release run (release.yml): which packages to publish, after checking versions. Writes the step outputs
# jsr, npm (JSON lists of folders), ghcr (true/false), all ({name, version, tag} of each package to publish) and
# dry_run to $GITHUB_OUTPUT, or prints them without it.
#
#   EVENT=push TAG=zenith-cli-v0.4.0 tools/release-plan.sh
#   EVENT=workflow_dispatch CHOICE=all DRY_RUN=true tools/release-plan.sh
#
# A version already in its registry is skipped (not an error), so a run can be repeated safely.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
out="${GITHUB_OUTPUT:-/dev/stdout}"

# key|folder|registry|tag prefix (longer prefixes first: zenith-cli-v before zenith-v)
PACKAGES="zenith-cli|zenith-cli|jsr|zenith-cli-v
zenith-client|sdk/Typescript|npm|zenith-client-v
create-zenith|create-zenith|npm|create-zenith-v
zenith|zenith-backend|jsr|zenith-v"

manifest() { [ "$2" = jsr ] && echo "$1/deno.json" || echo "$1/package.json"; }
fail() { echo "::error::$*" >&2; exit 1; }

case "${EVENT:-}" in
  push)
    chosen=""
    while IFS='|' read -r key dir reg prefix; do
      if [[ "${TAG:-}" == "$prefix"* ]]; then chosen="$key"; break; fi
    done <<< "$PACKAGES"
    [ -n "$chosen" ] || fail "tag ${TAG:-} names no package"
    dry_run=false
    ;;
  workflow_dispatch)
    chosen="${CHOICE:-all}"
    dry_run="${DRY_RUN:-true}"
    ;;
  *) fail "unknown event ${EVENT:-}" ;;
esac

# The engine's version lives in four places; a release with them apart would ship a wrong `zen init` or chart.
engine="$(jq -r .version zenith-backend/deno.json)"
check_engine() {
  local v; v="$(sed -nE 's/^export const ZENITH_VERSION = "([^"]+)".*/\1/p' zenith-backend/src/version.ts)"
  [ "$v" = "$engine" ] || fail "zenith-backend/src/version.ts says $v, deno.json $engine"
  v="$(sed -nE 's/^export const ENGINE_VERSION = "([^"]+)".*/\1/p' zenith-cli/zen.ts)"
  [ "$v" = "$engine" ] || fail "zenith-cli/zen.ts ENGINE_VERSION is $v, the engine is $engine"
  v="$(sed -nE 's/^appVersion: "([^"]+)".*/\1/p' k8s/helm/zenith/Chart.yaml)"
  [ "$v" = "$engine" ] || fail "k8s/helm/zenith/Chart.yaml appVersion is $v, the engine is $engine"
}

published() { # registry name version → 0 when that version exists
  case "$1" in
    jsr) curl -fsS "https://jsr.io/$2/meta.json" 2>/dev/null | jq -e --arg v "$3" '.versions | has($v)' > /dev/null ;;
    npm) curl -fsS "https://registry.npmjs.org/${2/\//%2F}" 2>/dev/null | jq -e --arg v "$3" '.versions | has($v)' > /dev/null ;;
  esac
}

jsr="[]"; npm="[]"; all="[]"; ghcr=false
while IFS='|' read -r key dir reg prefix; do
  [ "$chosen" = all ] || [ "$chosen" = "$key" ] || continue
  m="$(manifest "$dir" "$reg")"
  name="$(jq -r .name "$m")"; version="$(jq -r .version "$m")"
  if [ "${EVENT}" = push ] && [ "${TAG#"$prefix"}" != "$version" ]; then
    fail "tag $TAG but $m says $version"
  fi
  if [ "$key" = zenith ]; then
    check_engine
    ghcr=true # the image job skips a version already in GHCR
  fi
  if published "$reg" "$name" "$version"; then
    echo "::notice::$name $version is already on $reg: skipped"
    continue
  fi
  echo "::notice::$name $version → $reg$([ "$dry_run" = true ] && echo ' (dry run)')"
  item="$(jq -cn --arg n "$name" --arg v "$version" --arg t "$prefix$version" '{name: $n, version: $v, tag: $t}')"
  all="$(jq -c --argjson i "$item" '. + [$i]' <<< "$all")"
  if [ "$reg" = jsr ]; then jsr="$(jq -c --arg d "$dir" '. + [$d]' <<< "$jsr")"; else npm="$(jq -c --arg d "$dir" '. + [$d]' <<< "$npm")"; fi
done <<< "$PACKAGES"

{
  echo "jsr=$jsr"
  echo "npm=$npm"
  echo "ghcr=$ghcr"
  echo "all=$all"
  echo "dry_run=$dry_run"
} >> "$out"
