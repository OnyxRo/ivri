#!/usr/bin/env bash
# Runs Paperless-ngx (redis, web server, task worker, consumer) in the
# foreground inside WSL. Ivri starts it with:
#   wsl.exe -d Ubuntu -u root -- bash <this file>
# and stops it with stop.sh (killing wsl.exe alone doesn't stop the Linux side).
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
cd /opt/paperless/src
export PAPERLESS_CONFIGURATION_PATH=/opt/paperless/paperless.conf
PY=/opt/paperless/.venv/bin/python
RUN="runuser -u paperless --"
PIDS=/run/ivri-paperless.pids

bash "$HERE/stop.sh" >/dev/null 2>&1

redis-server --port 6380 --bind 127.0.0.1 --save "" --appendonly no --maxmemory 64mb --daemonize no &
echo $! > "$PIDS"
for _ in $(seq 1 50); do redis-cli -p 6380 ping >/dev/null 2>&1 && break; sleep 0.1; done

# Applies any pending database changes (fast when there are none)
$RUN env PAPERLESS_CONFIGURATION_PATH=$PAPERLESS_CONFIGURATION_PATH $PY manage.py migrate --no-input >/dev/null

$RUN env PAPERLESS_CONFIGURATION_PATH=$PAPERLESS_CONFIGURATION_PATH \
  /opt/paperless/.venv/bin/celery --app paperless worker -l warning --concurrency 1 --pool solo &
echo $! >> "$PIDS"
# Periodic jobs (auto-tagging training, index upkeep) while it's open
$RUN env PAPERLESS_CONFIGURATION_PATH=$PAPERLESS_CONFIGURATION_PATH \
  /opt/paperless/.venv/bin/celery --app paperless beat -l warning -s /var/lib/paperless/data/celerybeat-schedule &
echo $! >> "$PIDS"
$RUN env PAPERLESS_CONFIGURATION_PATH=$PAPERLESS_CONFIGURATION_PATH $PY manage.py document_consumer &
echo $! >> "$PIDS"
$RUN env PAPERLESS_CONFIGURATION_PATH=$PAPERLESS_CONFIGURATION_PATH \
  GRANIAN_HOST=127.0.0.1 GRANIAN_PORT=8010 GRANIAN_WORKERS=1 \
  /opt/paperless/.venv/bin/granian --interface asginl --ws --loop uvloop "paperless.asgi:application" &
echo $! >> "$PIDS"

trap 'bash "$HERE/stop.sh"; exit 0' INT TERM HUP
wait
