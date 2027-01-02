#!/bin/sh
# Runs one check of the plan that scripts/ci/plan.mjs made, the same way in GitHub Actions and on a computer.
#
#   scripts/ci/run.sh <check> [arguments of the plan] [part, such as 2/3; only of demo]
#
#   static, unit, integration, build   the arguments are a command that runs in the development image
#   e2e, browser, demo                 the arguments choose scenarios, steps or pages; none means all
#   gallery, clis, hosted              no arguments
#
# YOKE_BASE_COMMIT, for integration: the commit whose migrations the upgrade test starts from.
# YOKE_CLIS_CACHE, for clis: a directory that keeps the image with the programs of the vendors.
# Pictures go to $YOKE_CI_PICTURES if that is set. YOKE_CONTAINER_ENGINE is podman (default) or docker.
set -eu
cd "$(dirname "$0")/../.."
check=$1
arguments=${2:-}
engine=${YOKE_CONTAINER_ENGINE:-podman}
pictures=${YOKE_CI_PICTURES:-$(mktemp -d)}
mkdir -p "$pictures"

files=
# A pipe into tar would hide that a check failed.
visual() {
  archive=$(mktemp)
  code=0
  $engine compose $files --profile visual run --rm -T "$@" >"$archive" || code=$?
  tar -xC "$pictures" -f "$archive" || true
  rm -f "$archive"
  return "$code"
}

case $check in
  # These need no database and no other service.
  static | unit | build) $engine compose run --rm -T --build --no-deps gate sh -c "$arguments" ;;
  integration)
    set --
    if [ -n "${YOKE_BASE_COMMIT:-}" ]; then
      base=$(mktemp -d)
      # A checkout of CI has one commit only.
      git cat-file -e "$YOKE_BASE_COMMIT^{commit}" 2>/dev/null || git fetch --quiet --depth=1 origin "$YOKE_BASE_COMMIT"
      git archive -o "$base/base.tar" "$YOKE_BASE_COMMIT" packages/db/migrations
      tar -xf "$base/base.tar" -C "$base"
      chmod -R a+rX "$base"
      set -- -v "$base/packages/db/migrations:/base-migrations:ro,z" -e YOKE_BASE_MIGRATIONS=/base-migrations
    fi
    $engine compose run --rm -T --build "$@" gate sh -c "$arguments"
    ;;
  clis)
    if [ -n "${YOKE_CLIS_CACHE:-}" ]; then
      export YOKE_CLIS_IMAGE=localhost/yoke-plane-clis:ci
      if [ -e "$YOKE_CLIS_CACHE/clis.tar" ]; then
        $engine load -q -i "$YOKE_CLIS_CACHE/clis.tar"
      else
        $engine build -q --target clis -t "$YOKE_CLIS_IMAGE" -f deploy/containers/Containerfile.harness-live .
        mkdir -p "$YOKE_CLIS_CACHE"
        $engine save -o "$YOKE_CLIS_CACHE/clis.tar" "$YOKE_CLIS_IMAGE"
      fi
    fi
    $engine compose run --rm -T --build clis
    ;;
  # Word splitting is wanted below: names have no spaces.
  e2e) e2e/run.sh $arguments ;;
  browser) e2e/run.sh --browser "$pictures" $arguments ;;
  demo)
    files='-f compose.yaml -f deploy/compose/no-ports.yaml -f deploy/compose/demo-built.yaml'
    $engine compose $files --profile visual build web-demo visual-app
    visual -e "VISUAL_AT_ONCE=$(getconf _NPROCESSORS_ONLN)" -e "VISUAL_PART=${3:-}" visual-app sh -c "node app.mjs $arguments; code=\$?; tar -cC /tmp/app .; exit \$code"
    ;;
  gallery)
    $engine compose build migrate visual
    visual visual
    ;;
  hosted) e2e/hosted.sh "$pictures" ;;
  *)
    echo "unknown check: $check" >&2
    exit 2
    ;;
esac
