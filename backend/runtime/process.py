"""Own and clean up a launched service tree without touching existing services."""

import ctypes
from ctypes import wintypes
import os
import signal
import subprocess


class _WindowsJob:
    def __init__(self):
        class BasicLimits(ctypes.Structure):
            _fields_ = [
                ("process_time", ctypes.c_int64), ("job_time", ctypes.c_int64),
                ("flags", wintypes.DWORD), ("min_working_set", ctypes.c_size_t),
                ("max_working_set", ctypes.c_size_t), ("active_processes", wintypes.DWORD),
                ("affinity", ctypes.c_size_t), ("priority", wintypes.DWORD),
                ("scheduling", wintypes.DWORD),
            ]

        class ExtendedLimits(ctypes.Structure):
            _fields_ = [
                ("basic", BasicLimits), ("io", ctypes.c_uint64 * 6),
                ("process_memory", ctypes.c_size_t), ("job_memory", ctypes.c_size_t),
                ("peak_process_memory", ctypes.c_size_t), ("peak_job_memory", ctypes.c_size_t),
            ]

        self.api = ctypes.WinDLL("kernel32", use_last_error=True)
        self.api.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
        self.api.CreateJobObjectW.restype = wintypes.HANDLE
        self.api.SetInformationJobObject.argtypes = [
            wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD,
        ]
        self.api.SetInformationJobObject.restype = wintypes.BOOL
        self.api.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
        self.api.AssignProcessToJobObject.restype = wintypes.BOOL
        self.api.CloseHandle.argtypes = [wintypes.HANDLE]
        self.api.CloseHandle.restype = wintypes.BOOL
        self.handle = self.api.CreateJobObjectW(None, None)
        if not self.handle:
            raise ctypes.WinError(ctypes.get_last_error())
        limits = ExtendedLimits()
        # KILL_ON_JOB_CLOSE includes grandchildren such as Jupyter kernels.
        limits.basic.flags = 0x2000
        if not self.api.SetInformationJobObject(
                self.handle, 9, ctypes.byref(limits), ctypes.sizeof(limits)):
            error = ctypes.WinError(ctypes.get_last_error())
            self.close()
            raise error

    def attach(self, process):
        if not self.api.AssignProcessToJobObject(self.handle, int(process._handle)):
            raise ctypes.WinError(ctypes.get_last_error())

    def close(self):
        if self.handle:
            self.api.CloseHandle(self.handle)
            self.handle = None


class ManagedProcess:
    def __init__(self, name, command, cwd, env=None, stdin=subprocess.DEVNULL, stdout=None, stderr=None):
        self.name = name
        self.process = None
        self.job = None
        self.closed = False
        try:
            options = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {
                "start_new_session": True,
            }
            if os.name == "nt":
                self.job = _WindowsJob()
            self.process = subprocess.Popen(
                command, cwd=str(cwd), env=env, stdin=stdin, stdout=stdout, stderr=stderr, **options)
            if self.job:
                self.job.attach(self.process)
        except BaseException:
            if self.process and self.process.poll() is None:
                self.process.kill()
                self.process.wait()
            self._close_stdin()
            if self.job:
                self.job.close()
            raise

    @property
    def pid(self):
        return self.process.pid

    def poll(self):
        return self.process.poll()

    def stop(self, timeout=3):
        if self.closed:
            return
        self.closed = True
        try:
            if os.name == "nt":
                if self.process.poll() is None:
                    try:
                        self.process.send_signal(signal.CTRL_BREAK_EVENT)
                    except OSError:
                        self.process.terminate()
            else:
                self._signal_group(signal.SIGTERM)
            # Closing the parent end of a managed stdin pipe also tells the child that
            # the launcher is going away (EOF), so it can exit even if the signal is
            # delayed or ignored.
            self._close_stdin()
            try:
                self.process.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                pass
        finally:
            self._close_stdin()
            if self.job:
                self.job.close()
            elif os.name != "nt":
                self._signal_group(signal.SIGKILL)
            if self.process.poll() is None:
                self.process.kill()
            self.process.wait()

    def _close_stdin(self):
        if self.process and self.process.stdin is not None:
            try:
                self.process.stdin.close()
            except OSError:
                pass

    def _signal_group(self, sig):
        try:
            os.killpg(self.process.pid, sig)
        except ProcessLookupError:
            pass
