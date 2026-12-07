#!/usr/bin/env bash
# Rotates the lab secrets that were published in lab-infra/.env.example, and the SurrealDB and Qdrant ones that fell
# back to the defaults written in docker-compose.yml (found 2026-12-07). Run it on the lab VM:
#
#   sudo ./rotate-secrets.sh [/opt/zenith-lab]
#
# It backs up .env (0600), writes new random values, applies each one inside the running service that stored the old
# one (a database keeps its user's password until it is altered), and recreates the containers that read them.
# Nothing is printed: the new values stay in .env.
#
# Not rotated here, by design:
# - ZITADEL_MASTERKEY encrypts Zitadel's stored keys; a new one makes them unreadable. Rotating it means a new Zitadel
#   instance (`docker compose down -v` of zitadel and its database, new key in .env, `up -d`).
# - NOVU_STORE_ENCRYPTION_KEY encrypts the provider credentials Novu stores; with a new one, enter those credentials
#   again in Novu's integrations after setting it in .env.
# - The first admins of Zitadel, Keycloak and Postal only read their password when the instance is created: change them
#   in each console (Zitadel: Users; Keycloak: `kcadm.sh set-password`; Postal: web UI).
set -euo pipefail
dir="${1:-/opt/zenith-lab}"
cd "$dir"
[[ -f .env && -f docker-compose.yml ]] || { echo "No .env or docker-compose.yml in $dir" >&2; exit 1; }
compose() { docker compose --env-file .env "$@"; }
backup=".env.bak-$(date +%Y%m%d-%H%M%S)"
cp -p .env "$backup"
chmod 600 .env "$backup"
get() { grep -E "^$1=" .env | head -1 | cut -d= -f2-; }
put() { # put KEY VALUE: replaces the line without printing the value
  python3 - "$1" "$2" <<'PY'
import sys, re
k, v = sys.argv[1], sys.argv[2]
s = open(".env").read()
s, n = re.subn(rf"^{re.escape(k)}=.*$", f"{k}={v}", s, flags=re.M)
if n == 0:
    s += f"\n{k}={v}\n"
open(".env", "w").write(s)
PY
}
new() { openssl rand -hex "${1:-24}"; }
running() { docker ps --format '{{.Names}}' | grep -qx "$1"; }
step() { printf '▶ %s\n' "$*"; }

# PostgreSQL of Zenith: alter the user first, then the file.
if running zenith-postgres; then
  step "zenith-postgres: user $(get PG_USER)"
  v="$(new)"
  docker exec -i zenith-postgres psql -q -U "$(get PG_USER)" -d "$(get PG_DB)" -v ON_ERROR_STOP=1 \
    -c "ALTER USER \"$(get PG_USER)\" WITH PASSWORD '$v';" >/dev/null
  put PG_PASSWORD "$v"
fi

for svc in zitadel keycloak; do
  c="zenith-postgres-$svc"
  key="$(echo "$svc" | tr a-z A-Z)_DB_PASSWORD"
  if running "$c"; then
    step "$c: user $svc"
    v="$(new)"
    docker exec -i "$c" psql -q -U "$svc" -d "${svc}_db" -v ON_ERROR_STOP=1 \
      -c "ALTER USER \"$svc\" WITH PASSWORD '$v';" >/dev/null
    put "$key" "$v"
  fi
done

if running zenith-postal-mariadb; then
  step "zenith-postal-mariadb: root and postal"
  old="$(get POSTAL_DB_PASSWORD)"
  v="$(new)"
  docker exec -i -e MYSQL_PWD="$old" zenith-postal-mariadb mariadb -uroot -e "
    ALTER USER 'root'@'%' IDENTIFIED BY '$v';
    ALTER USER IF EXISTS 'root'@'localhost' IDENTIFIED BY '$v';
    ALTER USER 'postal'@'%' IDENTIFIED BY '$v';
    FLUSH PRIVILEGES;"
  put POSTAL_DB_PASSWORD "$v"
fi

if running zenith-postal-rabbitmq; then
  step "zenith-postal-rabbitmq: user postal"
  v="$(new)"
  docker exec zenith-postal-rabbitmq rabbitmqctl change_password postal "$v" >/dev/null
  put POSTAL_RABBITMQ_PASSWORD "$v"
fi

# SurrealDB: `--pass` only creates root on the first start, so the stored root is altered with the current password
# (the compose default `zenithlab` when .env never set one).
if running zenith-surrealdb; then
  step "zenith-surrealdb: root"
  old="$(get SURREAL_PASS)"; old="${old:-zenithlab}"
  v="$(new)"
  docker exec -i zenith-surrealdb /surreal sql --endpoint http://127.0.0.1:8000 --username root --password "$old" \
    --hide-welcome >/dev/null <<< "DEFINE USER OVERWRITE root ON ROOT PASSWORD '$v' ROLES OWNER;"
  put SURREAL_PASS "$v"
fi

# EMQX keeps its dashboard admin in its own database: change it there.
if running zenith-emqx; then
  step "zenith-emqx: dashboard admin"
  v="$(new)"
  docker exec zenith-emqx emqx ctl admins passwd admin "$v" >/dev/null
  put EMQX_ADMIN_PASS "$v"
fi

# Read only at start: new values, then the containers are recreated below.
step "RustFS keys and Novu's JWT secret"
put RUSTFS_ACCESS_KEY "lab-$(new 8)"
put RUSTFS_SECRET_KEY "$(new 24)"
put NOVU_JWT_SECRET "$(new 32)"
put QDRANT_API_KEY "$(new 24)"

step "recreating the services that read them"
compose up -d --force-recreate \
  zenith-postgres zenith-postgres-zitadel zenith-zitadel zenith-postgres-keycloak zenith-keycloak \
  zenith-postal-mariadb zenith-postal-rabbitmq zenith-postal zenith-postal-worker \
  zenith-rustfs zenith-novu-api zenith-novu-worker zenith-novu-ws zenith-novu-web \
  zenith-surrealdb zenith-qdrant zenith-emqx >/dev/null

echo
echo "✅ Rotated. Backup of the previous .env: $dir/$backup (0600; delete it once everything works)."
echo "   Still to do by hand: ZITADEL_MASTERKEY (new Zitadel instance), NOVU_STORE_ENCRYPTION_KEY (re-enter Novu's"
echo "   integrations), and the first admins of Zitadel, Keycloak"
echo "   and Postal in their consoles. Whatever used the old RustFS keys, SurrealDB root or the Qdrant API key (Zenith's"
echo "   lab .env, your tools) needs the new ones from $dir/.env."
