"""Lifecycle commands for one AWS installation per checkout."""

import argparse, fcntl, json, os, re, shutil, subprocess, sys, tempfile
from console import authenticate, confirm, line, prompt, private_prompt
from guide import guide
from endpoints import show_links, billing_links, dashboard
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
                + ". Check the permissions on the IAM user or role signed in here.",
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
            raise SystemExit(
                "Both the previous and current Terraform folders contain state. Restore one authoritative state before running this command."
            )
        return legacy
    if (legacy / "terraform.tfstate.backup").exists() and not has_state(stackdir):
        raise SystemExit(
            "The previous Terraform folder has a backup but no active state. Restore the original active state before continuing."
        )
    return stackdir


def state_workspace(directory):
    selected = directory / ".terraform/environment"
    workspace = os.environ.get("TF_WORKSPACE") or (
        selected.read_text().strip() if selected.is_file() else "default"
    )
    if (
        not workspace
        or workspace in (".", "..")
        or "/" in workspace
        or "\\" in workspace
    ):
        raise SystemExit("Invalid local Terraform workspace name.")
    return workspace


def active_state(directory):
    workspace = state_workspace(directory)
    if workspace == "default":
        return directory / "terraform.tfstate"
    return directory / "terraform.tfstate.d" / workspace / "terraform.tfstate"


def saved_settings():
    return json.loads(settings_file.read_text()) if settings_file.is_file() else {}


def verify_state_target(path, stack, account):
    # Legacy deployment.json files did not record the workspace. Check identities
    # already in local state before issuing an unattended apply or destroy.
    with path.open() as stream:
        resources = json.load(stream).get("resources", [])
    markers = {
        ("data", "aws_caller_identity", "here"): ("account_id", account),
        ("managed", "aws_rds_cluster", "studio"): ("cluster_identifier", stack),
    }
    for resource in resources:
        marker = markers.get(
            (resource.get("mode"), resource.get("type"), resource.get("name"))
        )
        if marker and not resource.get("module"):
            field, expected = marker
            for item in resource.get("instances", []):
                value = item.get("attributes", {}).get(field)
                if value and value != expected:
                    raise SystemExit(
                        "Terraform state belongs to a different account or stack. Restore the matching state and workspace before continuing."
                    )


def configure(command, account, wizard=False):
    old = saved_settings()
    stack = os.environ.get("STUDIO_STACK", old.get("stack", "liz-open-studio"))
    if old and (
        account != old["account"] or region != old["region"] or stack != old["stack"]
    ):
        raise SystemExit(
            "This checkout belongs to another AWS account, region or stack. Use its original account, settings and state."
        )
    write = command in ("install", "up", "plan", "reset")
    if not old and not (write and command != "reset"):
        raise SystemExit(
            "No recorded installation in this checkout. Use the original deployment checkout."
        )
    state_home = state_directory()
    state = active_state(state_home)
    workspace = state_workspace(state_home)
    if old.get("workspace", workspace) != workspace:
        raise SystemExit(
            "Terraform workspace differs from this checkout’s recorded workspace. Switch to the original workspace."
        )
    if not old and state.is_file():
        raise SystemExit(
            "Found Terraform state without deployment.json. Restore the matching .studio/deployment.json before continuing."
        )
    if (
        old
        and state.is_file()
        and command in ("down", "install", "up", "reset", "plan")
    ):
        verify_state_target(state, stack, account)
    if (
        old
        and not state.is_file()
        and (command in ("down", "reset") or old.get("phase", "applied") == "applied")
        and old.get("phase") != "destroyed"
    ):
        raise SystemExit(
            "Terraform state is missing. Restore the original active state before continuing."
        )
    if old.get("phase") == "destroyed" and not write and command != "down":
        raise SystemExit(
            "This stack was destroyed. Run make up to recreate it using the saved settings."
        )

    sender = old.get("sender_email", "")
    create = old.get("create_sender_identity", False)
    interactive = sys.stdin.isatty() and (
        wizard or command in ("install", "plan", "reset")
    )
    if write:
        sender = os.environ.get("SES_FROM_EMAIL", sender)
        if os.environ.get("STUDIO_BOOKING_ONLY") == "1":
            sender = ""
        elif wizard and "SES_FROM_EMAIL" not in os.environ:
            guide("sender")
            choice = prompt(
                "Sender address, or 'off' for bookings without email", sender or "off"
            )
            sender = "" if choice.lower() == "off" else choice
        elif not old and not sender:
            identities = aws("sesv2", "list-email-identities")["EmailIdentities"]
            verified = [
                i["IdentityName"]
                for i in identities
                if i.get("SendingEnabled") and i.get("IdentityType") == "EMAIL_ADDRESS"
            ]
            if len(verified) == 1:
                sender = verified[0]
            elif interactive:
                guide("sender")
                choice = prompt("Sender address, or 'off' to skip email for now", "off")
                sender = "" if choice.lower() == "off" else choice
            else:
                raise SystemExit(
                    "First setup needs a sender choice. Run make install, set SES_FROM_EMAIL, or set STUDIO_BOOKING_ONLY=1."
                )
        if not sender:
            create = False
        elif not old or sender != old.get("sender_email"):
            if not re.fullmatch(r"[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+", sender):
                raise SystemExit("Enter a valid SES_FROM_EMAIL.")
            identity = aws(
                "sesv2", "get-email-identity", "--email-identity", sender, optional=True
            )
            domain = (
                None
                if identity
                else aws(
                    "sesv2",
                    "get-email-identity",
                    "--email-identity",
                    sender.split("@")[1],
                    optional=True,
                )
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
        if requested is None and interactive and (not old or wizard):
            line("Kubernetes node count", "step")
            line(
                "A single medium node runs K3s, Redis and monitoring. Each optional worker adds another t3.medium, 20 GiB gp3 and public IPv4 charge.",
                "note",
            )
            line("AWS pricing · https://calculator.aws/", "note")
            requested = prompt("Extra workers (0, 1 or 2)", workers)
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


def save_settings(settings):
    private.mkdir(exist_ok=True, mode=0o700)
    with tempfile.NamedTemporaryFile("w", dir=str(private), delete=False) as f:
        json.dump(settings, f, indent=2)
        path = Path(f.name)
    path.chmod(0o600)
    path.replace(settings_file)


def profile_name():
    if os.environ.get("AWS_ACCESS_KEY_ID") or os.environ.get(
        "AWS_WEB_IDENTITY_TOKEN_FILE"
    ):
        return saved_settings().get("profile")
    return os.environ.get("AWS_PROFILE") or os.environ.get("AWS_DEFAULT_PROFILE")


def record(cfg, account, phase):
    save_settings(
        dict(
            cfg,
            account=account,
            profile=profile_name(),
            phase=phase,
            workspace=state_workspace(state_directory()),
        )
    )


def main(command):
    os.umask(0o077)
    if command in (
        "install",
        "up",
        "up-configure",
        "down",
        "down-configure",
        "reset",
        "login",
        "plan",
    ):
        private.mkdir(exist_ok=True, mode=0o700)
        with (private / "lifecycle.lock").open("a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise SystemExit(
                    "Another lifecycle command is already running in this checkout."
                )
            return execute(command)
    return execute(command)


def execute(command):
    os.environ.update(AWS_REGION=region, AWS_DEFAULT_REGION=region)
    wizard = command.endswith("-configure")
    command = command.removesuffix("-configure")
    if wizard and not sys.stdin.isatty():
        raise SystemExit("Open a WSL terminal for this interactive configuration.")
    old = saved_settings()
    account = authenticate(
        old.get("profile"),
        interactive=command in ("install", "login", "reset", "doctor", "plan")
        or wizard,
        reselect=wizard or command == "login",
        persistent=command == "login",
    )
    if command == "login":
        if old and account != old["account"]:
            raise SystemExit(
                "Signed-in account differs from this installation. Use its original profile."
            )
        if old and profile_name():
            save_settings(dict(old, profile=profile_name()))
        line("AWS sign-in is ready.", "ok")
        return
    if command == "doctor":
        doctor()
        print("Deployment tools and AWS credentials available.")
        return
    line("3  ·  Studio configuration")
    cfg = configure(command, account, wizard)
    line(
        f"{cfg['stack']} · {region} · workspace {state_workspace(state_directory())} · AWS account {account}",
        "note",
    )
    line(
        f"Sender: {cfg['sender_email'] or 'email disabled'} · K3s: 1 control node + {cfg['worker_count']} worker(s)",
        "note",
    )
    if (
        command == "down"
        and old.get("phase") == "destroyed"
        and not active_state(state_directory()).exists()
    ):
        billing_links()
        return
    automatic = not wizard and (
        command in ("up", "down")
        or (
            command == "install"
            and old.get("phase", "applied") == "applied"
            and bool(old)
        )
    )
    confirm(
        command,
        account,
        cfg["stack"],
        cfg["worker_count"],
        automatic=automatic,
        wizard=wizard,
    )
    env = {
        **os.environ,
        "AWS_REGION": region,
        "AWS_DEFAULT_REGION": region,
        "AWS_PAGER": "",
        "TF_IN_AUTOMATION": "1",
        "TF_INPUT": "0",
        "TF_VAR_deployment_account_id": account,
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
        init_args.extend(
            [
                "-backend-config=path=" + relative + "/terraform.tfstate",
                "-backend-config=workspace_dir=" + relative + "/terraform.tfstate.d",
            ]
        )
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

    if state_home != stackdir and command in (
        "status",
        "links",
        "kube-dashboard",
        "seed",
        "deposits",
    ):
        terraform(*init_args)

    def links():
        raw = subprocess.check_output(
            [tf, "-chdir=" + str(stackdir), "output", "-json"], env=env, text=True
        )
        values = {
            k: v["value"] for k, v in json.loads(raw).items() if not v.get("sensitive")
        }
        show_links(values, cfg, account)

    if command == "links":
        return links()
    if command == "kube-dashboard":
        try:
            host = output("dashboard_host")
        except subprocess.CalledProcessError:
            raise SystemExit(
                "Run make up in this checkout to enable the private Kubernetes dashboard."
            )
        return dashboard(cfg, output("cluster_instance_id"), host)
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
        links()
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
        if not readiness(output("site_url"), expected=cfg["worker_count"] + 1):
            raise SystemExit(1)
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
    if command in ("install", "up", "reset"):
        # Retain the desired configuration across a partial apply, including SES ownership.
        record(
            cfg, account, "applied" if active_state(state_home).is_file() else "pending"
        )
    if command in ("down", "reset"):
        print(
            "Destroying the Terraform-managed stack, including the database.",
            flush=True,
        )
        terraform("destroy", "-auto-approve", "-input=false")
        if command == "down":
            record(cfg, account, "destroyed")
            billing_links()
            line(
                "Terraform destroyed this installation. Run make up to rebuild with the saved profile and settings.",
                "ok",
            )
            return
        record(cfg, account, "pending")
    if command == "plan":
        terraform("plan", "-input=false")
        return
    line("6  ·  Deploy infrastructure and initialize the database")
    terraform("apply", "-auto-approve", "-input=false")
    record(cfg, account, "applied")
    line(
        "Terraform apply completed. Reprint these addresses anytime with make links.",
        "ok",
    )
    links()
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
    if not ready:
        line(
            "Infrastructure was applied. Check the bootstrap console using the troubleshooting section in README.md.",
            "warn",
        )
        if command == "up":
            raise SystemExit(1)
    line(
        "Website · " + output("site_url") + "    |    All addresses · make links", "ok"
    )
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
            "login",
            "links",
            "kube-dashboard",
            "up-configure",
            "down-configure",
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
