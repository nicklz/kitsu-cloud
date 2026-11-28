"""Local HTML, plain text, leased delivery and simulator tests. No AWS account required."""
import datetime as dt
import io
import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch
from email.parser import BytesParser
from email.policy import default

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lambdas/mail"))
import mailer


class BrandedEmail(unittest.TestCase):
    def setUp(self):
        start = int(dt.datetime(2026, 11, 1, 5, 30, tzinfo=dt.timezone.utc).timestamp())
        self.job = {
            "type": "reminder1h",
            "id": "1" * 64, "revision": 1, "updated": start - 86400,
            "email": "test@example.invalid",
            "serviceTitle": "Butterfly <study>",
            "zone": "America/New_York",
            "start": start,
            "end": start + 3600,
            "location": 'Studio "A" & garden',
            "partySize": 3,
            "token": "8" * 64,
            "job": "j",
            "lease": "l",
        }
        self.origin = "https://liz.example"

    def test_every_notice_renders_dual_format_and_escapes_guest_fields(self):
        for kind in ["confirmed", "rescheduled", "cancelled", "reminder", "reminder24", "reminder1h", "followup"]:
            with self.subTest(kind=kind):
                job = {**self.job, "type": kind}
                title, text, html = mailer.render(job, self.origin)
                self.assertEqual((title, text), mailer.contents(job, self.origin))
                self.assertIn("Guests: 3", text)
                self.assertIn("01:30 AM EDT – 01:30 AM EST", text)
                self.assertIn("America/New_York", html)
                self.assertIn("Butterfly &lt;study&gt;", html)
                self.assertIn("Studio &quot;A&quot; &amp; garden", html)
                self.assertNotIn("Butterfly <study>", html)
                self.assertNotIn("<img", html)
                self.assertIn(self.origin + "/reservations#manage=" + job["token"], html)

    def test_manage_link_must_be_valid_and_https(self):
        for origin in ["http://liz.example", "https://name@liz.example", "https://liz.example/?param=x"]:
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                mailer.render(self.job, origin)
        with self.assertRaises(ValueError):
            mailer.render({**self.job, "token": '"onclick"'}, self.origin)

    def test_simulator_uses_production_sender_and_region(self):
        ses = Mock()
        ses.send_email.return_value = {"MessageId": "simulator-id"}
        aws = Mock()
        aws.client.return_value = ses
        with patch.dict(sys.modules, {"boto3": aws}), patch.dict(
            os.environ, {"PUBLIC_URL": self.origin, "SENDER": "verified@example.invalid"}, clear=True
        ):
            reply = mailer.handler({"operation": "ses-smoke"}, None)
            self.assertEqual(reply["sesMessageId"], "simulator-id")
            aws.client.assert_called_once_with("sesv2", region_name="us-east-1")
            args = ses.send_email.call_args.kwargs
            self.assertEqual(args["Destination"], {"ToAddresses": [mailer.SIMULATOR]})
            self.assertEqual(args["FromEmailAddress"], "verified@example.invalid")
            message = BytesParser(policy=default).parsebytes(args["Content"]["Raw"]["Data"])
            self.assertTrue(message.get_body(preferencelist=("html",)))
            self.assertNotIn("#manage=", message.get_body(preferencelist=("plain",)).get_content())
            attachment, = message.iter_attachments()
            self.assertEqual(attachment.get_content_type(), "text/calendar")
            self.assertEqual(attachment.get_param("method"), "REQUEST")
            self.assertIn(mailer.SIMULATOR, attachment.get_content().replace("\r\n ", ""))
            with self.assertRaises(ValueError):
                mailer.handler({"operation": "ses-smoke", "recipient": "someone@example.org"}, None)
            self.assertEqual(ses.send_email.call_count, 1)

    def test_handler_processes_queue_through_same_ses_call_with_both_bodies(self):
        aws = Mock()
        lambda_client = Mock()
        ses = Mock()
        ses.send_email.return_value = {"MessageId": "accepted"}
        aws.client.side_effect = lambda service, region_name: {"sesv2": ses, "lambda": lambda_client}[service]
        batches = [[self.job], []]
        calls = []
        def invoke(FunctionName, Payload):
            p = json.loads(Payload)
            calls.append(p)
            self.assertEqual(FunctionName, "app")
            if p["action"] == "dispatch":
                result = {"jobs": batches.pop(0)}
            else:
                result = {"current": True}
            return {"Payload": io.BytesIO(json.dumps(result).encode())}
        lambda_client.invoke.side_effect = invoke
        context = Mock()
        context.get_remaining_time_in_millis.return_value = 100000
        with patch.dict(sys.modules, {"boto3": aws}), patch.dict(
            os.environ, {"PUBLIC_URL": self.origin, "SENDER": "verified@example.invalid", "APP_FUNCTION": "app"}, clear=True
        ):
            self.assertEqual(mailer.handler({}, context), {"sent": 1, "failed": 0})
        self.assertEqual([p["action"] for p in calls], ["dispatch", "check", "ack", "dispatch"])
        self.assertTrue(calls[2]["payload"]["sent"])
        message = BytesParser(policy=default).parsebytes(ses.send_email.call_args.kwargs["Content"]["Raw"]["Data"])
        self.assertEqual(message["To"], self.job["email"])
        self.assertTrue(message.get_body(preferencelist=("html",)))
        self.assertIn(self.job["token"], message.get_body(preferencelist=("plain",)).get_content())
        attachment, = message.iter_attachments()
        self.assertEqual(attachment.get_filename(), "studio-reservation.ics")
        calendar = attachment.get_payload(decode=True).replace(b"\r\n ", b"").decode("utf-8")
        self.assertIn("UID:" + self.job["id"] + "@liz-open-studio", calendar)
        self.assertNotIn(self.job["token"], calendar)


if __name__ == "__main__":
    unittest.main()
