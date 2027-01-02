#!/bin/sh
# Runs what a change needs on this computer, in containers: format, lint, types, the tests that the change
# reaches, and the build. Scenarios, browser checks and the hosted stack are only named; CI runs them.
#
#   scripts/check-affected.sh [base, default develop]
#
# Compares the working tree, without untracked files, with where the branch left the base. It has a Compose
# project of its own without host ports, so it can run next to others. Needs git, and Podman or Docker.
set -eu
cd "$(dirname "$0")/.."
engine=${YOKE_CONTAINER_ENGINE:-podman}
base=$(git merge-base "${1:-develop}" HEAD)
work=$(mktemp -d)
export COMPOSE_PROJECT_NAME="yoke-affected-$$" COMPOSE_FILE=compose.yaml:deploy/compose/no-ports.yaml
export YOKE_IMAGE_TAG="${YOKE_IMAGE_TAG:-affected}"
finish() {
  code=$?
  trap - EXIT
  # Only what this project made. Its database has nothing but test data.
  $engine compose --profile gate down -v --timeout 5 >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$code"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

git diff --name-status --no-renames "$base" >"$work/changes"
plan() {
  $engine run --rm -i -v "$PWD:/repo:ro,z" -w /repo docker.io/library/node:22.24.0-alpine3.25 \
    node scripts/ci/plan.mjs --format "$1" <"$work/changes"
}
$engine run --rm -v "$PWD:/repo:ro,z" -w /repo docker.io/library/node:22.24.0-alpine3.25 \
  node --test --test-reporter=dot "scripts/ci/*.test.mjs"
plan text
plan github >"$work/plan"

failed=
for check in static unit integration build; do
  grep -qx "$check=true" "$work/plan" || continue
  echo "== $check"
  started=$(date +%s)
  if scripts/ci/run.sh "$check" "$(sed -n "s/^${check}_args=//p" "$work/plan")" >"$work/log" 2>&1; then
    grep -E '^ *(Tests|Test Files) ' "$work/log" || true
    echo "passed in $(($(date +%s) - started)) s"
  else
    tail -n 80 "$work/log"
    echo "FAILED after $(($(date +%s) - started)) s"
    failed="$failed $check"
  fi
done
for check in e2e browser demo gallery hosted; do
  if grep -qx "$check=true" "$work/plan"; then
    echo "not run here: $check $(sed -n "s/^${check}_args=//p" "$work/plan")"
  fi
done
if [ -n "$failed" ]; then
  echo "FAILED:$failed" >&2
  exit 1
fi
