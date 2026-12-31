#!/bin/sh
# Checks the hosted stack (deploy/compose/hosted.yaml) offline, in a project of its own: production
# images behind Caddy with certificates of its own authority, a password from configure.sh, no host ports.
# Needs Podman and Compose, and openssl and htpasswd for configure.sh.
#
#   e2e/hosted.sh [directory for pictures]
#
#   YOKE_HOSTED_PROJECT  Compose project name, default yoke-hosted-e2e. It is deleted with its volumes.
#   YOKE_IMAGE_TAG       tag of the images, default hosted-e2e. They are kept.
#   YOKE_CONTAINER_ENGINE  podman (default) or docker
set -eu
pictures=
if [ -n "${1:-}" ]; then pictures=$(cd "$1" && pwd); fi
cd "$(dirname "$0")/.."

engine=${YOKE_CONTAINER_ENGINE:-podman}
project=${YOKE_HOSTED_PROJECT:-yoke-hosted-e2e}
case $project in
  yoke-plane | yoke-hosted)
    echo "refusing to run in $project, because its volumes would be deleted" >&2
    exit 2
    ;;
esac
# The optional settings of sign-in, which the stack below does not use: a wrong one stops every sign-in.
sh deploy/hosted/configure.test.sh
sh deploy/hosted/wait-for-machines.test.sh
YOKE_CONTAINER_ENGINE=$engine sh deploy/hosted/dex.test.sh

work=$(mktemp -d)
password=$(
  YOKE_PUBLIC_HOST=yoke.test YOKE_TLS=internal YOKE_IMAGE_TAG="${YOKE_IMAGE_TAG:-hosted-e2e}" \
    sh deploy/hosted/configure.sh "$work/hosted.env"
)
# The caller's variables would win over the file.
unset YOKE_IMAGE_TAG

base="$engine compose -p $project --env-file $work/hosted.env -f deploy/compose/hosted.yaml -f deploy/compose/hosted-test.yaml"
# Word splitting is wanted: no part has a space in it.
hosted() { $base "$@"; }
testing() { $base -f deploy/compose/hosted-fake.yaml "$@"; }
# Chromium gives up requests while the network of a container that just started is still changing.
start_browser() {
  hosted up -d browser
  sleep 5
}
step() { printf '%s\n' "$password" | hosted exec -T browser node hosted.mjs "$@"; }

finish() {
  code=$?
  trap - EXIT
  if [ -n "$pictures" ]; then hosted cp browser:/tmp/walk-through/. "$pictures" || true; fi
  if [ "$code" -ne 0 ]; then testing logs --no-color --tail 40 proxy api worker setup || true; fi
  testing down -v --timeout 5 >/dev/null 2>&1 || echo "could not remove the project $project" >&2
  rm -rf "$work"
  exit "$code"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

echo "== building"
# With the engine itself, as podman-compose does on a server: one cache for all of them.
tag=$(sed -n 's/^YOKE_IMAGE_TAG=//p' "$work/hosted.env")
for app in proxy idp db web gateway sign-in worker api; do
  $engine build -q -f deploy/containers/Containerfile.prod --build-arg "APP=$app" -t "localhost/yoke-hosted-$app:$tag" . >/dev/null
done
$engine build -q -f e2e/gallery/Containerfile -t "localhost/yoke-plane-visual:$tag" e2e/gallery >/dev/null

echo "== as it is installed"
hosted up -d --wait proxy idp web gateway sign-in worker api
start_browser
step outside
step sign-in

echo "== started again"
hosted down
hosted up -d --wait proxy idp web gateway sign-in worker api
# The browser went away with its cookie, so this also shows that the password still works.
start_browser
step sign-in
hosted restart --timeout 20 postgres idp api worker gateway web proxy
hosted up -d --wait proxy idp web gateway sign-in worker api
step signed-in

echo "== the vendor's own sign-in"
# As far as the address that a person would open. Nobody signs in, and nothing is sent to the vendor.
hosted exec -T api node --input-type=module -e '
  const id = crypto.randomUUID();
  const ask = async (method, body) => {
    const response = await fetch(`${process.env.YOKE_SIGN_IN_URL}/sign-ins/${id}`, {
      method,
      headers: {
        authorization: `Bearer ${process.env.YOKE_SIGN_IN_TOKEN}`,
        ...(body && { "content-type": "application/json" }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    return { status: response.status, text: await response.text() };
  };
  const { status, text } = await ask("PUT", { harness: "antigravity" });
  const ended = await ask("DELETE");
  if (status !== 200 || !text.includes("https://accounts.google.com/")) throw new Error(text);
  if (ended.status !== 204) throw new Error(ended.text);
'
if hosted exec -T gateway wget -q -T 5 -O /dev/null http://sign-in:8082/healthz 2>/dev/null; then
  echo 'the sign-in service is reachable from another service' >&2
  exit 1
fi

echo "== with the fake harness and the local provider"
# With Compose, whose builds share a cache with those of the development stack.
YOKE_IMAGE_TAG=$tag $engine compose -p "$project" -f compose.yaml build --quiet migrate
testing up -d --wait worker api
step session
testing restart api proxy
testing up -d --wait worker api proxy
step signed-in Hosted

echo "== searching the logs for secrets"
testing logs --no-color >"$work/logs" 2>&1
grep -q 'runtime connected' "$work/logs"
{
  printf '%s\n' "$password"
  sed -nE 's/^YOKE_(POSTGRES_PASSWORD|APP_DB_PASSWORD|SECRETS_KEK|SESSION_SECRET|OIDC_CLIENT_SECRET|METRICS_TOKEN|SIGN_IN_TOKEN|ADMIN_PASSWORD_HASH)=//p' "$work/hosted.env"
} >"$work/secrets"
if grep -qF -f "$work/secrets" "$work/logs" || grep -qE '[?&](token|ticket|code)=[A-Za-z0-9_-]{20}' "$work/logs"; then
  echo 'a secret is in the logs' >&2
  exit 1
fi
echo "none in $(wc -l <"$work/logs" | tr -d ' ') lines"
echo "== passed"
