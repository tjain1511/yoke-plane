#!/bin/sh
# Waits a short time while machines of sessions are starting. install.sh calls it before an upgrade stops
# the stack. It never fails: a start that is interrupted is finished by the worker of the new version.
#
#   sh deploy/hosted/wait-for-machines.sh [seconds, default 90]
set -u
limit=${1:-90}
case $limit in '' | *[!0-9]*) limit=90 ;; esac

# Prints nothing when the database does not answer.
starting() {
  timeout 15 yoke-hosted exec -T postgres psql -X -A -t -q -U yoke -d yoke -c \
    "select count(*) from session_vms where status in ('requested', 'provisioning', 'booting', 'resuming')" \
    </dev/null 2>/dev/null | tr -cd 0-9
}

deadline=$(($(date +%s) + limit))
said=
while :; do
  count=$(starting)
  if [ -z "$count" ]; then
    echo 'could not ask whether machines are starting; going on'
    exit 0
  fi
  if [ "$count" -eq 0 ]; then exit 0; fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "going on while machines are starting: $count. The new version finishes their start, which takes longer"
    exit 0
  fi
  if [ -z "$said" ]; then echo "machines are starting: $count; waiting up to $limit seconds for them"; fi
  said=1
  sleep "${YOKE_WAIT_STEP_SECONDS:-3}"
done
