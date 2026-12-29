#!/usr/bin/env bash
# One-time bare-metal install of Paperless-ngx inside WSL Ubuntu, run as root:
#   wsl -u root -- bash /mnt/c/path/to/ivri/app/servers/paperless/install.sh
# Installs to /opt/paperless (code) and /var/lib/paperless (data, media, consume).
set -euo pipefail
VERSION="${PAPERLESS_VERSION:-v3.4.2}"
export DEBIAN_FRONTEND=noninteractive

apt-get update -q
apt-get install -y -q --no-install-recommends \
  redis-server curl ca-certificates xz-utils \
  imagemagick fonts-liberation gnupg libpq-dev libmagic-dev media-types mailcap libzbar0 poppler-utils \
  unpaper ghostscript icc-profiles-free qpdf liblept5 libxml2 pngquant zlib1g \
  tesseract-ocr tesseract-ocr-eng \
  build-essential python3-dev pkg-config
# Redis runs only while Paperless is open (start.sh starts it)
systemctl disable --now redis-server 2>/dev/null || true

id paperless >/dev/null 2>&1 || useradd -r -m -d /var/lib/paperless -s /usr/sbin/nologin paperless
mkdir -p /var/lib/paperless/{data,media,consume}

if [ ! -d /opt/paperless/src ]; then
  cd /tmp
  curl -fsSL -o paperless.tar.xz "https://github.com/paperless-ngx/paperless-ngx/releases/download/${VERSION}/paperless-ngx-${VERSION}.tar.xz"
  rm -rf /tmp/paperless-ngx && tar -xf paperless.tar.xz
  rm -rf /opt/paperless && mv /tmp/paperless-ngx /opt/paperless
fi

if ! command -v uv >/dev/null; then
  curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin sh
fi
cd /opt/paperless
UV_PYTHON_INSTALL_DIR=/opt/uv-python uv sync --no-dev --frozen --extra webserver 2>&1 | tail -5 || \
  UV_PYTHON_INSTALL_DIR=/opt/uv-python uv sync --no-dev --extra webserver 2>&1 | tail -5

cp "$(dirname "$0")/paperless.conf" /opt/paperless/paperless.conf
# The secret key stays on this machine, never in the repo
[ -f /var/lib/paperless/secret_key ] || head -c 48 /dev/urandom | base64 | tr -d '\n/+=' > /var/lib/paperless/secret_key
chmod 600 /var/lib/paperless/secret_key
echo "PAPERLESS_SECRET_KEY=$(cat /var/lib/paperless/secret_key)" >> /opt/paperless/paperless.conf
chmod 640 /opt/paperless/paperless.conf
chown -R paperless:paperless /opt/paperless /var/lib/paperless
echo "installed $VERSION"
