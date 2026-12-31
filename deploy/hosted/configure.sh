#!/bin/sh
# Writes the settings and secrets of a hosted stack to one file that only its owner can read. Secrets
# that are in the file already are kept, so it is safe to repeat. install.sh runs it.
#
#   configure.sh [--rotate-admin-password] <env file>
#
# Prints a new admin password to standard output, once: only its bcrypt hash is stored. Prints nothing
# there otherwise. Settings come from the environment, then from the file, then from the defaults here:
#
#   YOKE_PUBLIC_HOST                 required the first time: the host name in people's browsers
#   YOKE_PORTS_HOST                  ports-<YOKE_PUBLIC_HOST>; every name below it has to lead here as well
#   YOKE_IMAGE_TAG                   required the first time: the tag of the images
#   YOKE_ADMIN_EMAIL                 admin@example.test
#   YOKE_ORGANIZATION                main; only the first installation uses it
#   YOKE_ENABLED_HARNESSES           claude-code,codex,antigravity
#   YOKE_ALLOW_STORED_SUBSCRIPTIONS  false (decision 0008)
#   YOKE_TLS                         acme; `internal` makes certificates that nobody trusts
#   YOKE_ACME_CA                     the production directory of Let's Encrypt
#   YOKE_MEMBER_EMAILS               none; more people who sign in with a password, separated by commas
#   YOKE_GOOGLE_CLIENT_ID            none; turns on sign-in with Google (docs/development/hosted.md)
#   YOKE_GOOGLE_CLIENT_SECRET        required with the client ID; a secret
#   YOKE_GOOGLE_DOMAINS              none: every Google account; else Workspace domains, separated by commas
#
# Needs openssl and htpasswd.
set -eu
umask 077

fail() {
  echo "configure.sh: $1" >&2
  exit 1
}

rotate=no
if [ "${1:-}" = --rotate-admin-password ]; then
  rotate=yes
  shift
fi
[ $# -eq 1 ] || fail 'usage: configure.sh [--rotate-admin-password] <env file>'
file=$1
for tool in openssl htpasswd; do
  command -v "$tool" >/dev/null || fail "$tool is missing"
done

# Everything is written to a copy that replaces the file in one step at the end.
new=$(mktemp "$file.XXXXXX")
trap 'rm -f "$new"' EXIT
if [ -e "$file" ]; then cat "$file" >"$new"; fi

stored() { sed -n "s/^$1=//p" "$new"; }

# Values never become arguments of a program, where other users could see them; printf is a builtin.
store() {
  rest=$(grep -v "^$1=" "$new" || true)
  printf '%s\n%s=%s\n' "$rest" "$1" "$2" | sed '/^$/d' >"$new"
}

# setting <name> <value from the environment> <default> <extended pattern>
setting() {
  value=${2:-$(stored "$1")}
  value=${value:-$3}
  [ -n "$value" ] || fail "$1 is required"
  # One line, and nothing that Compose or a URL would read as something else.
  if [ "$(printf '%s\n' "$value" | wc -l)" -ne 1 ] || ! printf '%s\n' "$value" | grep -Eq "^($4)\$"; then
    fail "$1 is not valid: $value"
  fi
  store "$1" "$value"
}

secret() {
  if [ -z "$(stored "$1")" ]; then store "$1" "$2"; fi
}
random() { openssl rand -hex "$1"; }

label='[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?'
host=$(stored YOKE_PUBLIC_HOST)
# The one that was derived follows a new host name. One that somebody chose stays.
ports=$(stored YOKE_PORTS_HOST)
if [ "$ports" = "ports-$host" ]; then ports=; fi
setting YOKE_PUBLIC_HOST "${YOKE_PUBLIC_HOST:-}" '' "$label(\\.$label)*"
setting YOKE_PORTS_HOST "${YOKE_PORTS_HOST:-${ports:-ports-$(stored YOKE_PUBLIC_HOST)}}" '' "$label(\\.$label)*"
setting YOKE_IMAGE_TAG "${YOKE_IMAGE_TAG:-}" '' '[a-z0-9][a-z0-9._-]{0,63}'
setting YOKE_ADMIN_EMAIL "${YOKE_ADMIN_EMAIL:-}" admin@example.test '[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z0-9-]+'
setting YOKE_ORGANIZATION "${YOKE_ORGANIZATION:-}" main "$label"
setting YOKE_ENABLED_HARNESSES "${YOKE_ENABLED_HARNESSES:-}" claude-code,codex,antigravity '[a-z-]+(,[a-z-]+)*'
setting YOKE_ALLOW_STORED_SUBSCRIPTIONS "${YOKE_ALLOW_STORED_SUBSCRIPTIONS:-}" false 'true|false'
setting YOKE_TLS "${YOKE_TLS:-}" acme 'acme|internal'
setting YOKE_ACME_CA "${YOKE_ACME_CA:-}" https://acme-v02.api.letsencrypt.org/directory 'https://[A-Za-z0-9./_-]+'
# Optional. They share the administrator's password unless YOKE_MEMBER_PASSWORD_HASH is in the file.
members=${YOKE_MEMBER_EMAILS:-$(stored YOKE_MEMBER_EMAILS)}
if [ -n "$members" ]; then
  email='[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z0-9-]+'
  setting YOKE_MEMBER_EMAILS "$members" '' "$email(,$email)*"
fi

# Optional: sign-in with Google. A client ID alone would stop the identity provider, so the secret is required with it.
google_id=${YOKE_GOOGLE_CLIENT_ID:-$(stored YOKE_GOOGLE_CLIENT_ID)}
if [ -n "$google_id" ]; then
  google_secret=${YOKE_GOOGLE_CLIENT_SECRET:-$(stored YOKE_GOOGLE_CLIENT_SECRET)}
  [ -n "$google_secret" ] || fail 'YOKE_GOOGLE_CLIENT_SECRET is required with YOKE_GOOGLE_CLIENT_ID'
  # The value of a secret is not repeated in a message.
  if [ "$(printf '%s\n' "$google_secret" | wc -l)" -ne 1 ] || ! printf '%s\n' "$google_secret" | grep -Eq '^[A-Za-z0-9._~-]+$'; then
    fail 'YOKE_GOOGLE_CLIENT_SECRET is not valid'
  fi
  google_domains=${YOKE_GOOGLE_DOMAINS:-$(stored YOKE_GOOGLE_DOMAINS)}
  domain="$label(\\.$label)+"
  if [ -n "$google_domains" ]; then setting YOKE_GOOGLE_DOMAINS "$google_domains" '' "$domain(,$domain)*"; fi
  setting YOKE_GOOGLE_CLIENT_ID "$google_id" '' '[A-Za-z0-9._-]+'
  store YOKE_GOOGLE_CLIENT_SECRET "$google_secret"
fi

secret YOKE_POSTGRES_PASSWORD "$(random 24)"
secret YOKE_APP_DB_PASSWORD "$(random 24)"
# Losing this one loses every stored credential.
secret YOKE_SECRETS_KEK "k1:$(openssl rand -base64 32)"
secret YOKE_SESSION_SECRET "$(random 32)"
secret YOKE_OIDC_CLIENT_SECRET "$(random 24)"
secret YOKE_METRICS_TOKEN "$(random 24)"
# With which the api calls the sign-in service.
secret YOKE_SIGN_IN_TOKEN "$(random 24)"
# Marks this installation's machines at the providers. A new one would leave the old machines behind.
secret YOKE_PLATFORM_ID "hosted-$(random 4)"

password=
if [ "$rotate" = yes ] || [ -z "$(stored YOKE_ADMIN_PASSWORD_HASH)" ]; then
  password=$(random 16)
  hash=$(printf '%s\n' "$password" | htpasswd -niBC 12 admin | sed -n 's/^admin://p')
  [ -n "$hash" ] || fail 'htpasswd made no hash'
  store YOKE_ADMIN_PASSWORD_HASH "$(printf '%s' "$hash" | openssl base64 -A)"
fi

mv "$new" "$file"
trap - EXIT
if [ -n "$password" ]; then printf '%s\n' "$password"; fi
