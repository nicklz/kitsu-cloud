# Before you deploy

Run `make install` in the extracted Liz-Open-Studio folder. On a machine without a working Make command, run `bash install.sh`. The installer checks Python, Node and npm, Terraform, and AWS CLI. Compatible installations are reused. Each missing download has its own progress line and publisher link.

1. **An AWS account and deployment role.** Use an account where you can provision EC2, VPC, RDS, API Gateway, Lambda, SES, Scheduler, IAM, SSM and CloudWatch. Your account administrator can assign a role. [AWS console](https://console.aws.amazon.com/)
2. **AWS sign-in.** The installer first checks the existing CLI login. Choose a named profile, browser sign-in, or hidden access-key entry if prompted. For browser sign-in, get the access portal URL and Identity Center region from your administrator. The deployment itself uses N. Virginia. [AWS sign-in guide](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html)
3. **If you use keys.** Your access portal offers an access key ID, secret, and session token for the selected role. An IAM user can create a CLI key in IAM → Users → Security credentials. Copy its secret at creation. The installer reads keys privately for this run. [IAM guide](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html)
4. **An inbox for outgoing reminders.** Supply the sender you control. Click AWS’s verification email if the sender is new. Use `make verify-email` to check it. Public guests need SES production access in us-east-1. [SES identities](https://us-east-1.console.aws.amazon.com/ses/home?region=us-east-1#/identities) · [Request production access](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html)
5. **Organizer access.** The stack generates this key. Run `make owner-key` and paste the result into the organizer area on the Reservations page.
6. **Optional Stripe deposits.** After deployment, `make deposits` prints the webhook endpoint and events, then prompts privately for a Stripe API secret and the endpoint signing secret. Ordinary bookings and AWS reminders use no Stripe credentials. [Stripe keys](https://docs.stripe.com/keys) · [Webhook setup](https://docs.stripe.com/webhooks)

Run `make guide` to reopen the terminal instructions whenever you need them.

## Booking invitations

The built-in studio calendar controls availability, reservations and guest changes. The verified SES sender acts as the organizer on emailed .ics files. Configure outgoing mail during `make install`, then run `make verify-email` and `make test-email` to check the sender and submit a sample invitation to the SES simulator. To check how an inbox displays the attachment, book a test session with a verified recipient in the SES sandbox or a recipient allowed by your production SES account. Reschedule and cancel from the private reservation link to receive the corresponding updates.
