#!/usr/bin/env bash
# A 389 Directory Server (what FreeIPA is built on) for tests/integration/ldap-directory.test.ts, with TLS, groups
# (memberOf) and four accounts. Usage: ldap-start.sh <empty dir> [name] [port]; prints the variables the test reads.
set -euo pipefail
dir="$1" name="${2:-zenith-ldap}" port="${3:-23636}"
image=389ds/dirsrv@sha256:af99ccf42c1cd02799d674ffdee3612a1bbd426c1a8a636da67ea349659ee5e0
base=dc=corp,dc=test
mkdir -p "$dir/tls/ca"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=Zenith test CA" -keyout "$dir/ca.key" \
  -out "$dir/tls/ca/ca.crt" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=localhost" -keyout "$dir/tls/server.key" -out "$dir/server.csr" 2>/dev/null
openssl x509 -req -in "$dir/server.csr" -CA "$dir/tls/ca/ca.crt" -CAkey "$dir/ca.key" -CAcreateserial -days 2 \
  -extfile <(printf 'subjectAltName=DNS:localhost\nextendedKeyUsage=serverAuth') -out "$dir/tls/server.crt" 2>/dev/null
chmod -R a+rX "$dir/tls"
admin=$(openssl rand -hex 16) reader=$(openssl rand -hex 16) person=$(openssl rand -hex 16)
(umask 077 && printf %s "$reader" > "$dir/reader.pw")
docker run -d --name "$name" --memory 768m -p "127.0.0.1:$port:3636" -v "$dir/tls:/tls:ro" \
  -e DS_DM_PASSWORD="$admin" --entrypoint sh "$image" -c \
  'mkdir -p /data/tls && cp -r /tls/. /data/tls/ && exec /usr/lib/dirsrv/dscontainer -r' > /dev/null
run() { docker exec -i "$name" "$@"; }
as() { local tool="$1"; shift; run "$tool" -x -H ldap://localhost:3389 -D "cn=Directory Manager" -w "$admin" "$@"; }
for i in $(seq 90); do as ldapwhoami > /dev/null 2>&1 && break; sleep 1; done
as ldapwhoami > /dev/null
run dsconf localhost backend create --suffix "$base" --be-name userroot --create-suffix > /dev/null
run dsconf localhost plugin memberof enable > /dev/null
run dsconf localhost plugin memberof set --scope "$base" > /dev/null
docker restart "$name" > /dev/null
for i in $(seq 90); do as ldapwhoami > /dev/null 2>&1 && break; sleep 1; done
{
  for ou in people groups services; do
    printf 'dn: ou=%s,%s\nobjectClass: organizationalUnit\nou: %s\n\n' "$ou" "$base" "$ou"
  done
  printf 'dn: uid=reader,ou=services,%s\nobjectClass: account\nobjectClass: simpleSecurityObject\nuid: reader\nuserPassword: %s\n\n' "$base" "$reader"
  for u in ana bob locked; do
    printf 'dn: uid=%s,ou=people,%s\nobjectClass: inetOrgPerson\nobjectClass: nsMemberOf\nuid: %s\ncn: %s Test\nsn: Test\nmail: %s@corp.test\nuserPassword: %s\n\n' \
      "$u" "$base" "$u" "$u" "$u" "$person"
  done
  printf 'dn: cn=editors,ou=groups,%s\nobjectClass: groupOfNames\ncn: editors\nmember: uid=ana,ou=people,%s\n\n' "$base" "$base"
} | as ldapadd > /dev/null
run dsconf localhost plugin memberof fixup "$base" > /dev/null
as ldapmodify > /dev/null <<LDIF
dn: $base
changetype: modify
add: aci
aci: (targetattr="objectClass || uid || cn || mail || memberOf || nsUniqueId || nsAccountLock")(version 3.0; acl "reader"; allow (read,search,compare) userdn="ldap:///uid=reader,ou=services,$base";)
LDIF
run dsidm localhost -b "$base" account lock "uid=locked,ou=people,$base" > /dev/null
# The test changes the directory with it: LDIF on its standard input.
(umask 077 && printf '#!/bin/sh\nexec docker exec -i %s ldapmodify -x -H ldap://localhost:3389 -D "cn=Directory Manager" -w %s\n' \
  "$name" "$admin" > "$dir/modify.sh")
echo "ZENITH_TEST_LDAP=ldaps://localhost:$port"
echo "ZENITH_TEST_LDAP_DIR=$dir"
(umask 077 && printf %s "$person" > "$dir/person.pw")
