#!/usr/bin/env python3
"""Start the TradingAssistant web and research assistant with one command."""

import argparse
import http.client
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import time
import webbrowser

from backend.paths import ROOT
from backend.runtime.process import ManagedProcess


MIN_NODE = (22, 19, 0)
LAB_PYTHON = ROOT / ".cache" / "venvs" / "lab" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
MAX_JSON_BYTES = 64 * 1024


class StartupError(Exception):
    pass


def port_number(value):
    try:
        port = int(value)
    except ValueError:
        raise argparse.ArgumentTypeError("port must be an integer") from None
    if not 1 <= port <= 65535:
        raise argparse.ArgumentTypeError("port must be between 1 and 65535")
    return port


def startup_seconds(value):
    try:
        seconds = float(value)
    except ValueError:
        raise argparse.ArgumentTypeError("timeout must be a number") from None
    if not 1 <= seconds <= 120:
        raise argparse.ArgumentTypeError("timeout must be between 1 and 120 seconds")
    return seconds


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=port_number, default=8765, help="web port (default: 8765)")
    parser.add_argument("--agent-port", type=port_number, default=8766, help="assistant port (default: 8766)")
    parser.add_argument("--web-only", action="store_true", help="do not start the assistant service")
    parser.add_argument("--lab-demo", action="store_true",
                        help="require the synthetic-data JupyterLab demo (started automatically once "
                             "`python setup_env.py lab` has been run)")
    parser.add_argument("--no-lab", action="store_true", help="do not start the JupyterLab demo")
    parser.add_argument("--lab-python", help="Python executable with jupyterlab and ipykernel installed")
    parser.add_argument("--open-browser", action="store_true", help="open the local page once ready")
    parser.add_argument("--startup-timeout", type=startup_seconds, default=45,
                        help="maximum readiness wait per service, in seconds")
    args = parser.parse_args(argv)
    if args.port == args.agent_port:
        parser.error("web and assistant ports must be different")
    if args.lab_python and not args.lab_demo:
        parser.error("--lab-python requires --lab-demo")
    if args.no_lab and args.lab_demo:
        parser.error("--no-lab and --lab-demo cannot be combined")
    return args


def check_port(port, name):
    try:
        with socket.socket() as probe:
            if os.name == "nt":
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            else:
                # Allow an immediate restart: TIME_WAIT from the previous instance must
                # not be reported as "port unavailable" (the server itself reuses too).
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            probe.bind(("127.0.0.1", port))
    except OSError:
        raise StartupError(
            f"{name} port {port} is unavailable. Stop the old service yourself, or choose "
            "different --port / --agent-port values. No existing process was stopped.") from None


def find_node():
    node = shutil.which("node")
    if not node:
        return None, "Node.js is missing. Install Node.js >= 22.19.0, then restart."
    try:
        result = subprocess.run([node, "--version"], capture_output=True, text=True, timeout=5)
        match = re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)\s*", result.stdout)
        if result.returncode or not match or tuple(map(int, match.groups())) < MIN_NODE:
            return None, "Node.js >= 22.19.0 is required. Upgrade Node.js, then restart."
    except (OSError, subprocess.TimeoutExpired):
        return None, "Node.js could not be checked. Check your Node.js installation."
    try:
        dependencies = json.loads((ROOT / "agent" / "package.json").read_text(encoding="utf-8"))["dependencies"]
        if not isinstance(dependencies, dict):
            raise ValueError
        for name, version in dependencies.items():
            installed = ROOT / "agent" / "node_modules" / name / "package.json"
            metadata = json.loads(installed.read_text(encoding="utf-8"))
            if not isinstance(metadata, dict) or metadata.get("version") != version:
                raise ValueError
    except (OSError, ValueError, KeyError, TypeError):
        return None, "Assistant dependencies are missing or outdated. In agent/, run npm ci once, then restart."
    return node, None


def _has_lab(python):
    try:
        return subprocess.run([str(python), "-c", "import jupyterlab, ipykernel"],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def check_lab(args):
    """Use the project Lab environment automatically; --lab-demo makes a missing Lab an error."""
    if args.no_lab:
        return
    if not args.lab_demo:
        if LAB_PYTHON.is_file() and _has_lab(LAB_PYTHON):
            args.lab_demo, args.lab_python = True, str(LAB_PYTHON)
        else:
            print("[Notebook] 未找到项目 Lab 环境，代码查看暂不可用。先运行一次 `python setup_env.py lab`"
                  "（按 requirements/lab.<platform>.lock.txt 的哈希锁安装），再重新启动 `python main.py`。"
                  "启动不会自动联网安装。", flush=True)
        return
    python = args.lab_python or (str(LAB_PYTHON) if LAB_PYTHON.is_file() else sys.executable)
    if _has_lab(python):
        args.lab_python = python
        return
    raise StartupError(
        "项目 Lab 环境不可用。先运行一次 `python setup_env.py lab`，或省略 --lab-demo。"
        "启动过程不会自动安装任何依赖。")


def local_json(port, path, timeout=0.5):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    try:
        connection.request("GET", path)
        response = connection.getresponse()
        raw = response.read(MAX_JSON_BYTES + 1)
        if response.status != 200 or len(raw) > MAX_JSON_BYTES:
            return None
        body = json.loads(raw)
        return body if isinstance(body, dict) else None
    except (OSError, ValueError, http.client.HTTPException):
        return None
    finally:
        connection.close()


def wait_ready(child, port, path, service, timeout):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if child.poll() is not None:
            raise StartupError(f"{child.name} exited before it was ready. Check its startup output.")
        body = local_json(port, path, timeout=min(0.5, max(0.01, deadline - time.monotonic())))
        # Check ownership as well as identity; an occupied port must never count as our child.
        if (body and body.get("service") == service and body.get("pid") == child.pid
                and (body.get("ok") is True or body.get("status") == "ok")
                and child.poll() is None):
            return
        time.sleep(min(0.1, max(0, deadline - time.monotonic())))
    raise StartupError(f"{child.name} did not become ready within {timeout:g} seconds.")


def print_model_status(port):
    body = local_json(port, "/api/agent/models", timeout=1)
    models = body.get("models") if body else None
    if not isinstance(models, list):
        print("[AI] Model configuration could not be checked. Open AI settings.", flush=True)
    elif not any(isinstance(model, dict) and model.get("hasKey") is True for model in models):
        print("[AI] No model with credentials configured. Add your provider in the page's AI settings.",
              flush=True)
    else:
        print("[AI] Saved models found; connections are NOT tested at startup. Select a real provider "
              "in AI settings (test/mock models cannot answer real questions).", flush=True)


def running_instance(args):
    """Return the web health body when a complete instance already serves the requested ports.

    Only health responses that identify this project's services count; a foreign program
    holding a port is still reported as an error by check_port and is never stopped.
    """
    web = local_json(args.port, "/api/health")
    if not (web and web.get("service") == "tradingassistant-web" and web.get("ok") is True):
        return None
    if args.web_only:
        return web
    agent = local_json(args.agent_port, "/health")
    if not (agent and agent.get("service") == "tradingassistant-agent"
            and (agent.get("ok") is True or agent.get("status") == "ok")):
        return None
    return web


def _interrupt(signum, frame):
    raise KeyboardInterrupt


def run(args):
    existing = running_instance(args)
    if existing:
        print(f"[Ready] http://127.0.0.1:{args.port}/ 已有完整实例在运行；本次启动没有启动新服务，"
              "也不会停止已有进程。需要重启时，先在该实例的终端按 Ctrl+C 停止。", flush=True)
        return 0
    children = []
    try:
        check_port(args.port, "Web")
        node, warning = (None, None) if args.web_only else find_node()
        if warning:
            print(f"[AI unavailable] {warning}\n[Web] Continuing in web-only mode.", flush=True)
        if node:
            check_port(args.agent_port, "Assistant")
        check_lab(args)
        env = dict(os.environ, PYTHONUTF8="1", PYTHONIOENCODING="utf-8",
                   TA_AGENT_HOST="127.0.0.1", TA_AGENT_PORT=str(args.agent_port))
        if node:
            print("[Starting] Research assistant service...", flush=True)
            agent = None
            try:
                # Managed mode only: the stdin pipe is a parent-liveness channel. If the
                # launcher disappears (Ctrl+C cleanup, closed terminal, crash or SIGKILL)
                # the write end closes, Node sees EOF and shuts itself down.
                agent_env = dict(env, TA_AGENT_PARENT_STDIN="1")
                agent = ManagedProcess("Assistant", [node, str(ROOT / "agent" / "index.mjs")],
                                       ROOT, agent_env, stdin=subprocess.PIPE)
                children.append(agent)
                wait_ready(agent, args.agent_port, "/health", "tradingassistant-agent", args.startup_timeout)
            except (StartupError, OSError) as exc:
                if agent:
                    agent.stop()
                node = None
                reason = str(exc) if isinstance(exc, StartupError) else "The research assistant could not be launched."
                print(f"[AI unavailable] {reason}\n[Web] Continuing in web-only mode.", flush=True)
            else:
                print("[Ready] Research assistant runtime (model access and research tools are separate capabilities).",
                      flush=True)
        web_command = [
            sys.executable, "-u", "-m", "backend.server", "--port", str(args.port),
            "--agent-port", str(args.agent_port),
        ]
        if args.lab_demo:
            web_command += ["--lab-demo", "--lab-python", args.lab_python or sys.executable]
        print("[Starting] Web service...", flush=True)
        web = ManagedProcess("Web", web_command, ROOT, env)
        children.append(web)
        wait_ready(web, args.port, "/api/health", "tradingassistant-web", args.startup_timeout)
        print(f"\n[Ready] http://127.0.0.1:{args.port}/", flush=True)
        if node:
            print_model_status(args.port)
        else:
            print("[AI] The research assistant was not started by this launcher.", flush=True)
        if args.lab_demo:
            print("[Notebook] JupyterLab ready: 回测列表的“代码查看”打开该任务真实 Notebook；"
                  "旧 bt_1~bt_5 为合成演示。", flush=True)
        research = ROOT / ".cache" / "venvs" / "research" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
        print("[Research] TradingAgents four-team environment found." if research.is_file() else
              "[Research] Four-team research needs `python setup_env.py research` once, then restart.", flush=True)
        print("Keep this terminal open. Press Ctrl+C (or close this terminal) to stop the "
              "services started here.", flush=True)
        if args.open_browser:
            try:
                webbrowser.open(f"http://127.0.0.1:{args.port}/")
            except (webbrowser.Error, OSError):
                print("[Web] Could not open a browser; use the local URL above.", flush=True)
        failed = {child.name for child in children if child.closed}
        while True:
            for child in children:
                if child.name in failed or child.poll() is None:
                    continue
                if child is web:
                    raise StartupError("Web service stopped unexpectedly.")
                failed.add(child.name)
                child.stop()
                print("[AI unavailable] Assistant stopped. Web remains available; restart main.py "
                      "to restore the research assistant.", flush=True)
            time.sleep(0.25)
    finally:
        for child in reversed(children):
            child.stop()


def main(argv=None):
    args = parse_args(argv)
    previous = {}
    try:
        for name in ("SIGTERM", "SIGBREAK", "SIGHUP"):
            sig = getattr(signal, name, None)
            if sig is not None:
                previous[sig] = signal.signal(sig, _interrupt)
        run(args)
    except KeyboardInterrupt:
        print("\n[Stopped] Services started by this launcher have been closed.", flush=True)
        return 0
    except StartupError as exc:
        print(f"[Startup failed] {exc}", file=sys.stderr, flush=True)
        return 1
    except OSError:
        print("[Startup failed] Could not launch or manage a local service. Check permissions "
              "and installed dependencies.", file=sys.stderr, flush=True)
        return 1
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)
    return 0


if __name__ == "__main__":
    sys.exit(main())
