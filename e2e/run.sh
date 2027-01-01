#!/bin/sh
# The end-to-end walk-through: builds the image, starts a stack of its own with short timers and
# without host ports, runs the tests in it, and removes it again. Needs Podman and Compose only.
#
#   YOKE_E2E_PROJECT  Compose project name, default yoke-e2e. It is deleted with its database.
#   YOKE_IMAGE_TAG    tag of the image, default e2e
#   YOKE_CONTAINER_ENGINE  podman (default) or docker
#
# Arguments go to Vitest: `e2e/run.sh approvals` runs the matching files.
#
# `e2e/run.sh --browser [directory]` drives the web app in Chromium instead (e2e/gallery/walk-through.mjs)
# and puts its pictures into the directory, if one is given. Names of its parts after the directory run only
# those: `e2e/run.sh --browser pictures connectors costs`.
#
# `e2e/run.sh --live-harness [directory]` runs real Claude Code, and Codex if it is signed in, through the
# whole product on this machine: the tests in e2e/src/harness, then e2e/gallery/harness.mjs. It uses the
# plans of your own logins, a few short turns. Needs YOKE_LIVE_ENV_FILE, the path of a file like
# .env.live with YOKE_LIVE_BUDGET_USD and CLAUDE_CODE_OAUTH_TOKEN. To save plan usage while working on a
# part, YOKE_LIVE_ONLY runs only the test files it matches, and no browser.
# YOKE_LIVE_APPROVAL_WAITS lists for how many seconds questions of the gateway stay open, default 5.
set -eu
browser=no
harness=no
pictures=
steps=
if [ "${1:-}" = --browser ] || [ "${1:-}" = --live-harness ]; then
  if [ "$1" = --browser ]; then browser=yes; else harness=yes; fi
  # Made absolute before changing the directory.
  if [ -n "${2:-}" ]; then pictures=$(cd "$2" && pwd); fi
  if [ $# -gt 2 ]; then shift 2; steps=$*; fi
fi
cd "$(dirname "$0")/.."

engine=${YOKE_CONTAINER_ENGINE:-podman}
project=${YOKE_E2E_PROJECT:-yoke-e2e}
export YOKE_IMAGE_TAG="${YOKE_IMAGE_TAG:-e2e}"
# New for every run, so a match in the logs is certainly from this one.
YOKE_E2E_SECRET="synthetic-secret-$(date +%s)-$$"
export YOKE_E2E_SECRET

if [ "$project" = yoke-plane ]; then
  echo "refusing to run in the development project, because its database would be deleted" >&2
  exit 2
fi

if [ "$harness" = yes ]; then
  : "${YOKE_LIVE_ENV_FILE:?names the file with the logins, for example .env.live}"
  for name in YOKE_LIVE_BUDGET_USD CLAUDE_CODE_OAUTH_TOKEN; do
    if ! grep -q "^$name=." "$YOKE_LIVE_ENV_FILE"; then
      echo "refusing to run: $name is not set in $YOKE_LIVE_ENV_FILE" >&2
      exit 2
    fi
  done
fi

compose() {
  if [ "$harness" = yes ]; then
    set -- -f deploy/compose/e2e-browser.yaml -f deploy/compose/harness-local.yaml \
      -f deploy/compose/e2e-harness.yaml "$@"
    $engine compose --env-file "$YOKE_LIVE_ENV_FILE" -p "$project" -f compose.yaml \
      -f deploy/compose/no-ports.yaml -f deploy/compose/e2e.yaml "$@"
    return
  fi
  if [ "$browser" = yes ]; then set -- -f deploy/compose/e2e-browser.yaml "$@"; fi
  $engine compose -p "$project" -f compose.yaml -f deploy/compose/no-ports.yaml -f deploy/compose/e2e.yaml "$@"
}

remove() {
  compose --profile e2e down --timeout 5 >/dev/null 2>&1 || return 1
  # By name, because `down -v` would also delete volumes that this stack does not use.
  for volume in postgres-data machines; do
    if $engine volume inspect "${project}_$volume" >/dev/null 2>&1; then $engine volume rm "${project}_$volume" >/dev/null; fi
  done
}

logs=$(mktemp)
archive=$(mktemp)
finish() {
  code=$?
  trap - EXIT
  rm -f "$logs" "$archive"
  if ! remove; then
    echo "could not remove the project $project" >&2
    code=1
  fi
  exit "$code"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# What an aborted run may have left.
remove

echo "== building and starting $project"
if [ "$browser" = yes ] || [ "$harness" = yes ]; then
  compose --profile e2e build --quiet migrate browser
else
  compose build --quiet migrate
fi
# After it, because the image of the machines is built on the one of the product.
compose build --quiet worker
compose up -d web worker gateway idp seed

echo "== running the tests"
tests=passed
# The service waits for the health of everything it depends on.
only=${YOKE_LIVE_ONLY:-}
if [ "$harness" = yes ]; then
  compose run --rm -T e2e vitest run --config vitest.harness.config.ts ${only:+"$only"} || tests=FAILED
fi
if [ "$browser" = yes ] || { [ "$harness" = yes ] && [ "$tests" = passed ] && [ -z "$only" ]; }; then
  compose run --rm -T -e "WALK_STEPS=$steps" browser >"$archive" || tests=FAILED
  if [ -n "$pictures" ]; then tar -xf "$archive" -C "$pictures"; fi
elif [ "$harness" = no ]; then
  compose run --rm -T e2e vitest run "$@" || tests=FAILED
fi

echo "== searching the logs for the secret"
compose --profile e2e logs --no-color api worker gateway web postgres idp harness-sign-in >"$logs" 2>&1
lines=$(wc -l <"$logs" | tr -d ' ')
matches=$(grep -cF "$YOKE_E2E_SECRET" "$logs" || true)
# The address of the gateway that a CLI gets has a token in it.
tokens=$(grep -cE '[?&]token=[A-Za-z0-9_-]{20}' "$logs" || true)
# Without this line the search would prove nothing.
if grep -q 'runtime connected' "$logs" && [ "$matches" -eq 0 ] && [ "$tokens" -eq 0 ]; then secret=passed; else secret=FAILED; fi

if [ "$harness" = yes ]; then
  echo "== searching the logs for the logins, and the worker for processes that were left"
  # The values stay inside the container.
  compose run --rm -T --no-deps e2e tsx src/harness/count-logins.ts <"$logs" || secret=FAILED
  processes=$(compose exec -T worker ps -o pid,ppid,stat,args) || processes=
  left=$(echo "$processes" | grep -cE 'claude|codex|runtime/src' || true)
  echo "$left processes of sessions are left"
  echo "$processes" | grep -E 'claude|codex|runtime/src' | cut -c1-200 || true
  # Without the worker itself in the list, the count would prove nothing.
  if [ "$left" -ne 0 ] || ! echo "$processes" | grep -q 'src/main.ts'; then tests=FAILED; fi
fi

if [ "$tests" = FAILED ]; then
  echo "== warnings and errors of api, worker and gateway"
  # Levels of pino: 40 is a warning.
  compose logs --no-color api worker gateway 2>&1 | grep -E '"level":(40|50|60)' | tail -n 60 || true
fi

echo "== summary"
echo "tests:  $tests"
echo "secret: $secret ($matches matches, and $tokens addresses with a token, in $lines log lines)"
[ "$tests" = passed ] && [ "$secret" = passed ]
