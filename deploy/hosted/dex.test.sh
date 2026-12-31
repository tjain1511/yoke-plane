#!/bin/sh
# Starts the identity provider of the hosted stack with every combination of its optional settings and
# looks at its sign-in page. A setting that stops Dex stops every sign-in, so this runs before an upgrade
# can. Needs Podman (or YOKE_CONTAINER_ENGINE), openssl and htpasswd; publishes no port.
#
#   sh deploy/hosted/dex.test.sh
set -eu
cd "$(dirname "$0")/../.."
engine=${YOKE_CONTAINER_ENGINE:-podman}
image=$(sed -n 's/^FROM \(ghcr\.io\/dexidp\/dex:[^ ]*\) AS final-idp$/\1/p' deploy/containers/Containerfile.prod)
[ -n "$image" ] || { echo 'dex.test.sh: the image of Dex is not in Containerfile.prod' >&2; exit 1; }
name=yoke-dex-test-$$
trap '$engine rm -f "$name" >/dev/null 2>&1 || true' EXIT
hash=$(printf 'x\n' | htpasswd -niBC 4 admin | sed -n 's/^admin://p' | openssl base64 -A)
page='http://127.0.0.1:5556/dex/auth?client_id=yoke-plane&redirect_uri=https%3A%2F%2Fh.example.test%2Fauth%2Fcallback&response_type=code&scope=openid+email&state=s'
passed=0

fail() {
  echo "dex.test.sh: $1" >&2
  $engine logs "$name" 2>&1 | tail -20 >&2 || true
  exit 1
}
# dex <case> <google: yes|no> [NAME=value …]
dex() {
  case_name=$1 google=$2
  shift 2
  $engine rm -f "$name" >/dev/null 2>&1 || true
  set -- -e YOKE_PUBLIC_HOST=h.example.test -e YOKE_OIDC_CLIENT_SECRET=s -e YOKE_ADMIN_ID=admin-1 \
    -e YOKE_ADMIN_EMAIL=admin@example.test -e "YOKE_ADMIN_PASSWORD_HASH=$hash" "$@"
  $engine run -d --name "$name" "$@" -v "$PWD/deploy/hosted/dex.yaml:/etc/yoke/dex.yaml:ro" "$image" \
    dex serve /etc/yoke/dex.yaml >/dev/null
  tries=0
  until $engine exec "$name" wget -qO /dev/null http://127.0.0.1:5556/dex/.well-known/openid-configuration 2>/dev/null; do
    tries=$((tries + 1))
    [ "$tries" -lt 30 ] || fail "$case_name: Dex does not answer"
    sleep 1
  done
  html=$($engine exec "$name" wget -qO - "$page") || fail "$case_name: no sign-in page"
  if [ "$google" = yes ]; then
    printf '%s' "$html" | grep -q 'Google' || fail "$case_name: the page does not offer Google"
    printf '%s' "$html" | grep -q '/dex/auth/local' || fail "$case_name: the page does not offer the password"
  else
    printf '%s' "$html" | grep -q 'name="password"' || fail "$case_name: the page is not the password form"
    if printf '%s' "$html" | grep -q 'Google'; then fail "$case_name: the page offers Google"; fi
  fi
  if $engine logs "$name" 2>&1 | grep -qi 'level=error'; then fail "$case_name: Dex logged an error"; fi
  passed=$((passed + 1))
}

id=YOKE_GOOGLE_CLIENT_ID=1234-abc.apps.googleusercontent.com
secret=YOKE_GOOGLE_CLIENT_SECRET=GOCSPX-abc_DEF-123
dex 'nothing set' no
dex 'members' no -e YOKE_MEMBER_EMAILS=user@example.test,other@example.test
dex 'Google' yes -e "$id" -e "$secret"
dex 'Google with domains' yes -e "$id" -e "$secret" -e YOKE_GOOGLE_DOMAINS=example.test,team.example.test
dex 'Google and members' yes -e "$id" -e "$secret" -e YOKE_MEMBER_EMAILS=user@example.test
echo "dex: $passed cases passed"
