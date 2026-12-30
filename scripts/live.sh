#!/bin/sh
# Billable. Runs the live tests of one provider, or of all: scripts/live.sh [daytona|ec2|railway]
# Values come from .env.live, or from the file in YOKE_LIVE_ENV_FILE. For AWS the file only names a
# profile: its credentials are taken from the AWS CLI of this computer into this process, and passed to
# the container by name. Nothing is written to disk, and ~/.aws is never mounted.
set -eu
cd "$(dirname "$0")/.."
env_file=${YOKE_LIVE_ENV_FILE:-.env.live}
provider=${1:-}
case $provider in '' | daytona | ec2 | railway) ;; *) echo "unknown provider: $provider" >&2; exit 2 ;; esac
[ -r "$env_file" ] || { echo "cannot read $env_file" >&2; exit 1; }

# AWS refuses requests from a clock that is wrong, also those that clean up.
sh scripts/sync-clock.sh
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
if [ "$provider" = ec2 ] || [ -z "$provider" ]; then
  profile=$(sed -n 's/^AWS_PROFILE=//p' "$env_file")
  [ -n "$profile" ] || { echo "AWS_PROFILE is not set in $env_file" >&2; exit 1; }
  credentials=$(aws configure export-credentials --profile "$profile" --format env)
  eval "$credentials"
  unset credentials
fi
exec podman compose --env-file "$env_file" run --rm --build live \
  vitest run --config vitest.live.config.ts "packages/compute-adapters/src/$provider"
