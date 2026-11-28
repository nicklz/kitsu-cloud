"""Generate portable iTIP calendar invitations for individual reservation emails."""

from datetime import datetime, timezone
from email.errors import HeaderParseError
from email.headerregistry import Address
import re
from urllib.parse import quote

_REQUESTS = {
    "confirmed", "rescheduled", "reminder", "reminder24", "reminder24h",
    "reminder_24h", "reminder1h", "reminder_1h",
}


def _utc(epoch):
    if type(epoch) is not int:
        raise ValueError("Invalid reservation timestamp.")
    return datetime.fromtimestamp(epoch, timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def _mail_uri(mailbox):
    if not isinstance(mailbox, str) or re.search(r"[\x00-\x1f\x7f]", mailbox):
        raise ValueError("Invalid invitation mailbox.")
    # Parse an addr-spec rather than inserting user input into an ICS content line.
    # A quoted local part may contain punctuation or even an @ inside the quotes.
    try:
        addr = Address(addr_spec=mailbox)
        local, _, domain = addr.addr_spec.rpartition("@")
        if not local or not domain:
            raise ValueError()
        domain = domain.encode("idna").decode("ascii")
        if re.fullmatch(r"\[[A-Za-z0-9:.]+\]", domain):
            # The brackets and colons in a domain literal are URI delimiters.
            domain = quote(domain, safe="")
        elif not re.fullmatch(r"[A-Za-z0-9.-]+", domain):
            raise ValueError()
    except (ValueError, HeaderParseError, IndexError) as exc:
        raise ValueError("Invalid invitation mailbox.") from exc
    return "mailto:" + quote(local, safe="+.!'-_~") + "@" + domain


def _text(value):
    if not isinstance(value, str):
        return ""
    value = value.replace("\r\n", "\n").replace("\r", "\n")
    value = re.sub(r"[\x00-\x09\x0b-\x1f\x7f]", " ", value)
    return (value.replace("\\", "\\\\").replace("\n", "\\n")
            .replace(";", "\\;").replace(",", "\\,"))


def _physical_lines(logical):
    # Fold on code point boundaries. A continuation's leading space also counts.
    current = bytearray()
    for character in logical:
        encoded = character.encode("utf-8")
        if len(current) + len(encoded) > 75:
            yield bytes(current)
            current = bytearray(b" ")
        current.extend(encoded)
    yield bytes(current)


def invitation(job, sender, recipient):
    """Return (iTIP method, filename, CRLF-encoded bytes), or None for follow-up."""
    kind = job["type"]
    if kind in {"followup", "follow-up", "follow_up"}:
        return None
    if kind not in _REQUESTS and kind != "cancelled":
        raise ValueError("Unknown reservation notice.")
    booking_id = job.get("id")
    revision = job.get("revision")
    if not isinstance(booking_id, str) or not re.fullmatch(r"[a-f0-9]{64}", booking_id):
        raise ValueError("Invalid public reservation ID.")
    if type(revision) is not int or not 0 <= revision <= 2147483647:
        raise ValueError("Invalid reservation revision.")
    start, end = _utc(job["start"]), _utc(job["end"])
    if job["end"] <= job["start"]:
        raise ValueError("Invalid reservation duration.")
    cancelled = kind == "cancelled"
    method = "CANCEL" if cancelled else "REQUEST"
    lines = [
        "BEGIN:VCALENDAR", "PRODID:-//Liz Open Studio//Reservations//EN",
        "VERSION:2.0", "CALSCALE:GREGORIAN", "METHOD:" + method,
        "BEGIN:VEVENT", "UID:" + booking_id + "@liz-open-studio",
        "DTSTAMP:" + _utc(job["updated"]), "SEQUENCE:" + str(revision),
        "DTSTART:" + start, "DTEND:" + end,
        "ORGANIZER:" + _mail_uri(sender),
        "ATTENDEE;PARTSTAT=ACCEPTED;RSVP=FALSE:" + _mail_uri(recipient),
        "SUMMARY:" + (_text(job.get("serviceTitle")) or "Face painting with Liz"),
        "STATUS:" + ("CANCELLED" if cancelled else "CONFIRMED"),
        "CLASS:PRIVATE",
    ]
    if job.get("location"):
        lines.append("LOCATION:" + _text(job["location"]))
    lines.extend(["END:VEVENT", "END:VCALENDAR"])
    contents = b"\r\n".join(line for logical in lines for line in _physical_lines(logical)) + b"\r\n"
    filename = "studio-cancellation.ics" if cancelled else "studio-reservation.ics"
    return method, filename, contents
