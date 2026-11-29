# Set up Liz’s studio in WSL

## On the laptop that already runs the studio

Unzip the updated project **over the existing kitsu-cloud checkout**. Keep its private `.studio/` directory, Terraform state, workspace and provider lock file. Open Ubuntu in Windows Terminal, change to that same checkout and run:

```bash
make up
```

The terminal prints the AWS account, region, workspace and node count, streams the build and Terraform apply, then prints the deployed HTTPS address and links to the CMS, organizer, Kubernetes, email and AWS costs. Ctrl+click a URL in Windows Terminal to open it. Run `make links` to print them again without building, applying or waiting for health checks.

| Command | What happens |
| --- | --- |
| `make install` | Checks or installs compatible tools in WSL. On first setup, chooses sign-in, sender and worker count and confirms deployment. An existing configured installation reuses its settings. |
| `make up` | Builds the app and runs Terraform apply with automatic approval. A valid local session and saved setup are sufficient. |
| `make up configure` | Selects a profile, lets you change the sender and worker count, then asks before applying. Enter keeps the displayed values. |
| `make down` | Immediately destroys the recorded stack, including the Aurora database, bookings, artwork stored in the database and CMS edits. Terraform skips the final database snapshot. Local settings remain available for the next `make up`. |
| `make down configure` | Selects a profile, shows the recorded account and stack, and asks you to type the stack name before destroying it. |
| `make login` | Signs in or renews a session without deploying. |
| `make plan` | Previews Terraform changes. |
| `make status` | Prints links and checks live database, EC2, calendar and collector health. |
| `make kube-dashboard` | Starts the private Kubernetes browser session. |
| `make owner-key` | Prints the installation’s generated CMS and booking organizer key. |

The configure commands also accept `make up-configure` and `make down-configure`. A direct shell invocation uses `bash install.sh up-configure` or `bash install.sh down-configure`.

## First sign-in on a personal AWS account

1. Open Ubuntu in Windows Terminal. Run `aws configure list-profiles` there to see which profiles WSL can use. Windows and Ubuntu normally have separate AWS configuration directories. If the AWS tools are missing, `bash install.sh` bootstraps them.
2. Run `make install`. For an existing working profile such as `liz` or `Liz`, the installer reuses it. You can select a specific profile with `AWS_PROFILE=Liz make install` (match the spelling in the list). It checks the account with `aws sts get-caller-identity` before Terraform runs.
3. For a new personal account, choose **Sign in with a personal AWS account in the browser** and name the profile `liz`. In WSL the installer runs `aws login --remote`: open its URL in Windows, sign in, and paste the authorization code back into the waiting Ubuntu terminal. AWS CLI 2.32 or newer supports this workflow. Use a development IAM user or role with the AWS-managed **SignInLocalDevelopmentAccess** policy and deployment permissions for this stack’s services. The sign-in policy grants local login only. [IAM users](https://console.aws.amazon.com/iam/home#/users) · [Sign-in policy](https://docs.aws.amazon.com/aws-managed-policy/latest/reference/SignInLocalDevelopmentAccess.html) · [AWS personal console login](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html)
4. To use an existing IAM access key instead, run `aws configure --profile liz` in WSL and select that profile during setup. AWS stores the supplied keys locally. The installer also supports hidden, one-run key entry and an optional organization SSO flow. Keep credentials on the laptop. [AWS named profiles](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-files.html)
5. Choose a sender address you control, or enter `off` to use bookings without sending email. Leave workers at `0` for the standard single K3s node. Review the account and billable footprint on screen before confirming the first deployment.

One-run AWS credentials and explicit profile environment variables take precedence over a saved profile. For an older installation with no recorded profile, the installer looks for `liz` case-insensitively, then `default`, then a sole configured profile or the active AWS credential chain. Use `make up configure` to choose between several other profiles. Only the profile name is saved to the project. AWS manages the session in WSL. When a personal session expires, run `make login`, choose personal browser sign-in, then retry the original command. The direct equivalent with a system AWS CLI is `aws login --profile liz --region us-east-1 --remote`.

## Where to sign in

| Destination in `make links` | Access |
| --- | --- |
| Website, Open Wall, guest reservations, System Dashboard | Public site links from Terraform’s live API Gateway URL |
| Portfolio CMS and booking organizer | Paste the result of `make owner-key`. Both use the same installation-specific key and have no username. To copy it to the Windows clipboard, run `make owner-key | clip.exe`. For `make dev`, use `make local-key` instead. |
| Kubernetes cluster browser | Run `make kube-dashboard` in WSL. It installs the AWS tunnel client locally on supported Ubuntu machines, prepares Headlamp on first use, and prints a one-hour, read-only Kubernetes token. Once AWS reports the port is open, visit **http://localhost:8000** in Windows, select the cluster if prompted and paste your token. Keep the terminal open. Ctrl+C disconnects. Use `STUDIO_DASHBOARD_PORT=8001 make kube-dashboard` if the local port is busy. |
| Mail backend | Open the notification Lambda, its CloudWatch log group, the reminder schedule or SES. AWS console sign-in provides access. The Lambda uses an IAM role to send mail. |
| Aurora database | The database is `studio`; the master user is `studio_app`. Open the database password link in Secrets Manager and choose **Retrieve secret value**. The database is private. |
| Billing, Cost Explorer, monthly bills and budgets | Sign in to the AWS account printed by Make. These show account-wide usage. Billing updates at least daily. IAM users may need billing access activated and billing read permissions. [AWS Billing](https://console.aws.amazon.com/costmanagement/) · [Billing access setup](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/billing-getting-started.html) |

The Kubernetes project recommends Headlamp for new dashboard installations. This setup uses the existing EC2 control node and AWS Session Manager. The security groups keep the dashboard port closed to the internet. The standard Ubuntu AWS image includes the SSM agent. On a fresh node allow a few minutes for K3s and SSM registration. If AWS reports TargetNotConnected, check that the control node is online in Systems Manager, rerun `make up` to apply the session policy, then retry. A restricted operator role needs Session Manager access to the node, the stack’s dashboard session document, and AWS-StartPortForwardingSessionToRemoteHost. [Kubernetes dashboard guidance](https://kubernetes.io/docs/tasks/access-application-cluster/web-ui-dashboard/) · [AWS Session Manager](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-sessions-start.html)

## Email and optional payments

Verify the sender through the email AWS sends. `make verify-email` checks identity verification and SES production access. `make test-email` invokes the deployed notification Lambda against the AWS mailbox simulator. SES sandbox accounts can send to verified recipients and simulator addresses. For public guest emails, request SES production access in N. Virginia. [SES identities](https://us-east-1.console.aws.amazon.com/ses/home?region=us-east-1#/identities) · [Production access](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html)

`make deposits` displays the actual Stripe webhook URL and prompts privately for the optional Stripe secrets. [Stripe API keys](https://dashboard.stripe.com/apikeys) · [Webhook setup](https://docs.stripe.com/webhooks)

## Booking invitations

The built-in studio calendar controls availability, reservations and guest changes. The verified SES sender acts as the organizer on emailed .ics files. Configure outgoing mail during `make install`, then run `make verify-email` and `make test-email` to check the sender and submit a sample invitation to the SES simulator. To check how an inbox displays the attachment, book a test session with a verified recipient in the SES sandbox or a recipient allowed by your production SES account. Reschedule and cancel from the private reservation link to receive the corresponding updates.
