#!/usr/bin/env bash
# Stops what start.sh launched.
PIDS=/run/ivri-vaultwarden.pids
if [ -f "$PIDS" ]; then
  while read -r p; do kill -TERM "$p" 2>/dev/null; done < "$PIDS"
  sleep 1
  while read -r p; do kill -KILL "$p" 2>/dev/null; done < "$PIDS"
  rm -f "$PIDS"
fi
# Strays from a start.sh that died without cleaning up
pkill -u vaultwarden 2>/dev/null
exit 0
