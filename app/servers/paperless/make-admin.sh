#!/usr/bin/env bash
# Creates the Paperless admin once and writes the sign-in to credentials.txt
# next to this script (gitignored). Run as root in WSL after install.sh.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/credentials.txt"
[ -f "$OUT" ] && { echo "already have $OUT"; exit 0; }
PASS="$(head -c 18 /dev/urandom | base64 | tr -d '/+=' | cut -c1-20)"
cd /opt/paperless/src
# Migrations talk to redis, so run a throwaway one
redis-cli -p 6380 ping >/dev/null 2>&1 || { redis-server --port 6380 --bind 127.0.0.1 --save "" --daemonize yes >/dev/null; trap 'redis-cli -p 6380 shutdown nosave >/dev/null 2>&1' EXIT; sleep 0.5; }
export PAPERLESS_CONFIGURATION_PATH=/opt/paperless/paperless.conf
runuser -u paperless -- env PAPERLESS_CONFIGURATION_PATH=$PAPERLESS_CONFIGURATION_PATH /opt/paperless/.venv/bin/python manage.py migrate --no-input
runuser -u paperless -- env PAPERLESS_CONFIGURATION_PATH=$PAPERLESS_CONFIGURATION_PATH \
  DJANGO_SUPERUSER_PASSWORD="$PASS" /opt/paperless/.venv/bin/python manage.py createsuperuser --no-input --username admin --email admin@localhost
printf 'Paperless-ngx (http://127.0.0.1:8010)\nuser: admin\npassword: %s\n' "$PASS" > "$OUT"
echo "wrote $OUT"
