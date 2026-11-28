"""Invoke the deployed booking Lambda's mailbox-simulator check. Uses AWS CLI v2."""

import json
import os
from pathlib import Path
import re
import subprocess
import tempfile


def main():
    root = Path(__file__).resolve().parents[2]
    config = root / ".studio/deployment.json"
    saved = json.loads(config.read_text()) if config.exists() else {}
    stack = os.environ.get("STUDIO_STACK", saved.get("stack", "liz-open-studio"))
    if not re.fullmatch(r"[a-z][a-z0-9-]{2,29}", stack):
        raise SystemExit("Invalid stack name.")
    expected_account = saved.get("account")
    if expected_account:
        who = subprocess.check_output(
            ["aws", "--region", "us-east-1", "sts", "get-caller-identity", "--output", "json"],
            text=True,
        )
        if json.loads(who)["Account"] != expected_account:
            raise SystemExit("Use the AWS profile for this installation.")
    with tempfile.TemporaryDirectory() as folder:
        output = Path(folder) / "result.json"
        result = subprocess.run(
            ["aws", "--region", "us-east-1", "lambda", "invoke", "--function-name", stack + "-notifications",
             "--invocation-type", "RequestResponse", "--cli-binary-format", "raw-in-base64-out",
             "--payload", '{"operation":"ses-smoke"}', "--output", "json", str(output)],
            capture_output=True, text=True, env={**os.environ, "AWS_PAGER": ""},
        )
        if result.returncode:
            raise SystemExit(result.stderr.strip() or "AWS Lambda invocation failed.")
        meta = json.loads(result.stdout)
        payload = json.loads(output.read_text())
        if meta.get("FunctionError") or payload.get("status") != "accepted" or not payload.get("sesMessageId"):
            raise SystemExit("Simulator message was not accepted. " + str(payload.get("errorMessage", "Check the mail Lambda logs.")))
        print("AWS SES accepted a reminder with a calendar invitation for its success simulator in us-east-1.")
        print("SES message ID:", payload["sesMessageId"])


if __name__ == "__main__":
    main()
