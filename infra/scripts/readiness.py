"""Read-only guest checks for an applied studio. No credentials go into HTTP requests."""

import json
import time
import urllib.error
import urllib.request
from console import line


def fetch(origin, path):
    with urllib.request.urlopen(origin + path, timeout=12) as response:
        return json.load(response)


def check(origin, wait=0, clock=time.time, sleep=time.sleep, request=fetch, expected=1):
    end = clock() + wait
    line("7  ·  Check guest calendar and first Kubernetes sample")
    while True:
        calendar = False
        fresh = False
        cache = False
        try:
            calendar = bool(request(origin, "/api/calendar/catalog").get("services"))
            data = request(origin, "/api/cluster").get("samples", [])
            latest = max(data, key=lambda row: row["taken"], default=None)
            fresh = bool(
                latest
                and 0 <= clock() - latest["taken"] < 1200
                and sum(n["ready"] for n in latest["nodes"]) >= expected
            )
            cache = bool(latest and (latest.get("cache") or {}).get("state") == "ready")
        except (ValueError, KeyError, TypeError, OSError):
            pass
        if calendar and fresh and cache:
            line(
                f"Calendar is serving experiences. Dashboard observed {expected} ready node(s) and a responding Redis cache in its latest sample.",
                "ok",
            )
            return True
        if clock() >= end:
            line(
                "Calendar "
                + ("ready" if calendar else "pending")
                + " · Kubernetes sample "
                + ("ready" if fresh else "pending")
                + " · Redis "
                + ("ready" if cache else "pending")
                + ". Run make status to check again.",
                "warn",
            )
            return False
        line(
            ("Calendar ready" if calendar else "Waiting for calendar")
            + " · waiting for the node’s first Ready sample…",
            "note",
        )
        sleep(min(25, max(0, end - clock())))
