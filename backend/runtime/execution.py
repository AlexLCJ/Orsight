"""Run one child process for a backtest program, outside the web process.

``backend/backtest/jobs.py`` calls :func:`run_managed` to execute
``backend/backtest/program_runner.py``. This module owns the operating-system side of
the controlled execution boundary:

* ``start_new_session`` on POSIX (own session/process group) so timeout/cancel can
  signal the whole tree instead of only the direct child;
* an environment built from a small allow-list — never the web process environment —
  so no provider API key, token or user configuration is inherited;
* ``cwd`` is the job directory, stdout/stderr are redirected to files in that
  directory, and only tails are returned to the caller;
* wall-clock timeout and a cancel callback polled while running; the process group is
  terminated (SIGTERM, then SIGKILL after a grace period);
* POSIX ``setrlimit`` for CPU time, address space and file size (best effort on
  platforms where a limit cannot be lowered, e.g. macOS address space).

Real boundary: this is containment for a **local single-user** product, not a hostile
code sandbox. It does not add OS-level network or filesystem isolation; the runner
itself blocks file/network/process/dynamic-execution APIs in user source, and the API
status text says so instead of advertising a sandbox it does not have.
"""

from __future__ import annotations

import os
import signal
import subprocess
import time
from pathlib import Path

DEFAULT_TIMEOUT_SECONDS = 60
DEFAULT_LIMITS = {
    "cpuSeconds": DEFAULT_TIMEOUT_SECONDS + 5,
    "addressSpaceMb": 1024,
    "fileSizeMb": 64,
    "openFiles": 64,
}
#: Environment variables copied from the host process. Everything else (including all
#: credentials and user configuration) is deliberately absent from the child.
HOST_ENV_ALLOWLIST = ("PATH",)
TAIL_BYTES = 16384
TERMINATE_GRACE_SECONDS = 3.0


class ExecutionError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code, self.message = code, message


def clean_environment(tmp_dir=None, extra=None):
    """Child environment: an allow-list with no secrets or user configuration."""
    source = os.environ
    env = {}
    for key in HOST_ENV_ALLOWLIST:
        value = source.get(key)
        if value:
            env[key] = value
    if "PATH" not in env:
        env["PATH"] = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    env.update({
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "PYTHONIOENCODING": "utf-8",
        "PYTHONUTF8": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
    })
    if tmp_dir is not None:
        env["TMPDIR"] = str(tmp_dir)
    for key, value in (extra or {}).items():
        if key not in ("PATH", "LANG", "LC_ALL", "TMPDIR", "PYTHONIOENCODING", "PYTHONUTF8",
                       "PYTHONDONTWRITEBYTECODE"):
            raise ExecutionError("EXECUTION_ENV", "不允许覆盖环境变量 %s" % key)
        env[key] = str(value)
    return env


def _apply_limits(limits):
    """Return a POSIX ``preexec_fn`` that lowers resource limits in the child."""
    if os.name != "posix":
        return None
    settings = dict(DEFAULT_LIMITS)
    settings.update(limits or {})

    def apply():  # pragma: no cover - runs in the child between fork and exec
        import resource

        def lower(kind, value):
            if value is None:
                return
            try:
                soft, hard = resource.getrlimit(kind)
                target = int(value)
                if hard != resource.RLIM_INFINITY:
                    target = min(target, int(hard))
                resource.setrlimit(kind, (target, hard))
            except (ValueError, OSError):
                pass

        lower(resource.RLIMIT_CPU, settings.get("cpuSeconds"))
        lower(resource.RLIMIT_AS, int(settings["addressSpaceMb"]) * 1024 * 1024
              if settings.get("addressSpaceMb") else None)
        lower(resource.RLIMIT_FSIZE, int(settings["fileSizeMb"]) * 1024 * 1024
              if settings.get("fileSizeMb") else None)
        lower(resource.RLIMIT_NOFILE, settings.get("openFiles"))

    return apply


def _read_tail(path, limit=TAIL_BYTES):
    try:
        data = Path(path).read_bytes()
    except OSError:
        return ""
    return data[-limit:].decode("utf-8", "replace")


def _signal_group(process, sig):
    try:
        os.killpg(process.pid, sig)
    except (ProcessLookupError, PermissionError, OSError):
        try:
            process.send_signal(sig)
        except (ProcessLookupError, OSError):
            pass


def _terminate(process, grace=TERMINATE_GRACE_SECONDS):
    """Terminate the child's whole process group, escalating to SIGKILL."""
    if process.poll() is not None:
        return
    if os.name == "nt":  # pragma: no cover - Windows is not the primary target
        try:
            process.terminate()
        except OSError:
            pass
        try:
            process.wait(timeout=grace)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
        return
    _signal_group(process, signal.SIGTERM)
    deadline = time.monotonic() + grace
    while time.monotonic() < deadline:
        if process.poll() is not None:
            return
        time.sleep(0.05)
    _signal_group(process, signal.SIGKILL)
    try:
        process.wait(timeout=grace)
    except subprocess.TimeoutExpired:
        pass


def run_managed(command, cwd, stdout_path, stderr_path, timeout_seconds=DEFAULT_TIMEOUT_SECONDS,
                cancel_check=None, limits=None, env=None, stdin=subprocess.DEVNULL,
                poll_interval=0.1):
    """Run ``command`` to completion (or timeout/cancel) and report how it ended.

    Returns ``{exitCode, signal, timedOut, cancelled, durationMs, pid, stdoutPath,
    stderrPath, stdoutTail, stderrTail}``. ``exitCode`` is ``None`` when the child was
    killed by a signal; ``signal`` is then the positive signal number.
    """
    if not command:
        raise ExecutionError("EXECUTION_INVALID", "缺少要执行的命令")
    cwd = Path(cwd)
    if not cwd.is_dir():
        raise ExecutionError("EXECUTION_INVALID", "任务目录不存在")
    stdout_path = Path(stdout_path)
    stderr_path = Path(stderr_path)
    stdout_path.parent.mkdir(parents=True, exist_ok=True)
    stderr_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        timeout_value = float(timeout_seconds)
    except (TypeError, ValueError) as exc:
        raise ExecutionError("EXECUTION_INVALID", "超时参数不正确") from exc
    if timeout_value <= 0:
        raise ExecutionError("EXECUTION_INVALID", "超时参数必须大于 0")
    child_env = clean_environment() if env is None else dict(env)
    creationflags = subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0
    preexec = _apply_limits(limits)
    started = time.monotonic()
    try:
        with stdout_path.open("wb") as out, stderr_path.open("wb") as err:
            options = {
                "cwd": str(cwd),
                "env": child_env,
                "stdin": stdin,
                "stdout": out,
                "stderr": err,
                "close_fds": True,
            }
            if os.name == "nt":
                options["creationflags"] = creationflags
            else:
                options["start_new_session"] = True
                options["preexec_fn"] = preexec
            process = subprocess.Popen(list(command), **options)
            timed_out = cancelled = False
            while True:
                if process.poll() is not None:
                    break
                if time.monotonic() - started > timeout_value:
                    timed_out = True
                    _terminate(process)
                    break
                if cancel_check is not None:
                    try:
                        should_cancel = bool(cancel_check())
                    except Exception:  # a broken cancel hook must not crash the job
                        should_cancel = False
                    if should_cancel:
                        cancelled = True
                        _terminate(process)
                        break
                time.sleep(poll_interval)
            try:
                process.wait(timeout=TERMINATE_GRACE_SECONDS)
            except subprocess.TimeoutExpired:
                if os.name != "nt":
                    _signal_group(process, signal.SIGKILL)
                else:  # pragma: no cover
                    process.kill()
                process.wait()
    except OSError as exc:
        raise ExecutionError("EXECUTION_UNAVAILABLE",
                             "无法启动策略执行进程（%s）" % type(exc).__name__) from exc
    duration_ms = int((time.monotonic() - started) * 1000)
    returncode = process.returncode
    exit_code = returncode if returncode is not None and returncode >= 0 else None
    exit_signal = -returncode if returncode is not None and returncode < 0 else None
    return {
        "exitCode": exit_code,
        "signal": exit_signal,
        "timedOut": timed_out,
        "cancelled": cancelled,
        "durationMs": duration_ms,
        "pid": process.pid,
        "stdoutPath": str(stdout_path),
        "stderrPath": str(stderr_path),
        "stdoutTail": _read_tail(stdout_path),
        "stderrTail": _read_tail(stderr_path),
    }
