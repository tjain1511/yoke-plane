#!/bin/sh
# On macOS the Podman machine's clock falls behind when the Mac sleeps, and AWS
# rejects requests signed more than a few minutes off. Set it from the host.
# No-op where Podman runs natively (Linux).
if podman machine inspect >/dev/null 2>&1; then
  podman machine ssh "sudo date -u -s @$(date +%s) >/dev/null" 2>/dev/null || echo "warning: could not sync the Podman machine clock" >&2
fi
