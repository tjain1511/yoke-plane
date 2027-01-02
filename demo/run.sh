#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
project="yoke-video-$$"
compose_video() {
  podman compose -p "$project" -f compose.yaml -f deploy/compose/no-ports.yaml \
    -f demo/compose.yaml --profile demo "$@"
}
trap 'compose_video down' EXIT
if ! podman image exists "localhost/yoke-plane-product:${YOKE_IMAGE_TAG:-dev}"; then
  compose_video build web-demo
fi
compose_video build video
compose_video up --exit-code-from video video
mkdir -p demo/dist demo/public
compose_video cp video:/demo/dist/sessions.mp4 demo/dist/sessions.mp4
compose_video cp video:/demo/public/sessions.png demo/public/sessions.png
