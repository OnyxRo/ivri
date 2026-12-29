#!/usr/bin/env bash
# One-time install of Vaultwarden (a Bitwarden-compatible password server)
# inside WSL Ubuntu, run as root:
#   wsl -d Ubuntu -u root -- bash /mnt/c/path/to/ivri/app/servers/vaultwarden/install.sh
# Vaultwarden only ships as a Docker image and Docker isn't installed, so this
# downloads the official image's layers straight from Docker Hub and takes the
# server binary (static, Alpine build) and the web vault out of them.
# Installs to /opt/vaultwarden (program) and /var/lib/vaultwarden (your vault).
# Run it again to update; the vault is left alone.
set -euo pipefail
TAG="${VAULTWARDEN_TAG:-latest-alpine}"
export DEBIAN_FRONTEND=noninteractive

command -v python3 >/dev/null || { apt-get update -q; apt-get install -y -q python3; }
command -v curl >/dev/null || { apt-get update -q; apt-get install -y -q curl ca-certificates; }

id vaultwarden >/dev/null 2>&1 || useradd -r -M -d /var/lib/vaultwarden -s /usr/sbin/nologin vaultwarden
mkdir -p /var/lib/vaultwarden
chown vaultwarden:vaultwarden /var/lib/vaultwarden
chmod 700 /var/lib/vaultwarden

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

python3 - "$TAG" "$WORK" <<'PY'
import json, os, sys, tarfile, urllib.request

tag, work = sys.argv[1], sys.argv[2]
repo = "vaultwarden/server"
tok = json.load(urllib.request.urlopen(
    f"https://auth.docker.io/token?service=registry.docker.io&scope=repository:{repo}:pull"))["token"]

def get(url, accept=None):
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {tok}"})
    if accept:
        req.add_header("Accept", accept)
    return urllib.request.urlopen(req)

idx_types = ",".join([
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.v2+json",
])
base = f"https://registry-1.docker.io/v2/{repo}"
m = json.load(get(f"{base}/manifests/{tag}", idx_types))
if "manifests" in m:
    pick = next(x for x in m["manifests"]
                if x.get("platform", {}).get("architecture") == "amd64" and x["platform"].get("os") == "linux")
    m = json.load(get(f"{base}/manifests/{pick['digest']}", pick["mediaType"]))

root = os.path.join(work, "rootfs")
os.makedirs(root, exist_ok=True)
for i, layer in enumerate(m["layers"]):
    path = os.path.join(work, f"layer{i}.tar.gz")
    with get(f"{base}/blobs/{layer['digest']}") as r, open(path, "wb") as f:
        while True:
            chunk = r.read(1 << 20)
            if not chunk:
                break
            f.write(chunk)
    with tarfile.open(path) as t:
        # Only the two things needed; skip device files and whiteouts
        keep = [x for x in t.getmembers()
                if (x.name == "vaultwarden" or x.name.startswith("web-vault"))
                and (x.isfile() or x.isdir() or x.issym())]
        t.extractall(root, members=keep)
    os.remove(path)

cfg = json.load(get(f"{base}/blobs/{m['config']['digest']}"))
labels = (cfg.get("config") or {}).get("Labels") or {}
with open(os.path.join(work, "version"), "w") as f:
    f.write(labels.get("org.opencontainers.image.version", tag) + "\n")
PY

test -x "$WORK/rootfs/vaultwarden" || { echo "vaultwarden binary not found in the image" >&2; exit 1; }
test -d "$WORK/rootfs/web-vault" || { echo "web vault not found in the image" >&2; exit 1; }

# Stop a running copy before swapping the program
bash "$(cd "$(dirname "$0")" && pwd)/stop.sh" >/dev/null 2>&1 || true
rm -rf /opt/vaultwarden.new
mkdir -p /opt/vaultwarden.new
mv "$WORK/rootfs/vaultwarden" /opt/vaultwarden.new/vaultwarden
mv "$WORK/rootfs/web-vault" /opt/vaultwarden.new/web-vault
mv "$WORK/version" /opt/vaultwarden.new/VERSION
rm -rf /opt/vaultwarden.old
[ -d /opt/vaultwarden ] && mv /opt/vaultwarden /opt/vaultwarden.old
mv /opt/vaultwarden.new /opt/vaultwarden
rm -rf /opt/vaultwarden.old
chmod 755 /opt/vaultwarden/vaultwarden

echo "Installed Vaultwarden $(cat /opt/vaultwarden/VERSION)"
/opt/vaultwarden/vaultwarden --version || true
