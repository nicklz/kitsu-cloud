"""Collect a sanitized node snapshot from inside Kubernetes. Python standard library only."""
import datetime as dt
import hashlib
import json
import os
import re
import ssl
from decimal import Decimal
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ACCOUNT = Path("/var/run/secrets/kubernetes.io/serviceaccount")
SCALE = {"":1, "n": Decimal("1e-9"), "u":Decimal("1e-6"), "m":Decimal(".001"),
         **{s: 1000**n for n,s in enumerate(["","k","M","G","T","P","E"])},
         **{s: 1024**n for n,s in enumerate(["","Ki","Mi","Gi","Ti","Pi","Ei"])}}

def quantity(value):
    match = re.fullmatch(r"([+]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)([A-Za-z]*)", value)
    if not match or match[2] not in SCALE:
        raise ValueError("Unsupported Kubernetes quantity")
    return Decimal(match[1]) * SCALE[match[2]]

def read_api(path):
    context = ssl.create_default_context(cafile=str(ACCOUNT / "ca.crt"))
    request = Request("https://kubernetes.default.svc" + path,
                      headers={"Authorization":"Bearer "+(ACCOUNT / "token").read_text().strip()})
    with urlopen(request, context=context, timeout=12) as response:
        return json.load(response)["items"]

def build(nodes, pods, metrics):
    usage = {i["metadata"]["name"]: i["usage"] for i in metrics}
    result = {}
    for item in nodes:
        name = item["metadata"]["name"]
        cap = item["status"]["capacity"]
        used = usage.get(name, {})
        short = hashlib.sha256(item["metadata"]["uid"].encode()).hexdigest()[:8]
        result[name] = {"id": "node-"+short,
                        "ready": any(c["type"]=="Ready" and c["status"]=="True" for c in item["status"].get("conditions",[])),
                        "cpuCapacity": int(quantity(cap["cpu"])*1000),
                        "memoryCapacity": int(quantity(cap["memory"])),
                        "cpuUsed": int(quantity(used["cpu"])*1000) if "cpu" in used else None,
                        "memoryUsed": int(quantity(used["memory"])) if "memory" in used else None,
                        "pods":0,"restarts":0}
    for pod in pods:
        node = result.get(pod.get("spec",{}).get("nodeName"))
        status = pod.get("status",{})
        if node is None or status.get("phase") in ("Succeeded","Failed"): continue
        node["pods"] += 1
        for field in ["containerStatuses","initContainerStatuses","ephemeralContainerStatuses"]:
            node["restarts"] += sum(c.get("restartCount",0) for c in status.get(field,[]))
    return {"taken":int(dt.datetime.now(dt.timezone.utc).timestamp()),"nodes":sorted(result.values(),key=lambda n:n["id"])}

def main():
    nodes = read_api("/api/v1/nodes")
    pods = read_api("/api/v1/pods")
    try:
        metrics = read_api("/apis/metrics.k8s.io/v1beta1/nodes")
    except HTTPError as err:
        if err.code not in (403,404,503): raise
        metrics = []
    snap = build(nodes,pods,metrics)
    url = os.environ["STUDIO_URL"].rstrip("/")
    if not url.startswith("https://"): raise ValueError("HTTPS required")
    req = Request(url+"/api/cluster",data=json.dumps(snap).encode(),
                  headers={"Content-Type":"application/json","Authorization":"Bearer "+os.environ["CLUSTER_TOKEN"]})
    with urlopen(req,timeout=15) as response:
        print("Published snapshot",snap["taken"],"nodes",len(snap["nodes"]),"HTTP",response.status)
if __name__=="__main__":
    main()

