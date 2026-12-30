#!/bin/sh
# Runs commands at the same time, prints what each said once it ends, and fails if one of them failed:
#   scripts/ci/together.sh 'pnpm format:check' 'pnpm typecheck'
set -u
work=$(mktemp -d)
number=0
for command in "$@"; do
  number=$((number + 1))
  (
    started=$(date +%s)
    sh -c "$command" >"$work/$number.log" 2>&1
    code=$?
    # In one piece, so that the output of two that end together does not mix.
    printf '\n$ %s\n%s\n(%s after %s s)\n' "$command" "$(cat "$work/$number.log")" "exit $code" "$(($(date +%s) - started))"
    [ "$code" -eq 0 ] || touch "$work/failed"
  ) &
done
wait
code=0
[ ! -e "$work/failed" ] || code=1
rm -rf "$work"
exit "$code"
