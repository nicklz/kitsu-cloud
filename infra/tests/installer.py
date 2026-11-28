import contextlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import console, guide, readiness, lifecycle


class Installer(unittest.TestCase):
    def test_hidden_keys_are_not_printed_or_written(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(
            console, "current_account", side_effect=[None, "123456789012"]
        ), patch.object(sys.stdin, "isatty", return_value=True), patch.object(
            console, "prompt", return_value="3"
        ), patch.object(
            console,
            "private_prompt",
            side_effect=["key-id-fixture", "secret-fixture", "token-fixture"],
        ), contextlib.redirect_stderr(
            io.StringIO()
        ) as out:
            self.assertEqual(console.authenticate(), "123456789012")
            self.assertEqual(os.environ["AWS_SESSION_TOKEN"], "token-fixture")
            for key in ["key-id-fixture", "secret-fixture", "token-fixture"]:
                self.assertNotIn(key, out.getvalue())
            self.assertIn("https://docs.aws.amazon.com", out.getvalue())

    def test_existing_identity_skips_input_and_nonterminal_missing_session_explains_next_step(
        self,
    ):
        with patch.object(
            console, "current_account", return_value="123456789012"
        ), patch.object(console, "prompt", side_effect=AssertionError):
            self.assertEqual(console.authenticate(), "123456789012")
        with patch.object(console, "current_account", return_value=None), patch.object(
            sys.stdin, "isatty", return_value=False
        ), contextlib.redirect_stderr(io.StringIO()) as out:
            with self.assertRaisesRegex(SystemExit, "No active AWS session"):
                console.authenticate()
            self.assertIn("Browser sign-in", out.getvalue())

    def test_color_mode_and_unattended_guards(self):
        with patch.dict(os.environ, {"STUDIO_COLOR": "always"}, clear=True):
            self.assertIn("\033[", console.tint("ready", "32"))
            os.environ["NO_COLOR"] = "1"
            self.assertEqual(console.tint("ready", "32"), "ready")
        with patch.dict(os.environ, {}, clear=True), patch.object(
            sys.stdin, "isatty", return_value=False
        ):
            with self.assertRaisesRegex(SystemExit, "Deployment not started"):
                console.confirm("install", "123456789012", "liz")
            os.environ["STUDIO_AUTO_APPROVE"] = "1"
            console.confirm("install", "123456789012", "liz")
            with self.assertRaisesRegex(SystemExit, "Stopped before destroy"):
                console.confirm("reset", "123456789012", "liz")
            os.environ["STUDIO_CONFIRM_DESTROY"] = "liz"
            console.confirm("reset", "123456789012", "liz")

    def test_deploy_reconcile_and_destroy_lifecycle(self):
        calls = []

        def runner(args, **kw):
            values = list(map(str, args))
            calls.append(values)
            if "apply" in values:
                (stackdir / "terraform.tfstate").write_text("{}")
            return subprocess.CompletedProcess(values, 0, "", "")

        def aws(*args, **kw):
            if args[:2] == ("sesv2", "get-email-identity"):
                return {"VerifiedForSendingStatus": True}
            if args[:2] == ("sesv2", "get-account"):
                return {"ProductionAccessEnabled": True}
            raise AssertionError(args)

        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            stackdir = root / "infra/terraform/studio"
            stackdir.mkdir(parents=True)
            settings = root / ".studio/deployment.json"
            with patch.multiple(
                lifecycle,
                root=root,
                stackdir=stackdir,
                private=settings.parent,
                settings_file=settings,
                tf="terraform",
            ), patch.object(
                lifecycle, "authenticate", return_value="123456789012"
            ), patch.object(
                lifecycle, "aws", side_effect=aws
            ), patch.object(
                lifecycle, "run", side_effect=runner
            ), patch.object(
                lifecycle, "readiness", return_value=True
            ), patch.object(
                lifecycle.subprocess,
                "check_output",
                return_value="https://studio.example",
            ), patch.dict(
                os.environ,
                {
                    "SES_FROM_EMAIL": "studio@example.com",
                    "STUDIO_ENGINE_VERSION": "16.9",
                    "STUDIO_AUTO_APPROVE": "1",
                    "STUDIO_WORKERS": "0",
                    "STUDIO_CONFIRM_DESTROY": "liz-open-studio",
                },
                clear=True,
            ), contextlib.redirect_stdout(
                io.StringIO()
            ), contextlib.redirect_stderr(
                io.StringIO()
            ):
                for command in ["install", "up", "reset", "down"]:
                    lifecycle.main(command)
                self.assertFalse(settings.exists())
                phases = [
                    next(
                        t for t in ["init", "validate", "apply", "destroy"] if t in cmd
                    )
                    for cmd in calls
                    if cmd[0] == "terraform"
                ]
                self.assertEqual(
                    phases,
                    [
                        "init",
                        "validate",
                        "apply",
                        "init",
                        "validate",
                        "apply",
                        "init",
                        "validate",
                        "destroy",
                        "apply",
                        "init",
                        "destroy",
                    ],
                )
                self.assertEqual(os.environ["AWS_REGION"], "us-east-1")
                lifecycle.main("install")
                self.assertEqual(
                    json.loads(settings.read_text())["account"], "123456789012"
                )
                self.assertEqual(settings.stat().st_mode & 0o777, 0o600)

    def test_upgrade_reuses_existing_state_and_named_workspace(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            current = root / "infra/terraform/studio"
            previous = root / "ops/stack"
            current.mkdir(parents=True)
            previous.mkdir(parents=True)
            with patch.multiple(lifecycle, root=root, stackdir=current), patch.dict(os.environ, {}, clear=True):
                self.assertEqual(lifecycle.state_directory(), current)
                legacy_state = previous / "terraform.tfstate"
                legacy_state.write_text("{}")
                self.assertEqual(lifecycle.active_state(lifecycle.state_directory()), legacy_state)
                (previous / ".terraform").mkdir()
                (previous / ".terraform/environment").write_text("project-demo")
                self.assertEqual(lifecycle.active_state(previous), previous / "terraform.tfstate.d/project-demo/terraform.tfstate")
                (current / "terraform.tfstate").write_text("{}")
                with self.assertRaisesRegex(SystemExit, "Both"):
                    lifecycle.state_directory()

    def test_worker_count_defaults_off_and_requires_valid_choice(self):
        with tempfile.TemporaryDirectory() as d, patch.object(
            lifecycle, "settings_file", Path(d) / "settings.json"
        ), patch.dict(
            os.environ,
            {"STUDIO_BOOKING_ONLY": "1", "STUDIO_ENGINE_VERSION": "16.9"},
            clear=True,
        ), patch.object(
            sys.stdin, "isatty", return_value=False
        ):
            self.assertEqual(
                lifecycle.configure("install", "123456789012")["worker_count"], 0
            )
            os.environ["STUDIO_WORKERS"] = "2"
            self.assertEqual(
                lifecycle.configure("up", "123456789012")["worker_count"], 2
            )
            os.environ["STUDIO_WORKERS"] = "12"
            with self.assertRaisesRegex(SystemExit, "0, 1 or 2"):
                lifecycle.configure("up", "123456789012")

    def test_pending_node_and_live_samples(self):
        def request(_, path):
            return (
                {"services": [{}]}
                if path.endswith("catalog")
                else {
                    "samples": [
                        {
                            "taken": 900,
                            "nodes": [{"ready": True}],
                            "cache": {"state": "ready"},
                        }
                    ]
                }
            )

        self.assertTrue(
            readiness.check("https://test", clock=lambda: 1000, request=request)
        )
        self.assertFalse(
            readiness.check("https://test", clock=lambda: 3000, request=request)
        )


if __name__ == "__main__":
    unittest.main()
