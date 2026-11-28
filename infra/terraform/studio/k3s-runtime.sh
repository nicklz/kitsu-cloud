#!/bin/bash
set -euo pipefail
umask 077
export DEBIAN_FRONTEND=noninteractive
if ! /usr/bin/python3 -c 'import boto3' 2>/dev/null || ! command -v curl >/dev/null; then
  apt-get -o Acquire::Retries=4 -o DPkg::Lock::Timeout=180 update
  apt-get -o Acquire::Retries=4 -o DPkg::Lock::Timeout=180 install -y --no-install-recommends ca-certificates curl python3-boto3
fi

# Pinned x86_64 k3s binary and digest from the release's sha256sum-amd64.txt.
k3s_url='https://github.com/k3s-io/k3s/releases/download/v1.37.2%2Bk3s1/k3s'
sha256='265b3ee6a3198ef14033c63ef46cbb32370d83795199fb6d1b01f21575eddbda'
if ! printf '%s  %s\n' "$sha256" /usr/local/bin/k3s | sha256sum --check --status 2>/dev/null; then
  temporary=$(mktemp /usr/local/bin/.k3s-XXXXXXXX)
  trap 'rm -f "$temporary"' EXIT
  curl --proto '=https' --proto-redir '=https' --fail --location --show-error --silent --retry 4 --connect-timeout 15 --max-time 300 "$k3s_url" -o "$temporary"
  printf '%s  %s\n' "$sha256" "$temporary" | sha256sum --check --status
  chmod 0755 "$temporary"
  mv -f "$temporary" /usr/local/bin/k3s
  trap - EXIT
fi

# IMDSv2 ties bootstrap state to this EC2 instance without granting EC2 API access.
/usr/bin/python3 - <<'PYMETADATA'
from pathlib import Path
import re
from urllib.request import Request, urlopen

base = "http://169.254.169.254/latest/"
request = Request(base + "api/token", method="PUT", headers={"X-aws-ec2-metadata-token-ttl-seconds": "60"})
with urlopen(request, timeout=5) as response:
    credential = response.read().decode()
request = Request(base + "meta-data/instance-id", headers={"X-aws-ec2-metadata-token": credential})
with urlopen(request, timeout=5) as response:
    instance_id = response.read().decode().strip()
if not re.fullmatch(r"i-[0-9a-f]{8,17}", instance_id):
    raise ValueError("Unexpected instance identifier")
Path("/run/studio-instance-id").write_text(instance_id)
PYMETADATA
