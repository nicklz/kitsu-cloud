"""Daily Kubernetes health report, invoked by EventBridge Scheduler in UTC."""
import datetime as dt
import json
import os
from urllib.request import Request, urlopen
from urllib.parse import urlsplit

UTC = dt.timezone.utc

def summarize(day, samples):
    start = int(dt.datetime.combine(dt.date.fromisoformat(day), dt.time(), UTC).timestamp())
    samples = sorted((s for s in samples if start <= s["taken"] < start + 86400), key=lambda s: s["taken"])
    slots = set()
    peaks = {"cpu": None, "memory": None}
    unready_samples = 0
    for sample in samples:
        slots.add((sample["taken"] - start) // 900)
        nodes = sample["nodes"]
        if any(not node["ready"] for node in nodes):
            unready_samples += 1
        for name in peaks:
            used = [n[name + "Used"] for n in nodes]
            if not nodes or any(v is None for v in used):
                continue
            pct = round(100 * sum(used) / sum(n[name + "Capacity"] for n in nodes), 1)
            if peaks[name] is None or pct > peaks[name]["percent"]:
                peaks[name] = {"percent": pct, "at": sample["taken"]}
    return {"day": day, "sampleCount": len(samples), "expectedSlots": 96,
            "coveredSlots": len(slots), "missingSlots": 96 - len(slots),
            "unreadySamples": unready_samples, "cpuPeak": peaks["cpu"], "memoryPeak": peaks["memory"]}

def call(url, token, payload=None):
    if urlsplit(url).scheme != "https":
        raise ValueError("The reporting endpoint requires HTTPS")
    req = Request(url, data=None if payload is None else json.dumps(payload).encode(),
                  headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"})
    with urlopen(req, timeout=26) as response:
        return json.load(response)

def handler(event, context):
    import boto3
    scheduled = dt.datetime.fromisoformat(event["scheduledTime"].replace("Z", "+00:00"))
    day = (scheduled.astimezone(UTC).date() - dt.timedelta(days=1)).isoformat()
    origin = os.environ["STUDIO_URL"].rstrip("/")
    token = boto3.client("ssm").get_parameter(Name=os.environ["TOKEN_PARAMETER"], WithDecryption=True)["Parameter"]["Value"]
    data = call(origin + "/api/cluster/history?day=" + day, token)
    report = summarize(day, data["samples"])
    call(origin + "/api/reports", token, report)
    return {"day": day, "samples": report["sampleCount"], "missingSlots": report["missingSlots"]}

