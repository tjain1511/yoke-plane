#!/bin/sh
# The browser of a desktop for real: the product's installer, runtime, browser and controller on a fresh
# Debian or Ubuntu, with a small site on the same machine. Downloads about 400 MB, so CI does not run it.
#
#   e2e/desktop-browser.sh [debian|ubuntu] [firefox]
#
#   firefox              as on a machine that has our Firefox from before
#   YOKE_PRODUCT_IMAGE   where the packages come from, default localhost/yoke-plane-product:dev
set -eu
cd "$(dirname "$0")/.."
case ${1:-debian} in
  debian) image=docker.io/library/debian:13 ;;
  ubuntu) image=docker.io/library/ubuntu:26.04 ;;
  *) echo "unknown system: $1" >&2; exit 2 ;;
esac
product=${YOKE_PRODUCT_IMAGE:-localhost/yoke-plane-product:dev}
# The packages of the product image are for another C library, except those that are only JavaScript.
set -- "${2:-}"
sources=
for directory in apps/runtime packages/contracts packages/domain packages/testing packages/compute-adapters packages/harness-adapters; do
  sources="$sources -v $PWD/$directory/src:/workspace/$directory/src:ro"
done
# Word splitting is wanted: no part has a space in it.
# shellcheck disable=SC2086
exec podman run --rm --name "yoke-browser-check-$$" --memory 1900m -e KEPT="$1" \
  --mount "type=image,source=$product,destination=/product" \
  --mount type=image,source=docker.io/library/node:22.24.0-trixie-slim,destination=/node \
  -v "$PWD/e2e/src:/workspace/e2e/src:ro" $sources "$image" sh -euc '
    for part in node_modules package.json apps/runtime packages e2e; do
      [ -e "/product/workspace/$part" ] || continue
      if [ -d "/product/workspace/$part" ]; then
        mkdir -p "/workspace/$part"
        (cd "/product/workspace/$part" && tar -cf - --exclude=./src --exclude=./*/src .) | tar -xf - -C "/workspace/$part"
      else cp "/product/workspace/$part" "/workspace/$part"
      fi
    done
    useradd -m yoke
    cd /workspace/e2e
    exec /node/usr/local/bin/node src/desktop/real-browser.ts'
