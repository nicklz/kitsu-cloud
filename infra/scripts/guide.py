"""Inline, terminal-friendly instructions for the actual values setup needs."""

import os
import sys
from urllib.parse import urlsplit
from console import line, tint

GUIDES = {
    "account": (
        "AWS deployment account",
        [
            "Have an AWS account and a role that can provision EC2/VPC, IAM, RDS, API Gateway, Lambda, SES, Scheduler, SSM and CloudWatch.",
            "For a company account, ask its administrator for an assigned role and access portal. Terraform creates the app’s runtime roles.",
        ],
        [
            ("AWS account console", "https://console.aws.amazon.com/"),
            (
                "Create an AWS account",
                "https://aws.amazon.com/resources/create-account/",
            ),
        ],
    ),
    "profile": (
        "Existing AWS profile",
        [
            "Pick a name printed by the installer. To see the same names yourself, run aws configure list-profiles.",
            "To reuse one next time, run AWS_PROFILE=your-profile make install.",
        ],
        [
            (
                "AWS profile guide",
                "https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-files.html",
            )
        ],
    ),
    "sso": (
        "Browser sign-in · IAM Identity Center",
        [
            "Get your AWS access portal start URL and Identity Center region from your invitation or administrator.",
            "Enter those in the AWS wizard, authorize in the browser, then choose your account and role. The sign-in region can differ from the studio’s us-east-1 deployment region.",
        ],
        [
            (
                "AWS browser sign-in guide",
                "https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html",
            )
        ],
    ),
    "keys": (
        "Access keys · hidden input",
        [
            "For temporary keys, open your AWS access portal, select the account and role, then Access keys. Copy the access key ID, secret access key and session token.",
            "For an IAM user, open IAM → Users → your user → Security credentials → Create access key → Command Line Interface. Copy the key ID and one-time secret. Leave session token empty for this type.",
            "Use a deployment role or IAM user. Keep the values in this terminal. They are discarded when this command exits.",
        ],
        [
            ("IAM users", "https://console.aws.amazon.com/iam/home#/users"),
            (
                "AWS access key instructions",
                "https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_access-keys.html",
            ),
        ],
    ),
    "sender": (
        "Email sender · required for reminders",
        [
            "Enter an inbox you control, such as bookings@your-domain.com. Terraform requests verification for a new address in N. Virginia.",
            "Open the AWS verification message in that inbox. If the domain already has a verified SES identity, you can use an address at that domain.",
            "The mail Lambda uses its AWS role. You do not need an SMTP password or an email-provider API key.",
        ],
        [
            (
                "SES identities · us-east-1",
                "https://us-east-1.console.aws.amazon.com/ses/home?region=us-east-1#/identities",
            ),
            (
                "Identity verification guide",
                "https://docs.aws.amazon.com/ses/latest/dg/creating-identities.html",
            ),
        ],
    ),
    "production": (
        "Deliver email to public guests",
        [
            "Open SES Account dashboard in us-east-1. If the account is in the sandbox, choose Request production access and describe the transactional booking emails.",
            "After AWS approves the request, run make verify-email. To check the sender earlier, use make test-email with the AWS success simulator.",
        ],
        [
            (
                "SES account dashboard",
                "https://us-east-1.console.aws.amazon.com/ses/home?region=us-east-1#/account",
            ),
            (
                "Production access guide",
                "https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html",
            ),
        ],
    ),
    "deposits": (
        "Stripe deposits · optional",
        [
            "Start in a Stripe sandbox. Open Developers → API keys and copy a secret key or a restricted key with Checkout Sessions read/write access.",
            "In Workbench → Webhooks, add the HTTPS endpoint printed below. Subscribe to checkout.session.completed, checkout.session.expired, checkout.session.async_payment_succeeded and checkout.session.async_payment_failed.",
            "Reveal the endpoint’s signing secret (whsec_…). Use keys and an endpoint from the same Stripe account and mode. Booking works without enabling deposits.",
        ],
        [
            ("Stripe API keys", "https://dashboard.stripe.com/apikeys"),
            ("Key guide", "https://docs.stripe.com/keys"),
            ("Webhook setup", "https://docs.stripe.com/webhooks"),
        ],
    ),
    "owner": (
        "Organizer access · generated automatically",
        [
            "Run make owner-key from this same checkout with its AWS identity. Use it in Reservations → Organizer calendar or the Portfolio editor linked in the footer.",
            "The organizer can manage guest details and schedules. Keep the key private.",
        ],
        [
            (
                "AWS Parameter Store",
                "https://us-east-1.console.aws.amazon.com/systems-manager/parameters?region=us-east-1",
            )
        ],
    ),
}


def guide(topic):
    title, steps, links = GUIDES[topic]
    line(title, "step")
    for i, step in enumerate(steps, 1):
        print("   " + tint(str(i) + ".", "33") + " " + step, file=sys.stderr)
    for name, url in links:
        if urlsplit(url).scheme != "https":
            raise ValueError("Only HTTPS help links are allowed")
        # Keep literal URLs for screen readers, CI and terminals without hyperlink support.
        print(
            "   " + tint("↗ " + name, "36") + "  " + tint(url, "34;4"), file=sys.stderr
        )


if __name__ == "__main__":
    for topic in GUIDES:
        guide(topic)
