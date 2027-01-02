#!/bin/sh
# Prints the tier that a change gets: judge.sh <base> <head> <newest commit of the base branch> <auto|affected|full>
#
# A change could make its own checks smaller by changing what chooses them. So the base branch's copy of the plan
# and the map is asked too, about the same files, and `full` of either wins. Whatever goes wrong with that copy
# means `full` as well. The workspaces are those of the change.
set -eu
base=$1 head=$2 tip=$3 tier=$4
root=$(git rev-parse --show-toplevel)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# Without links in it, because the script compares its own path.
work=$(cd "$work" && pwd -P)

git -C "$root" archive -o "$work/judge.tar" "$tip" scripts/ci
mkdir "$work/judge"
tar -xf "$work/judge.tar" -C "$work/judge"
for folder in apps packages e2e; do ln -s "$root/$folder" "$work/judge/$folder"; done

said=$(cd "$root" && "$work/judge/scripts/ci/changes.sh" "$base" "$head" --tier "$tier" --format github) || said=
case $said in
  'tier=affected'*) echo "$tier" ;;
  *) echo full ;;
esac
