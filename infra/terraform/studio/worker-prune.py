#!/usr/bin/python3
"""Remove inactive worker registrations when Terraform scales down or replaces a VM."""
import json
import re
import subprocess
import sys
from datetime import datetime, timezone

import boto3


def prune(region, parameter):
    roster = boto3.client("ssm", region_name=region).get_parameter(Name=parameter)
    expected = json.loads(roster["Parameter"]["Value"])
    if not isinstance(expected, list) or any(not isinstance(item, str) or not re.fullmatch(r"i-[0-9a-f]{8,17}", item) for item in expected):
        raise ValueError("Invalid worker roster")
    cli = ["/usr/local/bin/k3s", "kubectl"]
    items = subprocess.check_output(cli + ["get", "nodes", "-l", "studio.local/managed-worker=true", "-o", "json"])
    now = datetime.now(timezone.utc)
    for node in json.loads(items)["items"]:
        instance = node["metadata"]["labels"].get("studio.local/instance-id")
        if not instance or instance in expected:
            continue
        ready = next((c for c in node["status"].get("conditions", []) if c["type"] == "Ready"), None)
        if not ready or ready["status"] == "True":
            continue
        since = datetime.fromisoformat(ready["lastTransitionTime"].replace("Z", "+00:00"))
        if (now - since).total_seconds() >= 180:
            subprocess.run(cli + ["delete", "node", node["metadata"]["name"], "--ignore-not-found"], check=True)


if __name__ == "__main__":
    prune(*sys.argv[1:])
