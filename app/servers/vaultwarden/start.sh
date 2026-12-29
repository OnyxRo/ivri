#!/usr/bin/env bash
# Runs Vaultwarden in the foreground inside WSL. Ivri starts it with:
#   wsl.exe -d Ubuntu -u root -- bash <this file> <backup folder>
# and stops it with stop.sh (killing wsl.exe alone doesn't stop the Linux side).
#
# Before starting, the vault is copied to <backup folder> on Windows (the last
# 14 copies are kept), so losing the WSL install never loses your passwords.
# Everything in the vault is encrypted with your master password; the copies
# are as safe to keep as the vault itself.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
DATA=/var/lib/vaultwarden
BACKUPS="${1:-}"
TLS_SRC="${2:-}"   # Windows folder with cert.pem + key.pem (mkcert)
PIDS=/run/ivri-vaultwarden.pids

bash "$HERE/stop.sh" >/dev/null 2>&1

# Back up while the server is stopped, so the copy is consistent
if [ -n "$BACKUPS" ] && [ -f "$DATA/db.sqlite3" ]; then
  STAMP="$(date +%Y-%m-%d_%H%M%S)"
  DEST="$BACKUPS/$STAMP"
  mkdir -p "$DEST"
  python3 - "$DATA/db.sqlite3" "$DEST/db.sqlite3" <<'PY'
import sqlite3, sys
src = sqlite3.connect(sys.argv[1]); dst = sqlite3.connect(sys.argv[2])
src.backup(dst); dst.close(); src.close()
PY
  for f in rsa_key.pem rsa_key.pub.pem rsa_key.der rsa_key.pub.der config.json; do
    [ -f "$DATA/$f" ] && cp "$DATA/$f" "$DEST/"
  done
  for d in attachments sends; do
    [ -d "$DATA/$d" ] && cp -r "$DATA/$d" "$DEST/"
  done
  # Keep the newest 14
  ls -1d "$BACKUPS"/*/ 2>/dev/null | sort | head -n -14 | xargs -r rm -rf
fi

# New accounts can be made until the first one exists; after that, nobody
# else can sign up (the server only listens on this PC anyway)
SIGNUPS=true
if [ -f "$DATA/db.sqlite3" ]; then
  USERS="$(python3 -c "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); print(c.execute('select count(*) from users').fetchone()[0])" "$DATA/db.sqlite3" 2>/dev/null || echo 0)"
  [ "${USERS:-0}" -gt 0 ] && SIGNUPS=false
fi

# HTTPS: current Bitwarden clients refuse http:// servers ("Insecure URL not
# allowed"). Copy the cert in so the vaultwarden user can read the key.
SCHEME=http
TLS_ENV=()
if [ -n "$TLS_SRC" ] && [ -f "$TLS_SRC/cert.pem" ] && [ -f "$TLS_SRC/key.pem" ]; then
  install -d -o vaultwarden -m 700 "$DATA/tls"
  install -o vaultwarden -m 600 "$TLS_SRC/cert.pem" "$DATA/tls/cert.pem"
  install -o vaultwarden -m 600 "$TLS_SRC/key.pem" "$DATA/tls/key.pem"
  SCHEME=https
  TLS_ENV=(ROCKET_TLS="{certs=\"$DATA/tls/cert.pem\",key=\"$DATA/tls/key.pem\"}")
fi

cd /opt/vaultwarden
runuser -u vaultwarden -- env \
  DATA_FOLDER="$DATA" \
  WEB_VAULT_FOLDER=/opt/vaultwarden/web-vault \
  WEB_VAULT_ENABLED=true \
  ROCKET_ADDRESS=127.0.0.1 \
  ROCKET_PORT=8020 \
  DOMAIN="$SCHEME://127.0.0.1:8020" \
  "${TLS_ENV[@]}" \
  SIGNUPS_ALLOWED="$SIGNUPS" \
  INVITATIONS_ALLOWED=false \
  SHOW_PASSWORD_HINT=false \
  LOG_LEVEL=warn \
  /opt/vaultwarden/vaultwarden &
echo $! > "$PIDS"

trap 'bash "$HERE/stop.sh"; exit 0' INT TERM HUP
wait
