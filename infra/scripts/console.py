"""Terminal setup and AWS identity helpers. Access keys stay in this process tree."""

import getpass
import json
import os
import re
import subprocess
import sys


def tint(text, code):
    color = (
        "NO_COLOR" not in os.environ
        and os.environ.get("STUDIO_PLAIN") != "1"
        and (
            os.environ.get("STUDIO_COLOR") == "always"
            or (sys.stderr.isatty() and os.environ.get("TERM", "dumb") != "dumb")
        )
    )
    return f"\033[{code}m{text}\033[0m" if color else text


def private_prompt(label):
    return getpass.getpass(
        "   " + tint(label, "1;33") + " " + tint("› ", "1;35")
    ).strip()


def line(text, kind="step"):
    tty = sys.stderr.isatty() and os.environ.get("TERM", "") != "dumb"
    glyphs = {"step": "◆", "ok": "✓", "note": "→", "warn": "!"}
    color = {"step": "35", "ok": "32", "note": "36", "warn": "33"}[kind]
    prefix = (
        glyphs[kind]
        if tty and os.environ.get("STUDIO_PLAIN") != "1"
        else "[" + kind + "]"
    )

    print(tint(prefix + "  " + text, "1;" + color), file=sys.stderr, flush=True)


def prompt(text, default=""):
    print(
        "   "
        + tint(text, "1;33")
        + (tint(f" [{default}]", "36") if default else "")
        + tint(" › ", "1;35"),
        end="",
        file=sys.stderr,
        flush=True,
    )
    try:
        return input().strip() or default
    except EOFError:
        raise SystemExit("Input closed. Run the command again to resume.")


def current_account():
    result = subprocess.run(
        [
            "aws",
            "--region",
            "us-east-1",
            "sts",
            "get-caller-identity",
            "--output",
            "json",
        ],
        capture_output=True,
        text=True,
    )
    if result.returncode:
        return None
    try:
        account = json.loads(result.stdout)["Account"]
        return account if re.fullmatch(r"\d{12}", account) else None
    except (ValueError, KeyError):
        return None


def select_profile(name):
    if not name or name.startswith("-") or not re.fullmatch(r"[\w.@+/-]{1,100}", name):
        raise SystemExit("Enter a valid AWS profile name.")
    for key in [
        "AWS_ACCESS_KEY_ID",
        "AWS_SECRET_ACCESS_KEY",
        "AWS_SESSION_TOKEN",
        "AWS_SECURITY_TOKEN",
        "AWS_DEFAULT_PROFILE",
    ]:
        os.environ.pop(key, None)
    os.environ["AWS_PROFILE"] = name


def authenticate():
    line("2  ·  AWS identity")
    account = current_account()
    if account:
        line("Using existing AWS credentials · account " + account, "ok")
        return account
    from guide import guide

    guide("account")
    if not sys.stdin.isatty():
        guide("profile")
        guide("sso")
        raise SystemExit(
            "No active AWS session. Set AWS_PROFILE or AWS role/temporary credentials, or run make install in a terminal."
        )
    for _ in range(3):
        line("Choose how to sign in", "note")
        print(
            "  1  Existing AWS CLI profile\n  2  Browser sign-in with IAM Identity Center (SSO)\n  3  Temporary or IAM access keys for this run\n  4  Exit",
            file=sys.stderr,
        )
        method = prompt("Sign-in method", "1")
        if method in ("1", "2"):
            guide("sso" if method == "2" else "profile")
            result = subprocess.run(
                ["aws", "configure", "list-profiles"], capture_output=True, text=True
            )
            profiles = result.stdout.splitlines()
            if profiles:
                line("Available profiles · " + ", ".join(profiles), "note")
            profile = prompt(
                "AWS profile name",
                os.environ.get("AWS_PROFILE")
                or (profiles[0] if profiles else "studio"),
            )
            select_profile(profile)
            if method == "2":
                if profile not in profiles:
                    cmd = ["aws", "configure", "sso", "--profile", profile]
                else:
                    cmd = ["aws", "sso", "login", "--profile", profile]
                if subprocess.run(cmd).returncode:
                    continue
        elif method == "3":
            guide("keys")
            key = private_prompt("Access key ID")
            secret = private_prompt("Secret access key")
            session = private_prompt("Session token (Return for a long-lived IAM key)")
            if not (key and secret):
                continue
            for k in [
                "AWS_PROFILE",
                "AWS_DEFAULT_PROFILE",
                "AWS_SECURITY_TOKEN",
                "AWS_SESSION_TOKEN",
            ]:
                os.environ.pop(k, None)
            os.environ.update(AWS_ACCESS_KEY_ID=key, AWS_SECRET_ACCESS_KEY=secret)
            if session:
                os.environ["AWS_SESSION_TOKEN"] = session
        elif method == "4":
            raise SystemExit("Setup stopped before deployment.")
        else:
            continue
        account = current_account()
        if account:
            line("Signed in · account " + account, "ok")
            return account
        line(
            "AWS could not validate that session. Check the profile or temporary credentials.",
            "warn",
        )
    raise SystemExit(
        "AWS sign-in incomplete. Rerun when a working session is available."
    )


def confirm(command, account, stack, workers=0):
    if command not in ("up", "install", "down", "reset"):
        return
    line(f"Account {account}  ·  us-east-1 (N. Virginia)  ·  {stack}", "note")
    destructive = command in ("down", "reset")
    if destructive:
        line(
            "This destroys the database, bookings, paintings, Kubernetes node, schedules and stack-owned AWS resources.",
            "warn",
        )
        if os.environ.get("STUDIO_CONFIRM_DESTROY") == stack:
            return
        if not sys.stdin.isatty() or prompt("Type the stack name to confirm") != stack:
            raise SystemExit(
                "Stopped before destroy. For unattended use set STUDIO_CONFIRM_DESTROY to the exact stack name."
            )
    else:
        line(
            f"Billable footprint · {1+workers} × t3.medium, {20*(1+workers)} GiB gp3, {1+workers} public IPv4 address(es), Aurora and usage-based AWS services.",
            "note",
        )
        if os.environ.get("STUDIO_AUTO_APPROVE") == "1":
            return
        if not sys.stdin.isatty() or prompt(
            "Deploy this stack? (y/N)", "n"
        ).lower() not in ("y", "yes"):
            raise SystemExit(
                "Deployment not started. For unattended use set STUDIO_AUTO_APPROVE=1."
            )
