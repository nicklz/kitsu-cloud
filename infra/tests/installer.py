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
import console, endpoints, guide, readiness, lifecycle


class Installer(unittest.TestCase):
    def setUp(self):
        self.profiles = patch.object(console, "profiles", return_value=[])
        self.mock_profiles = self.profiles.start()
        self.addCleanup(self.profiles.stop)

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
                side_effect=lambda cmd, **kw: (
                    json.dumps(
                        {
                            "site_url": {
                                "value": "https://studio.example",
                                "sensitive": False,
                            }
                        }
                    )
                    if "-json" in cmd
                    else "https://studio.example"
                ),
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
                self.assertEqual(json.loads(settings.read_text())["phase"], "destroyed")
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
            with patch.multiple(lifecycle, root=root, stackdir=current), patch.dict(
                os.environ, {}, clear=True
            ):
                self.assertEqual(lifecycle.state_directory(), current)
                legacy_state = previous / "terraform.tfstate"
                legacy_state.write_text("{}")
                self.assertEqual(
                    lifecycle.active_state(lifecycle.state_directory()), legacy_state
                )
                (previous / ".terraform").mkdir()
                (previous / ".terraform/environment").write_text("project-demo")
                self.assertEqual(
                    lifecycle.active_state(previous),
                    previous / "terraform.tfstate.d/project-demo/terraform.tfstate",
                )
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

    def test_profile_choice_is_stable_and_expired_session_never_prompts(self):
        self.mock_profiles.return_value = ["default", "Liz", "other"]
        for env, saved, expected in (
            ({}, "", "Liz"),
            ({}, "other", "other"),
            ({"AWS_PROFILE": "explicit"}, "other", "explicit"),
            ({"AWS_ACCESS_KEY_ID": "fixture"}, "Liz", None),
        ):
            with self.subTest(env=env, saved=saved), patch.dict(
                os.environ, env, clear=True
            ), patch.object(
                console, "current_account", return_value="123456789012"
            ), patch.object(
                console, "prompt", side_effect=AssertionError
            ):
                self.assertEqual(
                    console.authenticate(saved, interactive=False), "123456789012"
                )
                self.assertEqual(os.environ.get("AWS_PROFILE"), expected)
        with patch.dict(os.environ, {}, clear=True), patch.object(
            console, "current_account", return_value=None
        ), patch.object(sys.stdin, "isatty", return_value=True), patch.object(
            console, "prompt", side_effect=AssertionError
        ):
            with self.assertRaisesRegex(SystemExit, "make login"):
                console.authenticate("Liz", interactive=False)

    def test_daily_and_configure_confirmations(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(
            sys.stdin, "isatty", return_value=True
        ):
            with patch.object(console, "prompt", side_effect=AssertionError):
                for cmd in ("up", "down"):
                    console.confirm(cmd, "123456789012", "studio", automatic=True)
            with patch.object(console, "prompt", side_effect=["no", "other"]):
                for cmd in ("up", "down"):
                    with self.assertRaises(SystemExit):
                        console.confirm(cmd, "123456789012", "studio", wizard=True)

    def test_legacy_booking_only_setup_down_up_and_named_workspace(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            module = root / "infra/terraform/studio"
            module.mkdir(parents=True)
            state = module / "terraform.tfstate"
            state.write_text("{}")
            settings = root / ".studio/deployment.json"
            settings.parent.mkdir()
            old = dict(
                account="123456789012",
                region="us-east-1",
                stack="liz-dev",
                worker_count=1,
                sender_email="",
                engine_version="16.4",
                create_sender_identity=False,
            )
            settings.write_text(json.dumps(old))
            with patch.multiple(
                lifecycle,
                root=root,
                stackdir=module,
                private=settings.parent,
                settings_file=settings,
            ), patch.dict(os.environ, {}, clear=True), patch.object(
                sys.stdin, "isatty", return_value=True
            ), patch.object(
                lifecycle, "aws", side_effect=AssertionError
            ), patch.object(
                lifecycle, "prompt", side_effect=AssertionError
            ):
                cfg = lifecycle.configure("up", old["account"])
                self.assertEqual((cfg["sender_email"], cfg["worker_count"]), ("", 1))
                with self.assertRaisesRegex(SystemExit, "another AWS account"):
                    lifecycle.configure("down", "999999999999")
                state.unlink()
                for command in ("up", "down"):
                    with self.assertRaisesRegex(SystemExit, "state is missing"):
                        lifecycle.configure(command, old["account"])
                lifecycle.record(cfg, old["account"], "destroyed")
                self.assertEqual(lifecycle.configure("up", old["account"]), cfg)
                os.environ["TF_WORKSPACE"] = "other"
                with self.assertRaisesRegex(SystemExit, "workspace differs"):
                    lifecycle.configure("up", old["account"])

    def test_links_include_real_targets_and_private_login_directions(self):
        cfg = {"region": "us-east-1", "stack": "liz-dev", "sender_email": ""}
        values = {
            "site_url": "https://actual.execute-api.us-east-1.amazonaws.com",
            "web_function": "deployed-web",
            "cluster_instance_id": "i-001",
            "cluster_worker_ids": ["i-002"],
            "dashboard_host": "10.93.0.4",
            "console_resources": {
                "api": "actual",
                "zone": "us-east-1b",
                "node_vpc": "vpc-123",
                "db_secret": "arn:aws:secretsmanager:us-east-1:123456789012:secret:rds!cluster-test-AbCd12",
            },
        }
        with contextlib.redirect_stdout(io.StringIO()) as out:
            endpoints.show_links(values, cfg, "123456789012")
        report = out.getvalue()
        for part in (
            "/studio-editor",
            "/reservations#ownerTools",
            "/system-dashboard",
            "make owner-key",
            "make kube-dashboard",
            "i-001",
            "i-002",
            "us-east-1b",
            "vpc-123",
            "rds%21cluster-test",
            "cost-explorer",
            "budgets",
            "deployed-web",
            "liz-dev-notifications",
        ):
            self.assertIn(part, report)
        self.assertGreaterEqual(report.count("console.aws.amazon.com/"), 10)

    def test_personal_login_uses_remote_browser_in_wsl(self):
        with patch.dict(
            os.environ, {"WSL_DISTRO_NAME": "Ubuntu"}, clear=True
        ), patch.object(sys.stdin, "isatty", return_value=True), patch.object(
            console, "prompt", side_effect=["2", "Liz"]
        ), patch.object(
            console, "current_account", side_effect=[None, "123456789012"]
        ), patch.object(
            console.subprocess, "check_output", return_value="aws-cli/2.42.5"
        ), patch.object(
            console.subprocess, "run", return_value=subprocess.CompletedProcess([], 0)
        ) as child:
            self.assertEqual(console.authenticate(), "123456789012")
            child.assert_called_once_with(
                [
                    "aws",
                    "login",
                    "--profile",
                    "Liz",
                    "--region",
                    "us-east-1",
                    "--remote",
                ]
            )
            self.assertEqual(os.environ["AWS_PROFILE"], "Liz")

    def test_dashboard_opens_only_after_preparation_and_uses_private_host(self):
        with patch.object(sys.stdin, "isatty", return_value=True), patch.object(
            sys.stdout, "isatty", return_value=True
        ), patch.object(
            endpoints.shutil, "which", return_value="session-manager-plugin"
        ), patch.dict(
            os.environ, {"STUDIO_DASHBOARD_PORT": "8001"}, clear=True
        ), patch.object(
            endpoints.subprocess, "run"
        ) as child:
            cfg = {"region": "us-east-1", "stack": "liz-dev"}
            endpoints.dashboard(cfg, "i-123", "10.93.0.4")
            prepare, tunnel = [c.args[0] for c in child.call_args_list]
            self.assertEqual(prepare[-1], "liz-dev-dashboard")
            self.assertIn("i-123", prepare)
            self.assertEqual(
                json.loads(tunnel[-1]),
                {
                    "host": ["10.93.0.4"],
                    "portNumber": ["30466"],
                    "localPortNumber": ["8001"],
                },
            )
            child.reset_mock()
            child.side_effect = subprocess.CalledProcessError(1, "aws")
            with self.assertRaises(subprocess.CalledProcessError):
                endpoints.dashboard(cfg, "i-123", "10.93.0.4")
            self.assertEqual(child.call_count, 1)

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
