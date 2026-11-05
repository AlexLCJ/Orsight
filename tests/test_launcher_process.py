import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
import time
from types import SimpleNamespace
import unittest

from backend.runtime import launcher
from backend.runtime.process import ManagedProcess
from tests.test_launcher import listening, unused_ports


class ProcessTreeTests(unittest.TestCase):
    def test_owned_tree_cleanup_including_an_exited_parent(self):
        (launcher.ROOT / ".cache").mkdir(exist_ok=True)
        grandchild_code = (
            "import json,os,socket,sys,time; from pathlib import Path; "
            "s=socket.socket(); s.bind(('127.0.0.1',0)); s.listen(); "
            "Path(sys.argv[1]).write_text(json.dumps({'port':s.getsockname()[1]})); "
            "time.sleep(60)"
        )
        parent_code = (
            "import subprocess,sys,time; from pathlib import Path; "
            "subprocess.Popen([sys.executable,'-c',sys.argv[1],sys.argv[2]]); "
            "\nwhile not Path(sys.argv[2]).exists(): time.sleep(.05)\n"
            "time.sleep(60 if sys.argv[3]=='stay' else 0)"
        )
        for mode in ["stay", "exit"]:
            with self.subTest(mode=mode), TemporaryDirectory(
                    prefix="launcher tree ", dir=launcher.ROOT / ".cache") as tmp:
                marker = Path(tmp) / "ready.json"
                child = ManagedProcess(
                    "Test tree", [sys.executable, "-c", parent_code, grandchild_code,
                                  str(marker), mode], launcher.ROOT)
                try:
                    deadline = time.monotonic() + 10
                    while not marker.exists() and time.monotonic() < deadline:
                        time.sleep(0.05)
                    self.assertTrue(marker.exists(), "grandchild failed to start")
                    body = json.loads(marker.read_text())
                    port = body["port"]
                    self.assertTrue(listening(port))
                    if mode == "exit":
                        child.process.wait(timeout=10)
                    child.stop(timeout=0.2)
                    deadline = time.monotonic() + 3
                    while listening(port) and time.monotonic() < deadline:
                        time.sleep(0.05)
                    self.assertFalse(listening(port), "grandchild survived launcher cleanup")
                    self.assertIsNotNone(child.poll())
                    child.stop()
                finally:
                    child.stop(timeout=0.2)


class LauncherIntegrationTests(unittest.TestCase):
    def setUp(self):
        node, warning = launcher.find_node()
        if not node:
            self.skipTest(warning)
        (launcher.ROOT / ".cache").mkdir(exist_ok=True)
        self.tmp = TemporaryDirectory(prefix="launcher integration ", dir=launcher.ROOT / ".cache")
        self.addCleanup(self.tmp.cleanup)
        self.web_port, self.agent_port = unused_ports()
        self.process = None
        self.output = ""
        self.lines = []
        self.ready = threading.Event()
        self.pi_failed = threading.Event()
        self.reader = None

    def read_output(self):
        for line in self.process.stdout:
            self.lines.append(line)
            if "[Ready] http://127.0.0.1:" in line:
                self.ready.set()
            if "Assistant stopped. Web remains available" in line:
                self.pi_failed.set()

    def start_launcher(self):
        options = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {
            "start_new_session": True,
        }
        self.process = subprocess.Popen(
            [sys.executable, "-u", str(launcher.ROOT / "main.py"),
             "--port", str(self.web_port), "--agent-port", str(self.agent_port), "--no-lab"],
            cwd=self.tmp.name, env=dict(os.environ, PYTHONUTF8="1", PYTHONIOENCODING="utf-8"),
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            encoding="utf-8", **options)
        self.reader = threading.Thread(target=self.read_output, daemon=True)
        self.reader.start()
        deadline = time.monotonic() + 45
        while time.monotonic() < deadline:
            if self.process.poll() is not None:
                self.reader.join(timeout=3)
                self.output = "".join(self.lines)
                self.fail("launcher exited during startup:\n" + self.output)
            web = launcher.local_json(self.web_port, "/api/health")
            agent = launcher.local_json(self.agent_port, "/health")
            if web and agent and self.ready.is_set():
                self.assertEqual(web.get("service"), "tradingassistant-web")
                self.assertEqual(agent.get("service"), "tradingassistant-agent")
                self.assertEqual(agent["sessions"], 0, "startup must not call a model")
                self.assertNotEqual(web["pid"], self.process.pid)
                self.assertNotEqual(agent["pid"], self.process.pid)
                return web, agent
            time.sleep(0.1)
        self.fail("launcher readiness timed out:\n" + "".join(self.lines)[-6000:])

    def stop_launcher(self):
        if not self.process:
            return
        if self.process.poll() is None:
            try:
                self.process.send_signal(signal.CTRL_BREAK_EVENT if os.name == "nt" else signal.SIGTERM)
            except OSError:
                self.process.terminate()
        try:
            self.process.wait(timeout=12)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait(timeout=5)
        self.reader.join(timeout=3)
        self.output = "".join(self.lines)
        if not self.reader.is_alive():
            self.process.stdout.close()

    def tearDown(self):
        self.stop_launcher()
        deadline = time.monotonic() + 3
        while (listening(self.web_port) or listening(self.agent_port)) and time.monotonic() < deadline:
            time.sleep(0.05)
        self.assertFalse(listening(self.web_port), self.output)
        self.assertFalse(listening(self.agent_port), self.output)

    def test_real_services_start_from_another_directory_and_close_together(self):
        self.start_launcher()
        # Only health and masked metadata are queried; no paid model or market request.
        self.stop_launcher()
        self.assertIn("[Ready] http://127.0.0.1:", self.output)
        self.assertNotIn("Traceback", self.output)

    def test_pi_exit_keeps_web_available(self):
        _, agent = self.start_launcher()
        os.kill(agent["pid"], signal.SIGTERM)
        deadline = time.monotonic() + 5
        while listening(self.agent_port) and time.monotonic() < deadline:
            time.sleep(0.05)
        self.assertFalse(listening(self.agent_port))
        self.assertTrue(self.pi_failed.wait(timeout=5), "launcher did not report the Pi failure")
        self.assertIsNone(self.process.poll())
        self.assertTrue(launcher.local_json(self.web_port, "/api/health")["ok"])

    def test_web_exit_shuts_down_owned_pi(self):
        web, _ = self.start_launcher()
        os.kill(web["pid"], signal.SIGTERM)
        self.process.wait(timeout=12)
        self.assertNotEqual(self.process.returncode, 0)

    def wait_until_free(self, timeout=5):
        deadline = time.monotonic() + timeout
        while (listening(self.web_port) or listening(self.agent_port)) and time.monotonic() < deadline:
            time.sleep(0.05)

    @unittest.skipIf(os.name == "nt", "SIGHUP is POSIX only")
    def test_sighup_closes_owned_services_and_immediate_restart_works(self):
        self.start_launcher()
        self.process.send_signal(signal.SIGHUP)
        self.process.wait(timeout=12)
        self.assertEqual(self.process.returncode, 0, "closing the terminal should run the normal cleanup")
        self.wait_until_free()
        self.assertFalse(listening(self.web_port), "web survived launcher SIGHUP")
        self.assertFalse(listening(self.agent_port), "assistant survived launcher SIGHUP")
        self.stop_launcher()
        # The next plain `python main.py` must succeed without manual process cleanup.
        self.lines, self.ready = [], threading.Event()
        self.start_launcher()
        self.stop_launcher()
        self.assertIn("[Ready] http://127.0.0.1:", self.output)

    @unittest.skipIf(os.name == "nt", "parent-death stdin pipe is the POSIX safety net")
    def test_killed_launcher_agent_exits_through_parent_liveness_pipe(self):
        web, agent = self.start_launcher()
        web_pid, agent_pid = web["pid"], agent["pid"]
        try:
            self.process.kill()  # forced launcher death: no cleanup code runs
            self.process.wait(timeout=12)
            # The assistant must close its port and exit on its own; the web child is
            # stopped by the normal cleanup path and is cleaned up below for this test.
            deadline = time.monotonic() + 5
            while (listening(self.agent_port) or self._alive(agent_pid)) \
                    and time.monotonic() < deadline:
                time.sleep(0.05)
            self.assertFalse(listening(self.agent_port),
                             "assistant kept the port after the launcher was killed")
            self.assertFalse(self._alive(agent_pid), "assistant process survived the launcher")
        finally:
            # The forced-kill path does not reach the launcher's cleanup for the web
            # child; end only the process this test started.
            for pid in (agent_pid, web_pid):
                try:
                    os.kill(pid, signal.SIGKILL)
                except OSError:
                    pass
            self.wait_until_free()

    @staticmethod
    def _alive(pid):
        try:
            os.kill(pid, 0)
        except OSError:
            return False
        return True

    def test_foreign_agent_listener_is_reported_and_left_running(self):
        web_port, _ = unused_ports()
        with socket.socket() as foreign:
            foreign.bind(("127.0.0.1", 0))
            foreign.listen()
            foreign_port = foreign.getsockname()[1]
            result = subprocess.run(
                [sys.executable, "-u", str(launcher.ROOT / "main.py"), "--port", str(web_port),
                 "--agent-port", str(foreign_port), "--no-lab"],
                cwd=self.tmp.name, capture_output=True, text=True, timeout=60)
            self.assertEqual(result.returncode, 1)
            self.assertIn("Assistant port", result.stderr)
            self.assertIn("No existing process was stopped", result.stderr)
            self.assertTrue(listening(foreign_port), "launcher closed a program it does not own")
        self.assertFalse(listening(web_port), "web must not start when the assistant port is taken")


class StandaloneAgentTests(unittest.TestCase):
    """`node agent/index.mjs` keeps working without the launcher and without its pipe."""

    def setUp(self):
        node, warning = launcher.find_node()
        if not node:
            self.skipTest(warning)
        self.node = node
        self.port = unused_ports(1)[0]
        self.process = None

    def tearDown(self):
        if self.process and self.process.poll() is None:
            self.process.kill()
            self.process.wait(timeout=10)

    def start_agent(self, stdin):
        env = dict(os.environ, TA_AGENT_HOST="127.0.0.1", TA_AGENT_PORT=str(self.port))
        env.pop("TA_AGENT_PARENT_STDIN", None)
        options = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {
            "start_new_session": True,
        }
        self.process = subprocess.Popen(
            [self.node, str(launcher.ROOT / "agent" / "index.mjs")], cwd=str(launcher.ROOT),
            env=env, stdin=stdin, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **options)
        child = SimpleNamespace(name="Standalone agent", pid=self.process.pid,
                                poll=self.process.poll)
        launcher.wait_ready(child, self.port, "/health", "tradingassistant-agent", 45)

    def test_standalone_agent_starts_and_stops_with_sigterm(self):
        self.start_agent(subprocess.DEVNULL)
        self.process.send_signal(signal.CTRL_BREAK_EVENT if os.name == "nt" else signal.SIGTERM)
        self.process.wait(timeout=12)
        self.assertEqual(self.process.returncode, 0)
        deadline = time.monotonic() + 3
        while listening(self.port) and time.monotonic() < deadline:
            time.sleep(0.05)
        self.assertFalse(listening(self.port))

    def test_standalone_agent_ignores_parent_stdin_eof(self):
        self.start_agent(subprocess.PIPE)
        self.process.stdin.close()  # no launcher manages this process; EOF must be ignored
        time.sleep(0.5)
        self.assertIsNone(self.process.poll(), "standalone agent exited on unrelated stdin EOF")
        self.assertEqual(launcher.local_json(self.port, "/health")["service"],
                         "tradingassistant-agent")


if __name__ == "__main__":
    unittest.main()
