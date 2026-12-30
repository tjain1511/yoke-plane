#!/bin/sh
# Makes every derived brand file from assets/brand/source. Needs Podman and the two images that
# `podman compose --profile visual build web-demo visual-app` builds; YOKE_IMAGE_TAG names their tag.
set -eu
cd "$(dirname "$0")/../.."
tag=${YOKE_IMAGE_TAG:-dev}

run() {
  podman run --rm --network none --user 0 -v "$PWD":/repo:z -w /repo "$@"
}
# The formatter comes from the image, because the repository has no node_modules on the host.
run -v "$PWD/scripts/brand":/workspace/scripts/brand:ro,z -e BRAND_ROOT=/repo \
  "localhost/yoke-plane-product:$tag" node /workspace/scripts/brand/generate.mjs
run -e NODE_PATH=/visual/node_modules "localhost/yoke-plane-visual:$tag" node scripts/brand/rasterise.mjs
# The machine of Podman on macOS may leave new files readable by their owner only.
chmod 644 assets/brand/*.svg apps/web/public/* apps/web/index.html packages/ui/src/brand/artwork.tsx deploy/dex/theme/*
