#!/usr/bin/env bash
# Stops everything start.sh launched.
PIDS=/run/ivri-paperless.pids
if [ -f "$PIDS" ]; then
  while read -r p; do pkill -TERM -P "$p" 2>/dev/null; kill -TERM "$p" 2>/dev/null; done < "$PIDS"
  sleep 1
  while read -r p; do pkill -KILL -P "$p" 2>/dev/null; kill -KILL "$p" 2>/dev/null; done < "$PIDS"
  rm -f "$PIDS"
fi
# Strays from a start.sh that died without cleaning up
pkill -f "redis-server 127.0.0.1:6380" 2>/dev/null
pkill -u paperless 2>/dev/null
exit 0
