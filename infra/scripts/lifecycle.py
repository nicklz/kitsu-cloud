"""Lifecycle commands for one AWS installation per checkout."""

import argparse, json, os, re, shutil, subprocess, sys, tempfile
from console import authenticate, confirm, line, prompt, private_prompt
from guide import guide
from readiness import check as readiness
from pathlib import Path

root = Path(__file__).resolve().parents[2]
stackdir = root / "infra/terraform/studio"
private = root / ".studio"
settings_file = private / "deployment.json"
tf = os.environ.get("TERRAFORM", "terraform")
region = "us-east-1"


def run(args, **kw):
    return subprocess.run([str(x) for x in args], check=True, **kw)


def aws(*args, optional=False):
    p = subprocess.run(
        ["aws", "--region", region, "--output", "json", *args],
        capture_output=True,
        text=True,
    )
    if (
        p.returncode
        and optional
        and any(n in p.stderr for n in ("NotFoundException", "DBClusterNotFoundFault"))
    ):
        return None
    if p.returncode:
        if "AccessDenied" in p.stderr or "UnauthorizedOperation" in p.stderr:
            line(
                "AWS denied "
                + args[0]
                + " "
                + args[1]
                + ". Ask the administrator of this deployment role for the permission named below.",
                "warn",
            )
            guide("account")
        raise SystemExit(p.stderr.strip())
    return json.loads(p.stdout) if p.stdout.strip() else {}


def doctor(build=True):
    needed = ["aws", tf] + (["node", "npm", "python3"] if build else [])
    missing = [name for name in needed if not shutil.which(name)]
    if missing:
        raise SystemExit(
            "Install the missing prerequisites: "
            + ", ".join(missing)
            + ". See README.md."
        )
    if (
        build
        and int(
            subprocess.check_output(
                ["node", "-p", "process.versions.node.split('.')[0]"], text=True
            )
        )
        < 24
    ):
        raise SystemExit("Local build and tests require Node 24 or later.")


def choose_engine():
    items = aws(
        "rds",
        "describe-orderable-db-instance-options",
        "--engine",
        "aurora-postgresql",
        "--db-instance-class",
        "db.serverless",
    )["OrderableDBInstanceOptions"]
    versions = {
        r["EngineVersion"]
        for r in items
        if re.fullmatch(r"16\.\d+", r["EngineVersion"])
        and int(r["EngineVersion"].split(".")[1]) >= 3
    }
    possible = aws(
        "rds", "describe-db-engine-versions", "--engine", "aurora-postgresql"
    )["DBEngineVersions"]
    versions.intersection_update(
        r["EngineVersion"]
        for r in possible
        if r.get("Status", "available") == "available"
        and r.get("ServerlessV2FeaturesSupport", {}).get("MinCapacity", 0) == 0
    )
    if not versions:
        raise SystemExit(
            "No compatible 16.3+ Aurora PostgreSQL serverless writer in this region. Try AWS_REGION=us-east-1."
        )
    return max(versions, key=lambda v: tuple(map(int, v.split("."))))


def state_directory():
    # A folder reorganization must never make an existing stack look empty.
    legacy = root / "ops/stack"

    def has_state(directory):
        return (directory / "terraform.tfstate").is_file() or any(
            (directory / "terraform.tfstate.d").glob("*/terraform.tfstate")
        )

    if has_state(legacy):
        if has_state(stackdir):
            raise SystemExit("Both the previous and current Terraform folders contain state. Restore one authoritative state before running this command.")
        return legacy
    if (legacy / "terraform.tfstate.backup").exists() and not has_state(stackdir):
        raise SystemExit("The previous Terraform folder has a backup but no active state. Restore the original active state before continuing.")
    return stackdir


def state_workspace(directory):
    selected = directory / ".terraform/environment"
    workspace = os.environ.get("TF_WORKSPACE") or (
        selected.read_text().strip() if selected.is_file() else "default"
    )
    if not workspace or workspace in (".", "..") or "/" in workspace or "\\" in workspace:
        raise SystemExit("Invalid local Terraform workspace name.")
    return workspace


def active_state(directory):
    workspace = state_workspace(directory)
    if workspace == "default":
        return directory / "terraform.tfstate"
    return directory / "terraform.tfstate.d" / workspace / "terraform.tfstate"


def configure(command, account):
    old = json.loads(settings_file.read_text()) if settings_file.is_file() else {}
    stack = os.environ.get("STUDIO_STACK", old.get("stack", "liz-open-studio"))
    if old and (
        account != old["account"] or region != old["region"] or stack != old["stack"]
    ):
        raise SystemExit(
            "This checkout belongs to another AWS account, region or stack. Use the original settings or a fresh checkout."
        )
    if not old and command in (
        "down",
        "reset",
        "status",
        "seed",
        "owner-key",
        "verify-email",
        "test-email",
        "deposits",
    ):
        raise SystemExit(
            "No recorded installation in this checkout. Use make install first."
        )
    state = active_state(state_directory())
    if old and command in ("down", "reset") and not state.is_file():
        raise SystemExit(
            "Terraform state is missing. Restore the original state before teardown."
        )
    write = command in ("install", "up", "plan", "reset")
    sender = (
        os.environ.get("SES_FROM_EMAIL", old.get("sender_email", ""))
        if write
        else old.get("sender_email", "")
    )
    create = old.get("create_sender_identity", False)
    if write and (
        not old
        or sender != old.get("sender_email", "")
        or (not sender and os.environ.get("STUDIO_BOOKING_ONLY") != "1")
    ):
        if not sender and os.environ.get("STUDIO_BOOKING_ONLY") != "1":
            identities = aws("sesv2", "list-email-identities")["EmailIdentities"]
            verified = [
                i["IdentityName"]
                for i in identities
                if i.get("SendingEnabled") and i.get("IdentityType") == "EMAIL_ADDRESS"
            ]
            if len(verified) == 1:
                sender = verified[0]
            elif sys.stdin.isatty():
                guide("sender")
                sender = prompt("Sender for booking emails and reminders")
        if not sender and os.environ.get("STUDIO_BOOKING_ONLY") != "1":
            guide("sender")
            raise SystemExit(
                "A sender address is needed. Set SES_FROM_EMAIL, or explicitly select STUDIO_BOOKING_ONLY=1 for a studio without email."
            )
        create = False
        if sender:
            if not re.fullmatch(r"[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+", sender):
                raise SystemExit("Enter a valid SES_FROM_EMAIL.")
            identity = aws(
                "sesv2", "get-email-identity", "--email-identity", sender, optional=True
            )
            domain = (
                aws(
                    "sesv2",
                    "get-email-identity",
                    "--email-identity",
                    sender.split("@")[1],
                    optional=True,
                )
                if not identity
                else None
            )
            create = not identity and not (domain or {}).get(
                "VerifiedForSendingStatus", False
            )
    version = (
        old.get("engine_version")
        or os.environ.get("STUDIO_ENGINE_VERSION")
        or choose_engine()
    )
    workers = str(old.get("worker_count", 0))
    if write:
        requested = os.environ.get("STUDIO_WORKERS")
        if requested is None and not old and sys.stdin.isatty():
            line("Kubernetes node count", "step")
            line(
                "A single medium node runs K3s, Redis and monitoring. Each optional worker adds another t3.medium, 20 GiB gp3 and public IPv4 charge.",
                "note",
            )
            line("AWS pricing · https://calculator.aws/", "note")
            requested = prompt("Extra workers (0, 1 or 2)", "0")
        if requested is not None:
            workers = requested
    if workers not in ("0", "1", "2"):
        raise SystemExit("Set STUDIO_WORKERS to 0, 1 or 2.")
    cfg = dict(
        worker_count=int(workers),
        region=region,
        stack=stack,
        sender_email=sender,
        create_sender_identity=create,
        engine_version=version,
        reminder_schedule=os.environ.get(
            "REMINDER_SCHEDULE", old.get("reminder_schedule", "rate(15 minutes)")
        ),
    )
    if (
        not re.fullmatch(r"[a-z][a-z0-9-]{2,29}", stack)
        or stack.endswith("-")
        or "--" in stack
    ):
        raise SystemExit(
            "Choose a stack name with 3–30 lowercase letters, numbers and internal hyphens."
        )
    return cfg


def record(cfg, account):
    private.mkdir(exist_ok=True, mode=0o700)
    with tempfile.NamedTemporaryFile("w", dir=str(private), delete=False) as f:
        json.dump(dict(cfg, account=account), f, indent=2)
        path = Path(f.name)
    path.chmod(0o600)
    path.replace(settings_file)


def main(command):
    os.umask(0o077)
    os.environ.update(AWS_REGION=region, AWS_DEFAULT_REGION=region)
    account = authenticate()
    if command == "doctor":
        doctor()
        print("Deployment tools and AWS credentials available.")
        return
    line("3  ·  Studio configuration")
    cfg = configure(command, account)
    confirm(command, account, cfg["stack"], cfg["worker_count"])
    if command in ("install", "up", "reset", "plan"):
        record(cfg, account)
    env = {
        **os.environ,
        "AWS_REGION": region,
        "AWS_DEFAULT_REGION": region,
        "AWS_PAGER": "",
        "TF_IN_AUTOMATION": "1",
    }
    env.update(
        {
            "TF_VAR_" + k: (json.dumps(v) if isinstance(v, (bool, int)) else v)
            for k, v in cfg.items()
        }
    )

    state_home = state_directory()
    init_args = ["init", "-input=false"]
    if state_home != stackdir:
        # Terraform resolves local backend paths from the new module. Both
        # layouts then share the original state and its normal Terraform lock.
        relative = os.path.relpath(state_home, stackdir)
        init_args.extend(["-backend-config=path=" + relative + "/terraform.tfstate",
                          "-backend-config=workspace_dir=" + relative + "/terraform.tfstate.d"])
        env["TF_WORKSPACE"] = state_workspace(state_home)

    def terraform(*args):
        args = list(args)
        if (
            "NO_COLOR" in env
            or env.get("STUDIO_PLAIN") == "1"
            or not sys.stdout.isatty()
        ) and args[0] in ("init", "validate", "plan", "apply", "destroy", "output"):
            args.insert(1, "-no-color")
        return run([tf, "-chdir=" + str(stackdir), *args], env=env)

    def output(name):
        return subprocess.check_output(
            [tf, "-chdir=" + str(stackdir), "output", "-raw", name], env=env, text=True
        ).strip()

    if state_home != stackdir and command in ("status", "seed", "deposits"):
        terraform(*init_args)

    if command == "test-email":
        line(
            "Invoke the signed-in stack’s notification Lambda with an AWS simulator recipient"
        )
        return run([sys.executable, root / "infra/scripts/test_email.py"], env=env)
    if command == "deposits":
        if not sys.stdin.isatty():
            raise SystemExit(
                "Open a terminal to enter optional Stripe credentials privately."
            )
        guide("deposits")
        print(
            "Configure Stripe’s checkout webhooks at "
            + output("site_url")
            + "/api/calendar/payments/webhook",
            file=sys.stderr,
        )
        secret = private_prompt("Stripe secret API key")
        hook = private_prompt("Webhook signing secret")
        if not re.fullmatch(
            r"(?:sk|rk)_(test|live)_[A-Za-z0-9_]+", secret
        ) or not re.fullmatch(r"whsec_[A-Za-z0-9_]+", hook):
            raise SystemExit("Invalid Stripe key format.")
        for name, val in [("stripe-secret", secret), ("stripe-webhook", hook)]:
            with tempfile.TemporaryDirectory() as tmp:
                payload = Path(tmp) / "parameter.json"
                payload.write_text(
                    json.dumps(
                        {
                            "Name": "/" + cfg["stack"] + "/" + name,
                            "Type": "SecureString",
                            "Value": val,
                            "Overwrite": True,
                        }
                    )
                )
                aws(
                    "ssm", "put-parameter", "--cli-input-json", "file://" + str(payload)
                )
        line(
            "Deposit configuration saved. The web Lambda refreshes its settings within five minutes.",
            "ok",
        )
        return
    if command == "owner-key":
        guide("owner")
        print(
            aws(
                "ssm",
                "get-parameter",
                "--name",
                "/" + cfg["stack"] + "/owner",
                "--with-decryption",
            )["Parameter"]["Value"]
        )
        return
    if command == "verify-email":
        sender = cfg["sender_email"]
        if not sender:
            print("Email is disabled. Run SES_FROM_EMAIL=you@example.com make up.")
            return
        identity = aws(
            "sesv2", "get-email-identity", "--email-identity", sender, optional=True
        )
        if identity is None:
            identity = aws(
                "sesv2",
                "get-email-identity",
                "--email-identity",
                sender.split("@")[1],
                optional=True,
            )
        if not (identity or {}).get("VerifiedForSendingStatus"):
            guide("sender")
        if not aws("sesv2", "get-account").get("ProductionAccessEnabled"):
            guide("production")
        print(
            "Sender verified:",
            bool((identity or {}).get("VerifiedForSendingStatus")),
            "| SES production access:",
            aws("sesv2", "get-account").get("ProductionAccessEnabled", False),
        )
        return
    if command == "status":
        line("Studio endpoints and resources", "note")
        terraform("output")
        cluster = aws(
            "rds",
            "describe-db-clusters",
            "--db-cluster-identifier",
            cfg["stack"],
            optional=True,
        )
        print("Database:", cluster["DBClusters"][0]["Status"] if cluster else "absent")
        node = aws(
            "ec2",
            "describe-instances",
            "--filters",
            "Name=tag:Project,Values=" + cfg["stack"],
            "Name=instance-state-name,Values=pending,running,stopping,stopped",
        )
        for group in node["Reservations"]:
            for vm in group["Instances"]:
                print("Kubernetes host:", vm["InstanceType"], "·", vm["State"]["Name"])
        readiness(output("site_url"), expected=cfg["worker_count"] + 1)
        return
    if command == "seed":
        line("Initialize the schema and seed missing examples")
        return run(
            [sys.executable, root / "infra/scripts/init_database.py"],
            env=dict(env, STUDIO_FUNCTION=output("web_function")),
        )
    if command != "down":
        line("4  ·  Build website and AWS Lambda packages")
        run(["node", "application/scripts/build.mjs"], cwd=root)
        run([sys.executable, root / "infra/scripts/aws_bundle.py"], cwd=root)
    line("5  ·  Initialize Terraform")
    terraform(*init_args)
    if command != "down":
        terraform("validate")
    if command in ("down", "reset"):
        print(
            "Destroying the Terraform-managed stack, including the database.",
            flush=True,
        )
        terraform("destroy", "-auto-approve", "-input=false")
        if command == "down":
            settings_file.unlink(missing_ok=True)
            line(
                "Terraform destroyed this installation. A fresh make install can start again.",
                "ok",
            )
            return
    if command == "plan":
        terraform("plan", "-input=false")
        return
    line("6  ·  Deploy infrastructure and initialize the database")
    terraform("apply", "-auto-approve", "-input=false")
    line("Studio deployed · " + output("site_url"), "ok")
    if cfg["sender_email"]:
        line("Checking SES sender readiness", "note")
        sender = cfg["sender_email"]
        identity = aws(
            "sesv2", "get-email-identity", "--email-identity", sender, optional=True
        )
        if not (identity or {}).get("VerifiedForSendingStatus"):
            identity = aws(
                "sesv2",
                "get-email-identity",
                "--email-identity",
                sender.split("@")[1],
                optional=True,
            )
        if not (identity or {}).get("VerifiedForSendingStatus"):
            guide("sender")
            line(
                "Open the AWS verification email sent to "
                + sender
                + ". Then run make verify-email.",
                "warn",
            )
        elif not aws("sesv2", "get-account").get("ProductionAccessEnabled", False):
            guide("production")
            line(
                "Sender verified. Request SES production access in us-east-1 for delivery to public guests.",
                "warn",
            )
        else:
            line("SES sender verified and production sending enabled.", "ok")
    line(
        "The Kubernetes collector publishes on its 15-minute schedule. Open System Dashboard → Connected cluster.",
        "note",
    )
    ready = readiness(
        output("site_url"),
        wait=1200 if cfg["worker_count"] else 720,
        expected=cfg["worker_count"] + 1,
    )
    guide("owner")
    if not ready:
        line(
            "Infrastructure was applied. Check the bootstrap console using the troubleshooting section in README.md.",
            "warn",
        )
    print("Reservations:", output("calendar_url"))
    print("Portfolio editor:", output("site_url") + "/studio-editor")
    print(
        "Email verification: make verify-email"
        if cfg["sender_email"]
        else "Email is disabled. Run SES_FROM_EMAIL=you@example.com make up to activate."
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "command",
        choices=[
            "install",
            "up",
            "down",
            "reset",
            "plan",
            "seed",
            "status",
            "doctor",
            "owner-key",
            "verify-email",
            "test-email",
            "deposits",
        ],
    )
    try:
        main(parser.parse_args().command)
    except subprocess.CalledProcessError as exc:
        raise SystemExit(exc.returncode)
