"""Operator links for this deployment and private access to its Kubernetes UI."""

import json
import os
import shutil
import subprocess
import sys
from urllib.parse import quote, urlsplit

from console import line, tint


def link(label, url):
    print(f"  {label:<31} {tint(url, '36;4')}", flush=True)


def section(title):
    print("\n" + tint(title, "1;35"), flush=True)


def billing_links():
    section("AWS costs · entire signed-in account")
    base = "https://console.aws.amazon.com/costmanagement/home#/"
    link("Billing dashboard", "https://console.aws.amazon.com/costmanagement/")
    link("Cost Explorer", base + "cost-explorer")
    link("Monthly bills", "https://console.aws.amazon.com/billing/home#/bills")
    link("Budgets and alerts", base + "budgets/overview")
    print(
        "  AWS refreshes billing data at least daily. Charges can appear after teardown."
    )


def port():
    value = os.environ.get("STUDIO_DASHBOARD_PORT", "8000")
    if not value.isascii() or not value.isdigit() or not 1024 <= int(value) <= 65535:
        raise SystemExit("Choose STUDIO_DASHBOARD_PORT between 1024 and 65535.")
    return str(int(value))


def show_links(values, cfg, account):
    site = values.get("site_url", "").rstrip("/")
    if not site:
        raise SystemExit(
            "Terraform has no site URL in this workspace. Run make up to finish the deployment."
        )
    stack, region = cfg["stack"], cfg["region"]
    resources = values.get("console_resources", {})
    instance = values.get("cluster_instance_id")
    console = f"https://{region}.console.aws.amazon.com"

    def home(service):
        return f"{console}/{service}/home?region={region}"

    def lambda_url(name):
        return home("lambda") + "#/functions/" + quote(name, safe="")

    section("Open the studio")
    for label, path in (
        ("Live website", ""),
        ("Portfolio CMS", "/studio-editor"),
        ("Booking organizer", "/reservations#ownerTools"),
        ("Guest reservations", "/reservations"),
        ("System Dashboard", "/system-dashboard"),
        ("Open Wall", "/wall"),
    ):
        link(label, site + path)
    print(
        "  CMS and organizer · enter the key from make owner-key. There is no username."
    )
    print("  WSL clipboard shortcut · make owner-key | clip.exe")
    section("Kubernetes · private cluster browser")
    if values.get("dashboard_host"):
        link("Headlamp · after starting tunnel", "http://localhost:" + port())
        print(
            "  Run make kube-dashboard in a WSL terminal. Copy its one-hour viewer token and keep the terminal open."
        )
    else:
        print(
            "  Run make up once to enable private dashboard access, then make kube-dashboard."
        )
    billing_links()
    section(f"AWS console · sign in to {account} · {region}")
    link("All running EC2 instances", home("ec2") + "#Instances:instanceState=running")
    if instance:
        link(
            "K3s control · " + resources.get("zone", region),
            home("ec2") + "#InstanceDetails:instanceId=" + instance,
        )
    for index, worker in enumerate(values.get("cluster_worker_ids", []), 1):
        link(
            f"K3s worker {index}", home("ec2") + "#InstanceDetails:instanceId=" + worker
        )
    database = resources.get("database", stack)
    link(
        "Aurora database", home("rds") + "#database:id=" + database + ";is-cluster=true"
    )
    if resources.get("db_secret"):
        name = resources["db_secret"].split(":secret:", 1)[-1].rsplit("-", 1)[0]
        link(
            "Database password",
            f"{console}/secretsmanager/secret?region={region}&name="
            + quote(name, safe=""),
        )
    print(
        "  Database · studio  |  User · "
        + resources.get("db_user", "studio_app")
        + "  |  Password · RDS-managed secret in Secrets Manager."
    )
    api = resources.get("api") or (urlsplit(site).hostname or "").split(".")[0]
    link(
        "HTTP API Gateway",
        f"{console}/apigateway/main/api-detail?region={region}&api={api}",
    )
    if resources.get("node_vpc"):
        link("K3s VPC", home("vpc") + "#VpcDetails:VpcId=" + resources["node_vpc"])
    functions = resources.get(
        "functions",
        {
            "app": values.get("web_function", stack + "-web"),
            "mail": stack + "-notifications",
            "report": stack + "-health-report",
        },
    )
    section("Application, mail and scheduled jobs · AWS console")
    for key, label in (
        ("app", "Web / CMS Lambda"),
        ("mail", "Mail delivery Lambda"),
        ("report", "Daily report Lambda"),
    ):
        link(label, lambda_url(functions[key]))
    log_group = "/aws/lambda/" + functions["mail"]
    link(
        "Mail delivery logs",
        home("cloudwatch")
        + "#logsV2:log-groups/log-group/"
        + quote(log_group, safe="").replace("%", "$25"),
    )
    link("SES sending dashboard", home("ses") + "#/account")
    link("SES sender identities", home("ses") + "#/identities")
    link("EventBridge schedules", home("scheduler") + "#schedules")
    schedules = resources.get(
        "schedules", {"mail": stack + "-mail", "report": stack + "-report"}
    )
    print(
        f"  Default schedule group · {schedules['mail']} (reminders) and {schedules['report']} (daily report)"
    )
    link(
        "Owner key · Parameter Store",
        f"{console}/systems-manager/parameters/{quote('/' + stack + '/owner', safe='')}/description?region={region}",
    )
    print(
        "  Mail uses the Lambda role and SES. Sender · "
        + (cfg["sender_email"] or "disabled")
        + ". Check delivery with make verify-email."
    )
    print(
        "  Redis is internal to K3s. View its workload in Headlamp. Stripe setup, when needed · make deposits."
    )


def dashboard(cfg, instance, host):
    if not sys.stdin.isatty() or not sys.stdout.isatty():
        raise SystemExit(
            "Run make kube-dashboard in a private interactive terminal to see the login token."
        )
    if not shutil.which("session-manager-plugin"):
        raise SystemExit(
            "Install the AWS Session Manager plugin inside WSL, then rerun make kube-dashboard.\n"
            "Ubuntu: https://docs.aws.amazon.com/systems-manager/latest/userguide/install-plugin-debian-and-ubuntu.html\n"
            "macOS: https://docs.aws.amazon.com/systems-manager/latest/userguide/install-plugin-macos-overview.html"
        )
    local = port()
    base = [
        "aws",
        "--region",
        cfg["region"],
        "ssm",
        "start-session",
        "--target",
        instance,
    ]
    line(
        "Starting the private dashboard on the control node and requesting a viewer token."
    )
    subprocess.run(base + ["--document-name", cfg["stack"] + "-dashboard"], check=True)
    line(
        f"Open http://localhost:{local} in Windows once AWS prints 'Port opened'. Paste the token. Ctrl+C closes the tunnel.",
        "ok",
    )
    subprocess.run(
        base
        + [
            "--document-name",
            "AWS-StartPortForwardingSessionToRemoteHost",
            "--parameters",
            json.dumps(
                {"host": [host], "portNumber": ["30466"], "localPortNumber": [local]}
            ),
        ],
        check=True,
    )
