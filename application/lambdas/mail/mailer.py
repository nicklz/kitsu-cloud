"""Booking notifications for Liz's Studio, delivered through Amazon SES in us-east-1."""

import datetime as dt
import hashlib
import json
import os
import re
import urllib.request
from email.message import EmailMessage
from email.policy import SMTP
from html import escape
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from invitations import invitation

REGION = "us-east-1"
SIMULATOR = "success@simulator.amazonses.com"

# Durable jobs from older installations keep their original event names.
MESSAGES = {
    "confirmed": ("Reservation confirmed", "Your session is booked.", "Manage reservation"),
    "rescheduled": ("Reservation rescheduled", "Your new session time is confirmed.", "View updated reservation"),
    "cancelled": ("Reservation cancelled", "Your reserved time has been released.", "View cancellation"),
    "reminder24": ("Face-painting reminder", "Here are the details for your upcoming session.", "View reservation"),
    "reminder1h": ("Your session starts soon", "Your face-painting appointment is coming up.", "View reservation"),
    "followup": ("Thank you for visiting", "Thank you for spending time in the studio. Here are the details of your visit.", "View session details"),
}
ALIASES = {
    "reminder": "reminder24",
    "reminder24h": "reminder24",
    "reminder_24h": "reminder24",
    "reminder_1h": "reminder1h",
    "follow-up": "followup",
    "follow_up": "followup",
}


def clean_text(value, maximum=180):
    """Keep guest-supplied text on one line in subjects and text labels."""
    if not isinstance(value, str):
        return ""
    return " ".join(value.split())[:maximum]


def private_link(origin, job):
    base = urlsplit(origin)
    if (
        base.scheme != "https"
        or not base.hostname
        or base.username is not None
        or base.password is not None
        or base.query
        or base.fragment
        or base.path not in ("", "/")
    ):
        raise ValueError("The email origin must be an HTTPS site origin.")
    url = origin.rstrip("/") + "/reservations"
    if job.get("simulator") is True:
        return url
    token = job.get("token")
    if not isinstance(token, str) or not re.fullmatch(r"[a-f0-9]{64}", token):
        raise ValueError("Invalid booking management token.")
    return url + "#manage=" + token


def render(job, origin):
    """Return the SES subject, plain text and self-contained, image-free HTML."""
    kind = ALIASES.get(job["type"], job["type"])
    title, intro, action = MESSAGES[kind]
    service = clean_text(job.get("serviceTitle")) or "Face painting"
    location = clean_text(job.get("location"), 250)
    guests = job.get("partySize")
    zone = ZoneInfo(job["zone"])
    start = dt.datetime.fromtimestamp(job["start"], zone)
    end = dt.datetime.fromtimestamp(job["end"], zone)
    if job["end"] <= job["start"]:
        raise ValueError("A booking must end after it starts.")

    details = [("Session", service), ("Date", start.strftime("%A, %B %d, %Y"))]
    start_clock = start.strftime("%I:%M %p %Z")
    end_format = "%I:%M %p %Z" if start.date() == end.date() else "%b %d, %I:%M %p %Z"
    details += [
        ("Time", start_clock + " – " + end.strftime(end_format)),
        ("Time zone", str(zone)),
    ]
    if location:
        details.append(("Location", location))
    if type(guests) is int and guests > 0:
        details.append(("Guests", str(guests)))

    url = private_link(origin, job)
    private_note = "Keep this link private. It opens your booking details."
    if job.get("simulator") is True:
        action = "Open the booking calendar"
        private_note = "This is a delivery check using the Amazon SES mailbox simulator."
    if kind == "cancelled":
        calendar_note = "Open the attached cancellation (.ics) to remove the appointment from your calendar."
    elif kind == "followup":
        calendar_note = ""
    else:
        calendar_note = "The attached .ics file contains your appointment."
    subject = f"{title} · {service} · Liz’s Studio"
    text = "\n".join(
        [title, "", intro, ""]
        + [f"{name}: {value}" for name, value in details]
        + (["", calendar_note] if calendar_note else [])
        + ["", action, url, "", private_note, "", "Liz’s Studio"]
    )
    rows = "".join(
        '<tr><th scope="row" valign="top" align="left" '
        'style="padding:10px 16px 10px 0;border-bottom:1px solid #ddd6c7;font:600 14px/1.4 Arial,sans-serif;color:#46584b">'
        + escape(name)
        + '</th><td valign="top" style="padding:10px 0;border-bottom:1px solid #ddd6c7;'
        'font:16px/1.4 Georgia,serif;color:#252e29;overflow-wrap:anywhere">'
        + escape(value)
        + "</td></tr>"
        for name, value in details
    )
    calendar_html = ('<p style="color:#46584b;font:14px/1.5 Arial,sans-serif">' +
                     escape(calendar_note) + '</p>') if calendar_note else ""
    html = f'''<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{escape(title)}</title></head>
<body style="margin:0;background:#f7f4e9;color:#252e29;font:16px/1.6 Georgia,serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7f4e9"><tr><td align="center" style="padding:20px 8px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fffdf7;border:1px solid #d7d2c1;border-top:5px solid #824331"><tr><td align="left" style="padding:28px 24px">
<p style="margin:0 0 20px;color:#684733;font:italic 28px/1.1 Georgia,serif">Liz’s Studio</p>
<h1 style="margin:0 0 8px;font:normal 33px/1.12 Georgia,serif;color:#263e31">{escape(title)}</h1>
<p style="margin:0 0 20px">{escape(intro)}</p>
<table aria-label="Session details" cellspacing="0" cellpadding="0" width="100%" style="border-collapse:collapse">{rows}</table>
<p style="margin:28px 0 16px"><a href="{escape(url, quote=True)}" style="background:#294733;border:12px solid #294733;border-left-width:18px;border-right-width:18px;border-radius:4px;display:inline-block;color:#fffdf7;font:600 16px/1.25 Arial,sans-serif;text-decoration:underline">{escape(action)}</a></p>
<p style="margin:0;color:#536354;font:14px/1.5 Arial,sans-serif">{escape(private_note)}</p>
{calendar_html}
</td></tr></table></td></tr></table></body></html>'''
    return subject, text, html


def contents(job, origin):
    """Legacy plain-text renderer used by local scripts and tests."""
    subject, text, _ = render(job, origin)
    return subject, text


def deliver(queue, sender, origin, remaining, renderer=contents):
    sent = failed = 0
    for _ in range(5):
        if remaining() < 22000:
            break
        jobs = queue("dispatch", {})["jobs"]
        if not jobs:
            break
        for job in jobs:
            if remaining() < 14000:
                return {"sent": sent, "failed": failed}
            receipt = {"job": job["job"], "lease": job["lease"]}
            if not queue("check", receipt)["current"]:
                continue
            try:
                sender(job["email"], *renderer(job, origin))
            except Exception:
                failed += 1
                queue("ack", {**receipt, "sent": False})
                continue
            sent += 1
            # A lost acknowledgement after SES accepts the message is retried through the lease.
            queue("ack", {**receipt, "sent": True})
    return {"sent": sent, "failed": failed}


def build_email(from_address, recipient, subject, text, html, attachment=None):
    """One address per message and one calendar file per appointment notice."""
    message = EmailMessage(policy=SMTP)
    message["From"] = from_address
    message["To"] = recipient
    message["Subject"] = subject
    message.set_content(text, charset="utf-8", cte="quoted-printable")
    message.add_alternative(html, subtype="html", charset="utf-8", cte="quoted-printable")
    if attachment:
        method, filename, data = attachment
        message.add_attachment(data, maintype="text", subtype="calendar", filename=filename,
                               params={"charset": "UTF-8", "method": method}, cte="base64")
    return message.as_bytes()


def send_message(ses, from_address, recipient, subject, text, html, attachment):
    raw = build_email(from_address, recipient, subject, text, html, attachment)
    result = ses.send_email(
        FromEmailAddress=from_address,
        Destination={"ToAddresses": [recipient]},
        Content={"Raw": {"Data": raw}},
    )
    return result["MessageId"]


def appointment_details(job):
    # During a rolling upgrade, an older queue can still return only its lease key.
    if job.get("id") and job.get("revision") is not None and job.get("updated") is not None:
        return job
    match = re.fullmatch(r"j:([0-9a-f]{64}):([0-9]+):[a-zA-Z0-9_-]+", str(job.get("job", "")))
    if not match:
        raise ValueError("Missing booking event identity.")
    return {**job, "id": match.group(1), "revision": int(match.group(2)),
            "updated": job.get("updated") or job["start"]}


def handler(event, context):
    import boto3

    smoke = isinstance(event, dict) and event.get("operation") == "ses-smoke"
    from_address = os.environ.get("SENDER")
    if not from_address:
        if smoke:
            raise ValueError("Configure and verify the SES sender in us-east-1.")
        return {"enabled": False}
    ses = boto3.client("sesv2", region_name=REGION)
    origin = os.environ.get("QUEUE_ORIGIN") or os.environ["PUBLIC_URL"]

    def envelope(job, origin):
        subject, text, html = render(job, origin)
        if ALIASES.get(job["type"], job["type"]) == "followup":
            attachment = None
        else:
            attachment = invitation(appointment_details(job), from_address, job["email"])
        return subject, text, html, attachment

    def send(email, subject, text, html, attachment):
        return send_message(ses, from_address, email, subject, text, html, attachment)

    if smoke:
        if set(event) != {"operation"}:
            raise ValueError("The simulator check accepts only its operation name.")
        start = int(dt.datetime.now(dt.timezone.utc).timestamp()) + 86400
        fixture = {
            "type": "reminder24", "zone": "America/New_York", "email": SIMULATOR,
            "id": hashlib.sha256(("simulator:" + str(start)).encode()).hexdigest(),
            "updated": start - 86400, "revision": 1,
            "start": start, "end": start + 1800, "serviceTitle": "Face painting",
            "location": "Studio appointment", "partySize": 1, "simulator": True,
        }
        message_id = send(SIMULATOR, *envelope(fixture, origin))
        return {"recipient": SIMULATOR, "sesMessageId": message_id, "status": "accepted"}

    client = boto3.client("lambda", region_name=REGION)
    remote_queue = os.environ.get("QUEUE_ORIGIN")
    token = None
    if remote_queue:
        token = boto3.client("ssm", region_name=REGION).get_parameter(
            Name=os.environ["JOB_PARAMETER"], WithDecryption=True
        )["Parameter"]["Value"]

    def queue(action, payload):
        if remote_queue:
            req = urllib.request.Request(
                remote_queue.rstrip("/") + "/api/calendar/" + action,
                data=json.dumps(payload).encode(),
                headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"},
            )
            with urllib.request.urlopen(req, timeout=12) as res:
                return json.load(res)
        response = client.invoke(
            FunctionName=os.environ["APP_FUNCTION"],
            Payload=json.dumps({"operation": "mail", "action": action, "payload": payload}).encode(),
        )
        if response.get("FunctionError"):
            raise RuntimeError("Reservation queue unavailable")
        return json.load(response["Payload"])

    result = deliver(queue, send, origin, context.get_remaining_time_in_millis, renderer=envelope)
    if result["failed"]:
        print("SES deliveries deferred:", result["failed"])
    return result
