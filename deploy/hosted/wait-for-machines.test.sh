#!/bin/sh
# Checks wait-for-machines.sh with a stand-in for yoke-hosted.
#
#   sh deploy/hosted/wait-for-machines.test.sh
set -eu
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fail() {
  echo "wait-for-machines.test.sh: $1" >&2
  cat "$work/out" >&2
  exit 1
}
# Each call takes one line of $work/answers. Without one the database does not answer.
cat >"$work/yoke-hosted" <<'STAND_IN'
#!/bin/sh
echo "$*" >>"$WORK/calls"
answer=$(head -n 1 "$WORK/answers")
sed -i.old 1d "$WORK/answers"
[ -n "$answer" ] || exit 1
echo "$answer"
STAND_IN
chmod +x "$work/yoke-hosted"
# wait_for <seconds> [answer …]
wait_for() {
  seconds=$1
  shift
  : >"$work/calls"
  printf '%s\n' "$@" >"$work/answers"
  WORK=$work PATH="$work:$PATH" YOKE_WAIT_STEP_SECONDS=1 sh wait-for-machines.sh "$seconds" >"$work/out" 2>&1 ||
    fail 'it failed, which would stop the upgrade'
}
calls() { wc -l <"$work/calls" | tr -d ' '; }

wait_for 30 0
[ "$(calls)" = 1 ] && [ ! -s "$work/out" ] || fail 'it did not go on at once without such machines'
grep -q '^exec -T postgres psql .*session_vms' "$work/calls" || fail 'it asked something else'

wait_for 30 2 1 0
[ "$(calls)" = 3 ] || fail 'it did not wait until the last machine had started'
grep -q 'machines are starting: 2' "$work/out" || fail 'it did not say why it waits'
if grep -q 'going on' "$work/out"; then fail 'it warned although every machine had started'; fi

wait_for 1 1 1 1 1 1 1
grep -q 'going on while machines are starting: 1' "$work/out" || fail 'it did not warn at the limit'

wait_for 30 ''
[ "$(calls)" = 1 ] && grep -q 'could not ask' "$work/out" || fail 'it waited for a database that does not answer'
echo 'wait-for-machines.sh: all cases passed'
