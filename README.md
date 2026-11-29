# Liz’s Open Studio

A light-mode portfolio about painting and cloud operations. The three working projects are Open Wall, System Dashboard and Face-Painting Reservations.

## Project layout

| Folder | Contents |
| --- | --- |
| `application/` | Website and artwork, Node.js API and CMS, SQL migrations, Lambda handlers, cluster collector, build tooling and application tests |
| `infra/` | Terraform modules, Kubernetes manifests, installation and release scripts, and installer tests |

Run the Make commands from the project root. The build writes the website, downloadable source and three Lambda packages to `dist/`.

## One-command AWS installation

On an existing WSL deployment, unpack the updated source into the **original checkout** and run `make up`. Keep its private `.studio/` and Terraform state in place. For a new checkout, open Ubuntu in the folder containing `Makefile` and run:

```sh
make install
```

On a Mac or Ubuntu installation without a working Make command, use `bash install.sh` from the same folder. WSL2 Ubuntu also works with this entry point. Current Intel/AMD 64-bit and ARM64 platforms are supported. Downloads require internet access and OS packages may request the machine administrator password. The installer reuses working tools, installs missing dependencies, accepts an existing AWS login or guides you through authentication, then shows the account and resources before deployment. A personal AWS console login works with the installer. Email delivery requires an SES sender. See [the input guide](SETUP.md).

The build runs locally. Terraform creates a **us-east-1** stack with one **t3.medium** running a real single-node K3s cluster, a 20 GiB gp3 root disk, a public IPv4 address for outbound access, private Aurora PostgreSQL Serverless v2, API Gateway, application and mail Lambdas, scheduled jobs, IAM roles, logs and encrypted parameters. The web application runs on Lambda. The Kubernetes cluster runs the Node.js collector and its private in-cluster Redis cache. The database initializer creates tables and indexes and up to three labeled example reservations on a fresh database. Samples never send mail. Subsequent installs preserve existing bookings. Readiness checks exercise the guest catalog and wait up to twelve minutes (twenty when extra workers are requested) for an actual Ready-node sample. `make status` checks again if bootstrap takes longer.

| Command | Result |
| --- | --- |
| `make help`, `make guide` | Open the command palette or the illustrated setup instructions |
| `make install`, `make login` | Set up and deploy, or renew a personal AWS login without deploying |
| `make up` | Build and auto-apply with the saved settings, print live links, check readiness |
| `make up configure`, `make down configure` | Select a profile, review settings and confirm the requested operation |
| `make links`, `make kube-dashboard` | Reprint application, AWS and billing links, or start the private Headlamp browser tunnel |
| `make plan`, `make doctor` | Preview AWS changes or check tools and sign-in |
| `make status`, `make seed` | Inspect the deployment or rerun the idempotent initializer |
| `make verify-email`, `make test-email` | Inspect SES readiness or invoke the deployed Lambda against the AWS mailbox simulator |
| `make owner-key`, `make deposits` | Retrieve the private organizer key or configure optional payment secrets |
| `make down` | Immediately destroy the stack and its data without confirmation. Keep settings for the next up |
| `make reset` | Confirm the stack name, destroy, rebuild, and reseed |
| `make dev`, `make test`, `make build` | Start locally, run tests, or build the website, downloadable source and three Lambda ZIPs |
| `make clean` | Remove generated build output; retain Terraform state and locally installed tools |

A working local profile such as `liz` is reused. To choose explicitly, use `AWS_PROFILE=liz make install`. For unattended first setup, provide valid credentials, `SES_FROM_EMAIL` (or `STUDIO_BOOKING_ONLY=1`) and `STUDIO_AUTO_APPROVE=1`. Daily up and down commands run without confirmation. Set `STUDIO_STACK` on the first install to select a unique name. Switch projects or accounts in a separate checkout. Regular terminal output uses color and icons. Set `NO_COLOR=1` to disable color, `STUDIO_PLAIN=1` for plain labels, or `STUDIO_COLOR=always` to force ANSI styling in compatible logs.

Keep this checkout, `.studio/deployment.json` and the Terraform state (normally `infra/terraform/studio/terraform.tfstate` on new installations) secure and backed up. Terraform state can contain secrets. Teardown needs the original state and AWS account. A successful `make down` removes stack-owned identities, schedules, networking, VM/disk, logs and the database without a final snapshot. Pre-existing identities, AWS sign-in profiles, external account approvals and external Stripe objects retain their own lifecycles. Local private settings and Terraform state are excluded from public downloads.

### Upgrading an existing AWS installation

Update the original checkout and retain its private `.studio/` folder and Terraform state. On installations with state under `ops/stack/`, the Make commands use that state in place from the reorganized Terraform module. A fresh installation stores state under `infra/terraform/studio/`. Run `make plan` to review the upgrade. Preserve any hand-written variable files by placing them in the new module before planning. Terraform state and credentials are excluded from the downloadable ZIP.

If you separately deployed the optional report-only module under `ops/aws/`, keep its state too. For an in-place upgrade initialize the moved module once before running its plan. Select the same Terraform workspace used by that deployment.

```sh
terraform -chdir=infra/terraform/report init -backend-config=path=../../../ops/aws/terraform.tfstate -backend-config=workspace_dir=../../../ops/aws/terraform.tfstate.d
```

## Portfolio CMS and artwork

Open **Portfolio editor** in the footer (or visit `/studio-editor`). Sign in with the generated organizer key from `make owner-key`. The AWS web API and CMS use Node.js 24, and the editor stores its records in the application database. Edit introductions, the biography, résumé, project cards, botanical gallery captions and social metadata. Save a private draft, preview it, then publish it. The last six editions can each be restored into a draft. Publishing refreshes the active process immediately; other running instances refresh within a minute. The cover, biography and résumé use Lorem ipsum until Liz supplies her text. The illustrations, letterforms and three hand-lettered botanical prints are original project artwork. The visitor can open the gallery plates, pause the sakura petals in the footer, or use the operating system’s reduced-motion setting. A separately hosted portfolio has its own database and CALENDAR_ADMIN_TOKEN runtime secret.

## Cluster sizing and Redis

The standard installation uses one K3s server. To add a worker run `STUDIO_WORKERS=1 make up`; for two workers use `STUDIO_WORKERS=2 make up`. To return to a single node run `STUDIO_WORKERS=0 make up`. Each extra worker is a billable t3.medium with a disk and public IPv4 for outbound access. Worker nodes join over the VPC. Adding workers increases workload capacity; the control plane is still a single server. The example dashboard can be explored for free with `make dev`. Connected readings always come from observations.

Redis runs as an internal Kubernetes service with a bounded memory budget. The collector caches Kubernetes version discovery and briefly retains timestamped observations for retry after a transient publishing failure. Live measurements come from Kubernetes. Redis is disposable. Confirmed bookings and CMS editions live in the database. The local dashboard shows example metrics until a real collector is connected.

## Reservations

The studio manages its own calendar. Guests choose a butterfly portrait, private party or group workshop. Each has its own public booking link and embed code. Month, week, day and agenda views show open times in the chosen time zone. Email is required and phone is optional. Guests can select class places, offer design notes, share a venue, cancel, reschedule and add a calendar event. The private management URL also displays payment status for experiences with a deposit.

The organizer configures individual, group, round-robin and collective experiences, host assignments, duration, start intervals, buffers, daily caps, minimum notice, booking horizon, weekly availability, recurring blocks and date-specific hours. The organizer can search reservations, export CSV, inspect totals, build scheduling polls and publish the winning time. Busy-time imports accept supported iCalendar exports; replacing a file refreshes that snapshot. A revocable private ICS feed publishes busy intervals without contact details.

A database transaction checks availability and version guards, reserves places and writes notification jobs together. Confirmations, reschedules and cancellations wake the mail Lambda immediately. Each appointment email includes a portable .ics attachment. Changes reuse the appointment ID and advance its revision, so compatible calendar apps can update or cancel the original event. Guests can also download the file from their private booking page. The management link stays in the email body. A scheduled Lambda sweeps every **15 minutes** by default for retries and configurable **24-hour / one-hour** reminders or next-day follow-up. Reminder emails carry the current appointment file. Follow-up thank-you emails contain the visit details. Reminders run on the first successful sweep after they become due. Stale revisions and expired leases are suppressed. SES acceptance followed by a worker crash before acknowledgement can produce a duplicate. Failed deliveries back off up to eight attempts. Use `make verify-email` and `make test-email` after verifying the sender. The SES sandbox restricts delivery to verified recipients and the simulator. Production access is an AWS account approval. [SES production access](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html)

Optional deposits use Stripe Checkout, signed webhooks and idempotent reconciliation. Activate them with `make deposits` and give an experience a USD-cent amount in the organizer. Reservations are confirmed before optional payment. Deposits follow a reschedule. Paid cancellations go to manual refund review in Stripe.

## Costs and local development

Use `make dev` and open http://localhost:5173 for a local SQLite studio with no AWS usage. For the local editor or organizer, run `make local-key` and enter the generated local key. A supplied CALENDAR_ADMIN_TOKEN takes precedence. `STUDIO_DB` selects the SQLite file and `PORT` selects its port. Artwork, share cards and the calligraphy font are bundled. Each project has server-rendered metadata and a distinct 1200 × 630 sharing image.

At the default size, the AWS deployment bills one always-on medium EC2 instance, disk, public IPv4 and any applicable storage, requests, active database time and mail. It uses a single node without an EKS control-plane fee or NAT gateway. Aurora is capped at two ACUs and can pause after five eligible idle minutes. Cluster sampling and the mail sweep wake the database and can materially affect cost. Use `make down` when finished. Confirm costs in the AWS account before leaving it running. [AWS Pricing Calculator](https://calculator.aws/)

The hosted portfolio and an AWS installation have separate databases. To point an existing hosted booking page at AWS, set its server-side CALENDAR_API_ORIGIN to the AWS HTTPS origin and plan the data cutover separately. For Stripe use the AWS booking page directly so a returning guest stays on the same origin. Existing bookings and management links do not migrate automatically.

### Verify the System Dashboard

The EC2 node finishes installing K3s after Terraform returns. Run these commands from the project root with the deployer's AWS profile. The EC2 status check confirms the machine is reachable by AWS. A freshly published sample confirms the Kubernetes Job, its publisher credentials, the API and database are working together.

```bash
INSTANCE=$(terraform -chdir=infra/terraform/studio output -raw cluster_instance_id)
URL=$(terraform -chdir=infra/terraform/studio output -raw site_url)
aws ec2 wait instance-status-ok --region us-east-1 --instance-ids "$INSTANCE"
curl -fsS "$URL/api/cluster" | python3 -c '
import json, sys, time
rows = json.load(sys.stdin)["samples"]
fresh = [r for r in rows if 0 <= time.time() - r["taken"] < 1200 and any(n["ready"] for n in r["nodes"])]
if not fresh:
    sys.exit("Waiting for a fresh Ready node sample. Retry after the node finishes setup.")
print("Latest Ready node sample:", time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime(fresh[-1]["taken"])))
'
```

The bootstrap publishes an initial sample and schedules additional samples every 15 minutes. If the first sample is delayed, read the boot console with the same AWS profile. The setup service retries package downloads, cluster startup and the initial publish after failures.

```bash
aws ec2 get-console-output --region us-east-1 --instance-id "$INSTANCE" --latest --output text --query Output
```

Publish a replacement app or collector with `make up`. Updating the userdata or tracked Ubuntu AMI replaces this disposable node. Reservations and telemetry history live in Aurora. The root volume is deleted when the node terminates.

## Open Wall

Each completed stroke is validated and saved once by its random ID. Readers poll an incremental event cursor every four seconds while viewing the wall. Undo appends an event belonging to the same painter. Limits are 60 writes per network address per minute and 2,400 strokes per daily canvas. The server stores a daily digest of the address for throttling. The wall opens a blank canvas at midnight UTC. Older events are eligible for cleanup after seven days. PNG exports stay on the visitor's device. The daily challenge uses a reproducible digital pigment mix and saves a personal best in the browser.

The hero illustrations are original generated art for this project. Liz can replace application/web/{home,wall,system,booking}.webp and their matching og-*.jpg share images with her own paintings.

## Connect an independently managed Kubernetes installation

The AWS installer already configures its own collector and Redis. For a different cluster, select its kubectl context and dedicate a separate backend to it. Set the backend’s CLUSTER_TOKEN to a private random value. Treat the same value as a secret when configuring the collector. It publishes node aliases, capacity, health, pod counts, restarts and cache counters. Public samples omit node names, pod names and network addresses.

Create the namespace, ConfigMap, two secrets and workloads from the project root. STUDIO_URL is the portfolio’s reachable HTTPS origin and CLUSTER_TOKEN is the backend secret in the current shell. The Redis secret is generated once. Existing Redis credentials are preserved.

```sh
kubectl create namespace studio-monitor --dry-run=client -o yaml | kubectl apply -f -
kubectl -n studio-monitor create configmap studio-node-collector --from-file=collector.mjs=application/collector/collector.mjs --dry-run=client -o yaml | kubectl apply -f -
printf 'STUDIO_URL=%s\nCLUSTER_TOKEN=%s\n' "$STUDIO_URL" "$CLUSTER_TOKEN" | kubectl -n studio-monitor create secret generic studio-publisher --from-env-file=/dev/stdin --dry-run=client -o yaml | kubectl apply --server-side -f -
if [ -z "$(kubectl -n studio-monitor get secret studio-cache-auth --ignore-not-found -o name)" ]; then
  python3 -c 'import secrets,sys; sys.stdout.write(secrets.token_hex(32))' | kubectl -n studio-monitor create secret generic studio-cache-auth --from-file=password=/dev/stdin
fi
kubectl apply -f infra/kubernetes/cache.yaml
kubectl -n studio-monitor rollout status deployment/studio-redis
kubectl apply -f infra/kubernetes/kubernetes.yaml
kubectl -n studio-monitor create job --from=cronjob/studio-sampler "studio-manual-$(date +%s)"
```

The cluster needs a CNI that enforces Kubernetes NetworkPolicy and the Kubernetes resource metrics API for utilization. Redis uses a password as well as pod-level access restrictions. Missing utilization appears as unavailable. A new sample is scheduled every 15 minutes. The default AWS stack configures these components automatically.

## Daily AWS report

EventBridge Scheduler invokes a Python Lambda at 00:10 UTC each day. Lambda reads the previous UTC date’s samples and publishes peak CPU, peak memory, count of observations with an unready node, and missing 15-minute intervals. With zero samples, the report shows 96 missing intervals and unknown peaks. Missing CPU/memory inputs are excluded from peak calculations. A retry uses the original scheduled timestamp and upserts the same report.

Terraform under infra/terraform/report creates the schedule, 128 MB Lambda, execution roles and a seven-day log group. It uses Liz’s existing cluster and requires no EKS cluster, NAT gateway, VM or AWS database. This report-only Terraform module is for linking a separately hosted portfolio. The root Makefile already provisions the health report for the AWS site. Account pricing depends on usage.

1. Choose a new random REPORT_TOKEN, distinct from CLUSTER_TOKEN. Set it as a backend secret. In us-east-1 create a **standard SecureString** SSM parameter at /liz-studio/report-token containing the same value, using the default SSM key. Terraform reads only its name. With a customer-managed key, grant the Lambda role decrypt permission for that key.
2. Use AWS credentials for Liz’s chosen development account. Review the plan before applying. The region is fixed to us-east-1.

```sh
cd infra/terraform/report
terraform init
terraform plan -var="studio_url=$STUDIO_URL" -out=report.plan
terraform apply report.plan
```

3. After collecting a day of data, invoke the Lambda from its AWS test console with a scheduledTime ISO timestamp for the next day, for example {"scheduledTime":"2026-11-27T00:10:00Z"}. Use a date within the retained sample window. The resulting report appears in System Dashboard under Connected cluster. Recent reports remain visible even when the collector is offline.

To remove AWS resources, review a destroy plan for this Terraform directory. Remove the separately managed SSM parameter and Kubernetes resources if retiring the integration.

