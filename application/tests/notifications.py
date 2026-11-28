import sys, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lambdas/mail"))
from mailer import deliver, contents


class Notifications(unittest.TestCase):
    def test_email_and_retry(self):
        job = dict(
            type="rescheduled",
            start=1795791600,
            end=1795793400,
            zone="America/Chicago",
            token="a" * 64,
            job="j",
            lease="lease",
            email="dummy@example.invalid",
        )
        title, text = contents(job, "https://studio.test")
        self.assertIn("rescheduled", title)
        self.assertIn("America/Chicago", text)
        self.assertIn("#manage=" + job["token"], text)
        for fails in [False, True]:
            ack = []
            batch = [[job], []]

            def queue(action, payload):
                if action == "dispatch":
                    return {"jobs": batch.pop(0)}
                if action == "check":
                    return {"current": True}
                ack.append(payload)
                return {"current": True}

            def send(*args):
                if fails:
                    raise RuntimeError()

            out = deliver(queue, send, "https://studio.test", lambda: 90000)
            self.assertEqual(ack[0]["sent"], not fails)
            self.assertEqual(out["failed"], int(fails))

    def test_stale_job_never_sends(self):
        batch = [[dict(job="j", lease="l")], []]

        def queue(action, payload):
            return (
                {"jobs": batch.pop(0)} if action == "dispatch" else {"current": False}
            )

        self.assertEqual(
            deliver(
                queue, lambda *a: self.fail(), "https://studio.test", lambda: 90000
            )["sent"],
            0,
        )


if __name__ == "__main__":
    unittest.main()
