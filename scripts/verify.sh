#!/bin/sh
# Shows that the product works, or that one feature of it does: starts the offline stack in a project of its own,
# drives the web app in Chromium like a person, and keeps a picture of every page that it reached.
#
#   scripts/verify.sh                       signs in, starts a session, answers an approval, reloads, ends it
#   scripts/verify.sh connectors secrets    the steps of docs/development/feature-map.md instead
#
# YOKE_VERIFY_PICTURES names the directory for the evidence; a new one is made otherwise. Needs Podman or Docker
# (YOKE_CONTAINER_ENGINE) and no account. Publishes no port, and removes what it started.
set -eu
cd "$(dirname "$0")/.."
evidence=${YOKE_VERIFY_PICTURES:-$(mktemp -d)}
mkdir -p "$evidence"
evidence=$(cd "$evidence" && pwd)
[ $# -gt 0 ] || set -- first-seconds chat

export YOKE_E2E_PROJECT="${YOKE_E2E_PROJECT:-yoke-verify-$$}" YOKE_IMAGE_TAG="${YOKE_IMAGE_TAG:-verify}"
code=0
# Not through a pipe, which would hide that it failed.
e2e/run.sh --browser "$evidence" "$@" >"$evidence/verify.log" 2>&1 || code=$?

echo "steps:    $*"
echo "commit:   $(git rev-parse --short HEAD 2>/dev/null || echo unknown)$(git diff --quiet HEAD 2>/dev/null || echo ', with changes that are not committed')"
echo "seen:"
grep -a '^ok: ' "$evidence/verify.log" || echo "  nothing"
echo "pictures: $(find "$evidence" -name '*.png' | wc -l | tr -d ' ') in $evidence"
if [ "$code" -ne 0 ]; then
  echo "== the end of verify.log"
  tail -n 40 "$evidence/verify.log"
  echo "result:   FAILED ($code)"
  exit "$code"
fi
echo "result:   passed"
