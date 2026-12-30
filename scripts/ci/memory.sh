#!/bin/sh
# Watches the memory of a Linux runner until it is stopped: memory.sh <file>
# The file always has the highest use so far, and what the containers had when it was reached.
set -u
file=$1
peak=0
while :; do
  # What programs can still get is `available`; the cache of files counts as free.
  used=$(awk '/^MemTotal/ {t=$2} /^MemAvailable/ {a=$2} END {print int((t - a) / 1024)}' /proc/meminfo)
  if [ "$used" -gt "$((peak + 50))" ]; then
    peak=$used
    {
      echo "peak memory: $used of $(awk '/^MemTotal/ {print int($2 / 1024)}' /proc/meminfo) MB"
      ${YOKE_CONTAINER_ENGINE:-podman} stats --no-stream --format '{{.MemUsage}} {{.Name}}' 2>/dev/null | sort -rh | head -n 12
    } >"$file.new" && mv "$file.new" "$file"
  fi
  sleep 2
done
