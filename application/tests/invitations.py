import importlib.util
from pathlib import Path
import unittest

SOURCE = Path(__file__).resolve().parents[1] / "lambdas" / "mail" / "invitations.py"
spec = importlib.util.spec_from_file_location("studio_invite_test_subject", SOURCE)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
invitation = module.invitation


class ReservationInvitation(unittest.TestCase):
    def setUp(self):
        self.job = {
            "id": "e" * 64, "revision": 1, "type": "confirmed",
            "start": 1796016600, "end": 1796018400, "updated": 1795000000,
            "serviceTitle": "Face painting", "location": "Main studio",
            "token": "f" * 64, "phone": "+1 555 2000", "answer": "Private intake answer",
        }

    def make(self, **changes):
        return invitation({**self.job, **changes}, "studio@example.org", "liz+test@example.net")

    def test_shared_identity_and_monotonic_revision_across_lifecycle(self):
        records = [self.make(), self.make(type="rescheduled", revision=2, updated=1795100000,
                                          start=1796116600, end=1796118400),
                   self.make(type="cancelled", revision=3, updated=1795200000)]
        for i, (method, filename, blob) in enumerate(records):
            text = blob.replace(b"\r\n ", b"").decode()
            self.assertEqual(method, "CANCEL" if i == 2 else "REQUEST")
            self.assertIn("METHOD:" + method + "\r\n", text)
            self.assertTrue(filename.endswith(".ics"))
            self.assertIn("UID:" + self.job["id"] + "@liz-open-studio\r\n", text)
            self.assertIn("SEQUENCE:" + str(i + 1) + "\r\n", text)
            self.assertIn("STATUS:" + ("CANCELLED" if i == 2 else "CONFIRMED"), text)
            self.assertIn("ORGANIZER:mailto:studio@example.org\r\n", text)
            self.assertIn("RSVP=FALSE:mailto:liz+test@example.net\r\n", text)
        self.assertNotEqual(records[0][2].split(b"DTSTART:")[1][:16], records[1][2].split(b"DTSTART:")[1][:16])

    def test_reminders_reuse_exact_current_invitation_and_followups_have_none(self):
        for kind in ["reminder", "reminder24", "reminder24h", "reminder_24h", "reminder1h", "reminder_1h"]:
            self.assertEqual(self.make(type=kind), self.make())
        for kind in ["follow-up", "follow_up", "followup"]:
            self.assertIsNone(self.make(type=kind))

    def test_utf8_folding_text_escaping_and_privacy(self):
        label = "桜🌸"*35 + "\\ one, two;\r\nATTENDEE:mailto:extra@example.net"
        _, _, blob = self.make(serviceTitle=label)
        self.assertTrue(blob.endswith(b"END:VCALENDAR\r\n"))
        for line in blob.split(b"\r\n"):
            self.assertLessEqual(len(line), 75)
            line.decode("utf-8")
        text = blob.replace(b"\r\n ", b"").decode()
        self.assertIn("桜🌸"*35 + "\\\\ one\\, two\\;\\nATTENDEE", text)
        self.assertEqual(text.count("\r\nATTENDEE"), 1)
        for hidden in [self.job["token"], self.job["phone"], self.job["answer"], "#manage="]:
            self.assertNotIn(hidden, text)

    def test_mailto_escapes_quoted_local_part_and_forbids_injection(self):
        job = dict(self.job)
        uri = invitation(job, "s@example.org", '"name,team"@example.org')[2].replace(b"\r\n ", b"")
        self.assertIn(b'mailto:%22name%2Cteam%22@example.org', uri)
        for address in ["a@example.org\r\nATTENDEE:mailto:extra@example.org", "no-domain", "a@example.org,b@example.org"]:
            with self.subTest(address=address), self.assertRaises(ValueError):
                invitation(job, "s@example.org", address)
        with self.assertRaises(ValueError):
            self.make(id="UID injection")
        with self.assertRaises(ValueError):
            self.make(revision=-1)


if __name__ == "__main__":
    unittest.main()
