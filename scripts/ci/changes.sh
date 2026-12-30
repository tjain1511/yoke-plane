#!/bin/sh
# Prints the plan for the difference between two commits: changes.sh <base> <head> [options of plan.mjs]
# Counts how many feature branches were merged in between. Merges of what the base already has do not count.
set -eu
base=$1 head=$2
shift 2
branches=0
for merge in $(git rev-list --first-parent --merges "$base..$head"); do
  if ! git merge-base --is-ancestor "$merge^2" "$base"; then branches=$((branches + 1)); fi
done
git diff --name-status --no-renames "$base" "$head" |
  node "$(dirname "$0")/plan.mjs" --branches "$branches" "$@"
