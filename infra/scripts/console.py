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
        stdin=subprocess.DEVNULL,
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
        "AWS_WEB_IDENTITY_TOKEN_FILE",
        "AWS_ROLE_ARN",
    ]:
        os.environ.pop(key, None)
    os.environ["AWS_PROFILE"] = name


def profiles():
    result = subprocess.run(
        ["aws", "configure", "list-profiles"], capture_output=True, text=True
    )
    return result.stdout.splitlines() if result.returncode == 0 else []


def authenticate(saved="", interactive=True, reselect=False, persistent=False):
    from guide import guide

    line("2  ·  AWS identity")
    explicit = os.environ.get("AWS_PROFILE") or os.environ.get("AWS_DEFAULT_PROFILE")
    environment_auth = any(
        os.environ.get(k)
        for k in (
            "AWS_ACCESS_KEY_ID",
            "AWS_SECRET_ACCESS_KEY",
            "AWS_WEB_IDENTITY_TOKEN_FILE",
            "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
            "AWS_CONTAINER_CREDENTIALS_FULL_URI",
        )
    )
    names = profiles()
    favorite = next((n for n in names if n.lower() == "liz"), "")
    default = explicit or saved or favorite or ("default" if "default" in names else "")
    if not default and len(names) == 1:
        default = names[0]
    if not explicit and not environment_auth and default:
        select_profile(default)
    if not reselect:
        account = current_account()
        if account:
            line(
                f"Using {os.environ.get('AWS_PROFILE') or explicit or 'current credentials'} · account {account}",
                "ok",
            )
            return account
    if not interactive or not sys.stdin.isatty():
        guide("login")
        raise SystemExit(
            "No active AWS session or profile selection requires a terminal. Run make login for guided sign-in, then retry the original command."
        )

    guide("account")
    default_method = "2" if persistent or not names else "1"
    for _ in range(3):
        if names:
            line("WSL / local CLI profiles · " + ", ".join(names), "note")
        print(
            "  1  Use an existing AWS CLI profile\n  2  Sign in with a personal AWS account in the browser\n  3  Enter access keys privately for this run\n  4  Exit\n  5  Organization using IAM Identity Center (SSO)",
            file=sys.stderr,
        )
        method = prompt("Sign-in method", default_method)
        if method in ("1", "2", "5"):
            guide({"1": "profile", "2": "login", "5": "sso"}[method])
            profile = prompt("AWS profile name", default or "liz")
            select_profile(profile)
            default = profile
            if method == "2":
                version = subprocess.check_output(["aws", "--version"], text=True)
                match = re.search(r"aws-cli/(\d+)\.(\d+)", version)
                if not match or tuple(map(int, match.groups())) < (2, 32):
                    raise SystemExit(
                        "Browser login needs AWS CLI 2.32+. Update the WSL CLI: https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html"
                    )
                cmd = ["aws", "login", "--profile", profile, "--region", "us-east-1"]
                if (
                    "WSL_DISTRO_NAME" in os.environ
                    or "microsoft" in os.uname().release.lower()
                ):
                    cmd.append("--remote")
                if subprocess.run(cmd).returncode:
                    continue
            if method == "5":
                configured = any(
                    subprocess.run(
                        ["aws", "configure", "get", key, "--profile", profile],
                        capture_output=True,
                    ).returncode
                    == 0
                    for key in ("sso_session", "sso_start_url")
                )
                cmd = ["sso", "login"] if configured else ["configure", "sso"]
                if subprocess.run(["aws", *cmd, "--profile", profile]).returncode:
                    continue
        elif method == "3":
            if persistent:
                line(
                    "For reusable keys, run aws configure --profile liz in WSL, then select the existing profile here.",
                    "note",
                )
                continue
            guide("keys")
            key = private_prompt("Access key ID")
            secret = private_prompt("Secret access key")
            session = private_prompt("Session token (Return for a long-lived IAM key)")
            if not (key and secret):
                continue
            for name in (
                "AWS_PROFILE",
                "AWS_DEFAULT_PROFILE",
                "AWS_SECURITY_TOKEN",
                "AWS_SESSION_TOKEN",
            ):
                os.environ.pop(name, None)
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
        default_method = "2"
        line(
            "AWS could not validate the session. For a personal browser login, choose 2 to sign in again.",
            "warn",
        )
    raise SystemExit(
        "AWS sign-in incomplete. Run make install from the same WSL terminal."
    )


def confirm(command, account, stack, workers=0, automatic=False, wizard=False):
    if command not in ("up", "install", "down", "reset"):
        return
    line(f"Account {account}  ·  us-east-1 (N. Virginia)  ·  {stack}", "note")
    destructive = command in ("down", "reset")
    if destructive:
        line(
            "This destroys the database, bookings, paintings, Kubernetes node, schedules and stack-owned AWS resources.",
            "warn",
        )
        expected = os.environ.get("STUDIO_CONFIRM_DESTROY")
        if expected and expected != stack:
            raise SystemExit(
                "STUDIO_CONFIRM_DESTROY differs from the recorded stack. Stopped before destroy."
            )
        if not wizard and (automatic or expected == stack):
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
        if not wizard and (automatic or os.environ.get("STUDIO_AUTO_APPROVE") == "1"):
            return
        if not sys.stdin.isatty() or prompt(
            "Deploy this stack? (y/N)", "n"
        ).lower() not in ("y", "yes"):
            raise SystemExit(
                "Deployment not started. For unattended use set STUDIO_AUTO_APPROVE=1."
            )
