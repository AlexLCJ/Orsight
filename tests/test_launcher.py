import contextlib
import io
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from backend import server
from backend.runtime import launcher


def unused_ports(count=2):
    sockets = []
    try:
        for _ in range(count):
            probe = socket.socket()
            probe.bind(("127.0.0.1", 0))
            sockets.append(probe)
        return [probe.getsockname()[1] for probe in sockets]
    finally:
        for probe in sockets:
            probe.close()


def listening(port):
    with socket.socket() as probe:
        probe.settimeout(0.2)
        return probe.connect_ex(("127.0.0.1", port)) == 0


class LauncherUnitTests(unittest.TestCase):
    def test_expected_client_disconnect_is_handled_but_other_errors_are_not_hidden(self):
        handler = server.Handler.__new__(server.Handler)
        for error in [ConnectionResetError(), BrokenPipeError()]:
            with patch("http.server.SimpleHTTPRequestHandler.handle", side_effect=error):
                handler.handle()
                self.assertTrue(handler.close_connection)
        with patch("http.server.SimpleHTTPRequestHandler.handle", side_effect=ValueError("bug")):
            with self.assertRaises(ValueError):
                handler.handle()

    def test_arguments_and_notebook_forwarding(self):
        args = launcher.parse_args(["--port", "8001", "--agent-port", "8002", "--lab-demo",
                                    "--lab-python", "python with spaces"])
        self.assertEqual((args.port, args.agent_port), (8001, 8002))
        self.assertTrue(args.lab_demo)
        self.assertEqual(args.lab_python, "python with spaces")

    def test_rejects_invalid_ports_timeouts_and_argument_combinations(self):
        with contextlib.redirect_stderr(io.StringIO()):
            for argv in [
                ["--port", "0"], ["--agent-port", "65536"], ["--port", "abc"],
                ["--port", "8766"], ["--startup-timeout", "nan"],
                ["--startup-timeout", "inf"], ["--startup-timeout", "0"],
                ["--startup-timeout", "invalid"], ["--lab-python", "python"],
            ]:
                with self.subTest(argv=argv), self.assertRaises(SystemExit):
                    launcher.parse_args(argv)

    def test_occupied_port_does_not_close_existing_listener(self):
        with socket.socket() as existing:
            existing.bind(("127.0.0.1", 0))
            existing.listen()
            port = existing.getsockname()[1]
            with self.assertRaisesRegex(launcher.StartupError, "No existing process"):
                launcher.check_port(port, "Web")
            self.assertTrue(listening(port))

    def test_missing_node_has_actionable_message_without_running_commands(self):
        with patch.object(launcher.shutil, "which", return_value=None), \
                patch.object(launcher.subprocess, "run") as run:
            node, warning = launcher.find_node()
        self.assertIsNone(node)
        self.assertIn("Install Node.js", warning)
        run.assert_not_called()

    def test_old_broken_or_unavailable_node_is_reported(self):
        for result in [
            SimpleNamespace(returncode=0, stdout="v22.18.0"),
            SimpleNamespace(returncode=0, stdout="unexpected"),
            SimpleNamespace(returncode=1, stdout="v24.19.0"),
        ]:
            with self.subTest(result=result), \
                    patch.object(launcher.shutil, "which", return_value="node"), \
                    patch.object(launcher.subprocess, "run", return_value=result):
                self.assertIsNone(launcher.find_node()[0])
        for error in [OSError(), subprocess.TimeoutExpired("node", 5)]:
            with patch.object(launcher.shutil, "which", return_value="node"), \
                    patch.object(launcher.subprocess, "run", side_effect=error):
                self.assertIsNone(launcher.find_node()[0])

    def test_dependencies_are_checked_without_installing_them(self):
        (launcher.ROOT / ".cache").mkdir(exist_ok=True)
        with TemporaryDirectory(dir=launcher.ROOT / ".cache") as tmp:
            root = Path(tmp)
            agent = root / "agent"
            agent.mkdir()
            (agent / "package.json").write_text(
                json.dumps({"dependencies": {"example": "1.2.3"}}), encoding="utf-8")
            installed = agent / "node_modules" / "example"
            installed.mkdir(parents=True)
            with patch.object(launcher, "ROOT", root), \
                    patch.object(launcher.shutil, "which", return_value="node"), \
                    patch.object(launcher.subprocess, "run",
                                 return_value=SimpleNamespace(returncode=0, stdout="v24.19.0")) as run:
                self.assertIn("npm ci", launcher.find_node()[1])
                (installed / "package.json").write_text('{"version":"1.2.2"}', encoding="utf-8")
                self.assertIsNone(launcher.find_node()[0])
                (installed / "package.json").write_text('{"version":"1.2.3"}', encoding="utf-8")
                self.assertEqual(launcher.find_node(), ("node", None))
                self.assertTrue(all(call.args[0] == ["node", "--version"] for call in run.call_args_list))

    def test_notebook_is_optional_and_never_installed_automatically(self):
        missing = Path(self.id()) / "missing-python"
        with patch.object(launcher, "LAB_PYTHON", missing), patch.object(launcher.subprocess, "run") as run:
            args = launcher.parse_args([])
            launcher.check_lab(args)
            run.assert_not_called()
            self.assertFalse(args.lab_demo)
            run.return_value = SimpleNamespace(returncode=1)
            with self.assertRaises(launcher.StartupError) as caught:
                launcher.check_lab(launcher.parse_args(["--lab-demo"]))
            self.assertIn("python setup_env.py lab", str(caught.exception))
            self.assertIn("不会自动安装", str(caught.exception))
            self.assertIn("import jupyterlab, ipykernel", run.call_args.args[0])

    def test_restart_right_after_close_does_not_report_a_busy_port(self):
        # Real restart shape: a listener accepts a connection, then closes the accepted
        # socket first, which puts the server port into TIME_WAIT (as HTTPServer does on
        # shutdown). An immediate restart must not be reported as "port unavailable".
        with socket.socket() as listener:
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            listener.bind(("127.0.0.1", 0))
            listener.listen(1)
            port = listener.getsockname()[1]
            client = socket.create_connection(("127.0.0.1", port))
            accepted, _ = listener.accept()
            accepted.close()  # active close -> TIME_WAIT on the server port
            listener.close()
            client.close()
        launcher.check_port(port, "Web")

    def test_project_lab_environment_is_used_automatically_unless_disabled(self):
        with TemporaryDirectory() as tmp:
            python = Path(tmp) / "python.exe"
            python.write_text("", encoding="utf-8")
            with patch.object(launcher, "LAB_PYTHON", python),                     patch.object(launcher.subprocess, "run", return_value=SimpleNamespace(returncode=0)) as run:
                args = launcher.parse_args([])
                launcher.check_lab(args)
                self.assertEqual((args.lab_demo, args.lab_python), (True, str(python)))
                self.assertEqual(run.call_args.args[0][0], str(python))
                run.reset_mock()
                args = launcher.parse_args(["--no-lab"])
                launcher.check_lab(args)
                run.assert_not_called()
                self.assertFalse(args.lab_demo)
        with self.assertRaises(SystemExit):
            launcher.parse_args(["--no-lab", "--lab-demo"])

    def test_readiness_requires_matching_process_and_service(self):
        child = SimpleNamespace(name="Pi", pid=42, poll=lambda: None)
        correct = {"service": "tradingassistant-agent", "pid": 42, "status": "ok"}
        with patch.object(launcher, "local_json", return_value=correct):
            launcher.wait_ready(child, 8766, "/health", "tradingassistant-agent", 0.05)
        for wrong in [dict(correct, pid=43), dict(correct, service="foreign"),
                      dict(correct, status="starting"), None]:
            with self.subTest(wrong=wrong), patch.object(launcher, "local_json", return_value=wrong):
                with self.assertRaisesRegex(launcher.StartupError, "did not become ready"):
                    launcher.wait_ready(child, 8766, "/health", "tradingassistant-agent", 0.01)
        child.poll = lambda: 1
        with self.assertRaisesRegex(launcher.StartupError, "exited before"):
            launcher.wait_ready(child, 8766, "/health", "tradingassistant-agent", 1)

    def test_health_json_is_bounded_and_validated(self):
        for raw, status, expected in [
            (b'{"ok":true}', 200, {"ok": True}),
            (b'[]', 200, None), (b'invalid', 200, None),
            (b'{}', 503, None), (b'x' * (launcher.MAX_JSON_BYTES + 1), 200, None),
        ]:
            connection = Mock()
            connection.getresponse.return_value.status = status
            connection.getresponse.return_value.read.return_value = raw
            with self.subTest(status=status, size=len(raw)), \
                    patch.object(launcher.http.client, "HTTPConnection", return_value=connection):
                self.assertEqual(launcher.local_json(8765, "/api/health"), expected)
            connection.getresponse.return_value.read.assert_called_once_with(launcher.MAX_JSON_BYTES + 1)
            connection.close.assert_called_once()

    def test_model_check_does_not_call_models_or_print_configuration(self):
        for body, expected in [
            (None, "could not be checked"),
            ({"models": []}, "No model with credentials"),
            ({"models": [{"hasKey": False}]}, "No model with credentials"),
            ({"models": [{"hasKey": True, "name": "DO-NOT-PRINT"}]}, "NOT tested"),
        ]:
            output = io.StringIO()
            with patch.object(launcher, "local_json", return_value=body) as request, \
                    contextlib.redirect_stdout(output):
                launcher.print_model_status(8765)
            request.assert_called_once_with(8765, "/api/agent/models", timeout=1)
            self.assertIn(expected, output.getvalue())
            self.assertNotIn("DO-NOT-PRINT", output.getvalue())

    def test_running_instance_detection_requires_both_project_services(self):
        web = {"ok": True, "service": "tradingassistant-web", "pid": 11}
        agent = {"status": "ok", "service": "tradingassistant-agent", "pid": 22}
        args = launcher.parse_args(["--port", "8001", "--agent-port", "8002"])
        for bodies, expected in [
            ([{"ok": True, "service": "foreign-web"}], None),
            ([web, {"status": "ok", "service": "foreign-agent"}], None),
            ([web, None], None),
            ([web, dict(agent, status="starting")], None),
            ([web, agent], web),
        ]:
            with self.subTest(bodies=bodies), \
                    patch.object(launcher, "local_json", side_effect=bodies):
                self.assertEqual(launcher.running_instance(args), expected)
        with patch.object(launcher, "local_json", side_effect=[web, agent]) as probe:
            web_only = launcher.parse_args(["--web-only", "--port", "8001", "--agent-port", "8002"])
            self.assertEqual(launcher.running_instance(web_only), web)
        probe.assert_called_once_with(8001, "/api/health")

    def test_complete_instance_reports_url_without_starting_services(self):
        web = {"ok": True, "service": "tradingassistant-web", "pid": 11}
        agent = {"status": "ok", "service": "tradingassistant-agent", "pid": 22}
        output = io.StringIO()
        with patch.object(launcher, "local_json", side_effect=[web, agent]) as probe, \
                patch.object(launcher, "ManagedProcess") as spawn, \
                patch.object(launcher, "check_port") as check_port, \
                contextlib.redirect_stdout(output):
            self.assertEqual(launcher.run(launcher.parse_args(["--port", "8001",
                                                               "--agent-port", "8002"])), 0)
        self.assertIn("http://127.0.0.1:8001/", output.getvalue())
        self.assertIn("已有完整实例", output.getvalue())
        self.assertEqual(probe.call_count, 2)
        spawn.assert_not_called()
        check_port.assert_not_called()

    def test_occupied_port_without_a_complete_instance_is_still_an_error(self):
        # An orphan agent (or any foreign listener) must be reported, never reused or killed.
        web = {"ok": True, "service": "tradingassistant-web", "pid": 11}
        with patch.object(launcher, "local_json", side_effect=[web, None]), \
                patch.object(launcher, "check_port",
                             side_effect=launcher.StartupError("Assistant port unavailable")) as check_port, \
                patch.object(launcher, "ManagedProcess") as spawn, \
                contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(launcher.StartupError):
                launcher.run(launcher.parse_args([]))
        self.assertEqual(check_port.call_args.args, (8765, "Web"))
        spawn.assert_not_called()

    @unittest.skipIf(os.name == "nt", "SIGHUP is POSIX only")
    def test_sighup_runs_cleanup_and_restores_handlers(self):
        seen = {}

        def fake_run(args):
            seen["sighup"] = signal.getsignal(signal.SIGHUP)
            raise KeyboardInterrupt

        with patch.object(launcher, "run", side_effect=fake_run), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(launcher.main([]), 0)
        self.assertIs(seen["sighup"], launcher._interrupt)
        self.assertIsNot(signal.getsignal(signal.SIGHUP), launcher._interrupt)

    def child(self, name):
        return SimpleNamespace(name=name, closed=False, pid=42, poll=Mock(return_value=None), stop=Mock())

    def run_with_children(self, args, children, ready=None):
        with patch.object(launcher, "running_instance", return_value=None), \
                patch.object(launcher, "check_port"), patch.object(launcher, "check_lab"), \
                patch.object(launcher, "find_node", return_value=("node", None)), \
                patch.object(launcher, "ManagedProcess", side_effect=children) as spawn, \
                patch.object(launcher, "wait_ready", side_effect=ready), \
                patch.object(launcher, "print_model_status"), \
                patch.object(launcher.time, "sleep", side_effect=KeyboardInterrupt), \
                contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(KeyboardInterrupt):
                launcher.run(args)
        return spawn

    def test_interrupt_cleans_both_children_and_forwards_ports_and_lab(self):
        agent, web = self.child("Pi"), self.child("Web")
        args = launcher.parse_args(["--port", "8001", "--agent-port", "8002",
                                    "--lab-demo", "--lab-python", "python with spaces"])
        spawn = self.run_with_children(args, [agent, web])
        command = spawn.call_args_list[1].args[1]
        self.assertEqual(command[-3:], ["--lab-demo", "--lab-python", "python with spaces"])
        self.assertIn("8002", command)
        self.assertEqual(spawn.call_args_list[0].args[3]["TA_AGENT_PORT"], "8002")
        agent.stop.assert_called_once()
        web.stop.assert_called_once()

    def test_managed_agent_gets_parent_liveness_stdin_but_web_does_not(self):
        agent, web = self.child("Pi"), self.child("Web")
        spawn = self.run_with_children(launcher.parse_args([]), [agent, web])
        agent_call, web_call = spawn.call_args_list[0], spawn.call_args_list[1]
        self.assertIs(agent_call.kwargs.get("stdin"), subprocess.PIPE)
        self.assertEqual(agent_call.args[3]["TA_AGENT_PARENT_STDIN"], "1")
        self.assertNotIn("TA_AGENT_PARENT_STDIN", web_call.args[3])
        self.assertNotIn("stdin", web_call.kwargs)

    def test_web_only_does_not_start_node(self):
        web = self.child("Web")
        spawn = self.run_with_children(launcher.parse_args(["--web-only"]), [web])
        self.assertEqual(spawn.call_count, 1)
        web.stop.assert_called_once()

    def test_web_readiness_failure_rolls_back_pi(self):
        agent, web = self.child("Pi"), self.child("Web")
        with patch.object(launcher, "running_instance", return_value=None), \
                patch.object(launcher, "check_port"), patch.object(launcher, "check_lab"), \
                patch.object(launcher, "find_node", return_value=("node", None)), \
                patch.object(launcher, "ManagedProcess", side_effect=[agent, web]), \
                patch.object(launcher, "wait_ready",
                             side_effect=[None, launcher.StartupError("web timeout")]), \
                contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(launcher.StartupError, "web timeout"):
                launcher.run(launcher.parse_args([]))
        agent.stop.assert_called_once()
        web.stop.assert_called_once()

    def test_pi_failure_still_starts_web(self):
        agent, web = self.child("Pi"), self.child("Web")
        self.run_with_children(launcher.parse_args([]), [agent, web],
                               ready=[launcher.StartupError("Pi failed"), None])
        self.assertGreaterEqual(agent.stop.call_count, 1)
        web.stop.assert_called_once()

    def test_pi_process_creation_failure_still_starts_web(self):
        web = self.child("Web")
        spawn = self.run_with_children(launcher.parse_args([]), [OSError("unavailable"), web])
        self.assertEqual(spawn.call_count, 2)
        web.stop.assert_called_once()

    def test_missing_node_still_starts_web(self):
        web = self.child("Web")
        with patch.object(launcher, "running_instance", return_value=None), \
                patch.object(launcher, "check_port"), patch.object(launcher, "check_lab"), \
                patch.object(launcher, "find_node", return_value=(None, "missing node")), \
                patch.object(launcher, "ManagedProcess", return_value=web) as spawn, \
                patch.object(launcher, "wait_ready"), \
                patch.object(launcher.time, "sleep", side_effect=KeyboardInterrupt), \
                contextlib.redirect_stdout(io.StringIO()) as output:
            with self.assertRaises(KeyboardInterrupt):
                launcher.run(launcher.parse_args([]))
        self.assertIn("web-only", output.getvalue())
        spawn.assert_called_once()
        web.stop.assert_called_once()
