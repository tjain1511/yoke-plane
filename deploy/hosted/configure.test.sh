#!/bin/sh
# Checks what configure.sh does with the settings of sign-in with Google. Needs openssl and htpasswd.
#
#   sh deploy/hosted/configure.test.sh
set -eu
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
id=1234-abc.apps.googleusercontent.com
secret=GOCSPX-abc_DEF-123

fail() {
  echo "configure.test.sh: $1" >&2
  exit 1
}
# configure <file> [NAME=value …]: its output is in $work/out, its exit code is returned.
configure() {
  file=$1
  shift
  env -i PATH="$PATH" YOKE_PUBLIC_HOST=h.example.test YOKE_IMAGE_TAG=t "$@" sh configure.sh "$file" >"$work/out" 2>&1
}
has() { grep -qx "$2" "$1" || fail "$3: no line $2"; }
refused() {
  name=$1
  shift
  cp "$work/base" "$work/refused"
  if configure "$work/refused" "$@"; then fail "$name was accepted"; fi
  cmp -s "$work/base" "$work/refused" || fail "$name changed the file"
  if grep -q "$secret" "$work/out"; then fail "$name printed the secret"; fi
}

configure "$work/base" || fail 'a first run failed'
if grep -q '^YOKE_GOOGLE_' "$work/base"; then fail 'nothing was given, but something of Google is stored'; fi

cp "$work/base" "$work/google"
configure "$work/google" "YOKE_GOOGLE_CLIENT_ID=$id" "YOKE_GOOGLE_CLIENT_SECRET=$secret" || fail 'an ID with a secret was refused'
has "$work/google" "YOKE_GOOGLE_CLIENT_ID=$id" 'ID and secret'
has "$work/google" "YOKE_GOOGLE_CLIENT_SECRET=$secret" 'ID and secret'
if grep -q '^YOKE_GOOGLE_DOMAINS=' "$work/google"; then fail 'domains are stored that nobody gave'; fi
if grep -q "$secret" "$work/out"; then fail 'the secret was printed'; fi

configure "$work/google" YOKE_GOOGLE_DOMAINS=example.test,team.example.test || fail 'domains were refused'
has "$work/google" 'YOKE_GOOGLE_DOMAINS=example.test,team.example.test' 'domains'

cp "$work/google" "$work/before"
configure "$work/google" || fail 'a later run failed'
cmp -s "$work/google" "$work/before" || fail 'a later run without values changed the file'

refused 'an ID without a secret' "YOKE_GOOGLE_CLIENT_ID=$id"
grep -q YOKE_GOOGLE_CLIENT_SECRET "$work/out" || fail 'the message does not name the missing secret'
refused 'a secret with a quote' "YOKE_GOOGLE_CLIENT_ID=$id" 'YOKE_GOOGLE_CLIENT_SECRET=a"b'
refused 'a secret with a space' "YOKE_GOOGLE_CLIENT_ID=$id" 'YOKE_GOOGLE_CLIENT_SECRET=a b'
refused 'an ID with a space' 'YOKE_GOOGLE_CLIENT_ID=a b' "YOKE_GOOGLE_CLIENT_SECRET=$secret"
refused 'an empty domain' "YOKE_GOOGLE_CLIENT_ID=$id" "YOKE_GOOGLE_CLIENT_SECRET=$secret" YOKE_GOOGLE_DOMAINS=example.test,
refused 'a domain with a space' "YOKE_GOOGLE_CLIENT_ID=$id" "YOKE_GOOGLE_CLIENT_SECRET=$secret" 'YOKE_GOOGLE_DOMAINS=bad domain'

echo 'configure.sh: all cases passed'
