#!/usr/bin/env bash
# Real mail and calendar servers for tests/integration/mail-real.test.ts and calendar-real.test.ts, with TLS from a test CA
# made here: Dovecot (IMAP), Mailpit (SMTP) and Radicale (CalDAV). The same ones in the CI and on a machine.
#
#   tools/mail-lab.sh up <folder>     # starts them; the certificates and `env` go to <folder>
#   source <folder>/env               # what the tests read (DENO_CERT must also trust <folder>/ca.pem)
#   tools/mail-lab.sh down
set -euo pipefail

names=(zenith-it-dovecot zenith-it-mailpit zenith-it-radicale)

down() { for n in "${names[@]}"; do docker rm -f -v "$n" >/dev/null 2>&1 || true; done; }

[ "${1:-}" = "down" ] && { down; exit 0; }
[ "${1:-}" = "up" ] && [ -n "${2:-}" ] || { echo "usage: $0 up <folder> | down" >&2; exit 2; }

mkdir -p "$2"
dir="$(cd "$2" && pwd)"
password="$(openssl rand -hex 16)"

# The certificate is for `localhost` only: 127.0.0.1 is the wrong name, which is one of the tests.
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$dir/ca.key" -out "$dir/ca.pem" -days 30 -subj "/CN=Zenith test CA" \
  -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign 2>/dev/null
printf 'subjectAltName=DNS:localhost\nbasicConstraints=critical,CA:FALSE\n' > "$dir/server.ext"
openssl req -newkey rsa:2048 -nodes -keyout "$dir/server.key" -subj "/CN=localhost" 2>/dev/null |
  openssl x509 -req -CA "$dir/ca.pem" -CAkey "$dir/ca.key" -CAcreateserial -days 30 -extfile "$dir/server.ext" \
    -out "$dir/server.pem" 2>/dev/null
printf 'ana@example.test:%s\nluis@example.test:%s\n' "$password" "$password" > "$dir/users"
# Read by the containers' own users. Test keys of a test CA.
chmod 644 "$dir/server.key" "$dir/users"

down
docker run -d --name zenith-it-dovecot --memory 512m -e "USER_PASSWORD={PLAIN}$password" \
  -v "$dir/server.pem:/etc/dovecot/ssl/tls.crt:ro" -v "$dir/server.key:/etc/dovecot/ssl/tls.key:ro" \
  -p 127.0.0.1:27993:31993 -p 127.0.0.1:27143:31143 \
  dovecot/dovecot:2.4.5@sha256:9d18926dae1304cc7daff288c62bb85dbb438375bfa52ee025c47d6eed1863bd >/dev/null
docker run -d --name zenith-it-mailpit --memory 256m -v "$dir:/tls:ro" \
  -p 127.0.0.1:27587:1025 -p 127.0.0.1:27825:8025 \
  axllent/mailpit:v1.35.1@sha256:1f1a10999bb1ff72519f4d2693b1e08d878dd90f3beeb6abb5ecf1889f960721 \
  --smtp-tls-cert /tls/server.pem --smtp-tls-key /tls/server.key --smtp-require-starttls --smtp-auth-file /tls/users >/dev/null
docker run -d --name zenith-it-radicale --memory 256m -v "$dir:/tls:ro" -p 127.0.0.1:27232:5232 \
  ghcr.io/kozea/radicale:3.9.4@sha256:4a257f79ff001850d3b1e94943fc303ef22f24807e2f583289c803ca24c29cff \
  --hosts 0.0.0.0:5232 --server-ssl True --server-certificate /tls/server.pem --server-key /tls/server.key \
  --auth-type htpasswd --auth-htpasswd-filename /tls/users --auth-htpasswd-encryption plain >/dev/null

cat > "$dir/env" <<EOF
export ZENITH_TEST_MAIL_PASSWORD=$password
export ZENITH_TEST_IMAP_PORT=27993
export ZENITH_TEST_IMAP_STARTTLS_PORT=27143
export ZENITH_TEST_SMTP_PORT=27587
export ZENITH_TEST_MAILPIT=http://127.0.0.1:27825
export ZENITH_TEST_CALDAV=https://localhost:27232
EOF

for _ in $(seq 60); do
  if curl -sf -o /dev/null http://127.0.0.1:27825/readyz &&
    curl -s -o /dev/null --cacert "$dir/ca.pem" https://localhost:27232/ &&
    timeout 5 openssl s_client -connect localhost:27993 -CAfile "$dir/ca.pem" </dev/null 2>/dev/null | grep -q "OK"; then
    echo "mail lab ready: source $dir/env"
    exit 0
  fi
  sleep 1
done
echo "mail lab: the servers did not answer" >&2
for n in "${names[@]}"; do docker logs --tail 20 "$n" >&2 || true; done
exit 1
