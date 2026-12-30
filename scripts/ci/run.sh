#!/bin/sh
# Runs one check of the plan that scripts/ci/plan.mjs made, the same way in GitHub Actions and on a computer.
#
#   scripts/ci/run.sh <check> [arguments of the plan]
#
#   static, unit, integration, build   the arguments are a command that runs in the development image
#   e2e, browser, demo                 the arguments choose scenarios, steps or pages; none means all
#   gallery, hosted                    no arguments
#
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
  integration) $engine compose run --rm -T --build gate sh -c "$arguments" ;;
  # Word splitting is wanted below: names have no spaces.
  e2e) e2e/run.sh $arguments ;;
  browser) e2e/run.sh --browser "$pictures" $arguments ;;
  demo)
    files='-f compose.yaml -f deploy/compose/no-ports.yaml -f deploy/compose/demo-built.yaml'
    $engine compose $files --profile visual build web-demo visual-app
    # Without phones in the dark: their layout is that of the light ones, and their colours those of a desktop.
    visual -e 'VISUAL_ONLY=light,dark desktop' visual-app sh -c "node app.mjs $arguments; code=\$?; tar -cC /tmp/app .; exit \$code"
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
