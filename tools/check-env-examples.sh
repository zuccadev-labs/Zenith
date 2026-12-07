#!/usr/bin/env bash
# Fails when a tracked *.env.example holds a value for a password, secret, token or key: examples carry placeholders
# (empty or CHANGE_ME…), never a real value. The lab's real passwords were once published that way (2026-12-07).
set -euo pipefail
root="$(git rev-parse --show-toplevel)"
bad=0
while IFS= read -r f; do
  while IFS= read -r line; do
    key="${line%%=*}"; val="${line#*=}"
    if [[ "$key" =~ (PASSWORD|PASS|SECRET|TOKEN|MASTERKEY|_KEY)$ ]] && [[ -n "$val" ]] && [[ ! "$val" =~ ^(CHANGE_ME|change-me|changeme|\<) ]]; then
      echo "✗ $f: $key has a value; use CHANGE_ME" >&2
      bad=1
    fi
  done < <(grep -E '^[A-Z0-9_]+=' "$root/$f" || true)
done < <(git -C "$root" ls-files '*.env.example' '.env.example' '*/.env.example')
exit $bad
