"""Private JSON-lines transport for a single Unix PTY. No network listener."""
import base64
import errno
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios
import time


def emit(event):
    sys.stdout.write(json.dumps(event) + "\n")
    sys.stdout.flush()


def main():
    cols, rows = int(sys.argv[1]), int(sys.argv[2])
    shell = os.environ.get("SHELL") or "/bin/sh"
    if not os.path.isabs(shell) or not os.access(shell, os.X_OK):
        raise RuntimeError("Configured login shell is not executable")
    pid, master = pty.fork()
    if pid == 0:
        os.environ["TERM"] = "xterm-256color"
        os.execv(shell, [shell, "-i"])
    status = None
    foreground = pid
    def stop(_signum, _frame):
        raise InterruptedError("Terminal stopped")
    signal.signal(signal.SIGHUP, stop)
    signal.signal(signal.SIGTERM, stop)
    os.set_blocking(master, False)
    pending = bytearray()
    incoming = bytearray()
    try:
        fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
        emit({"type": "terminal_opened", "cols": cols, "rows": rows})
        while True:
            readable, writable, _ = select.select([0, master], [master] if pending else [], [], 0.1)
            if master in readable:
                try:
                    chunk = os.read(master, 16384)
                except OSError as error:
                    if error.errno != errno.EIO:
                        raise
                    chunk = b""
                if not chunk:
                    break
                emit({"type": "terminal_output", "data": base64.b64encode(chunk).decode("ascii")})
            if 0 in readable:
                chunk = os.read(0, 16384)
                if not chunk:
                    break
                incoming.extend(chunk)
                if len(incoming) > 131072:
                    raise RuntimeError("Terminal control buffer exceeded")
                while b"\n" in incoming:
                    line, _, incoming = incoming.partition(b"\n")
                    command = json.loads(line)
                    if command["type"] == "terminal_close":
                        return
                    if command["type"] == "terminal_input":
                        pending.extend(command["data"].encode("utf-8"))
                        if len(pending) > 262144:
                            raise RuntimeError("Terminal input buffer exceeded")
                    elif command["type"] == "terminal_resize":
                        fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", command["rows"], command["cols"], 0, 0))
            if master in writable and pending:
                try:
                    count = os.write(master, pending)
                    del pending[:count]
                except BlockingIOError:
                    pass
    except InterruptedError:
        pass
    finally:
        try:
            foreground = os.tcgetpgrp(master)
        except OSError:
            pass
        signal.signal(signal.SIGHUP, signal.SIG_IGN)
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        os.close(master)
        groups = {group for group in (pid, foreground) if group > 0}
        for group in groups:
            try:
                os.killpg(group, signal.SIGHUP)
            except (ProcessLookupError, PermissionError):
                pass
        deadline = time.monotonic() + 0.5
        while time.monotonic() < deadline:
            waited, result = os.waitpid(pid, os.WNOHANG)
            if waited:
                status = result
                break
            time.sleep(0.02)
        for group in groups:
            try:
                os.killpg(group, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
        if status is None:
            _, status = os.waitpid(pid, 0)
        emit({"type": "terminal_exit", "code": os.WEXITSTATUS(status) if os.WIFEXITED(status) else None,
              "signal": os.WTERMSIG(status) if os.WIFSIGNALED(status) else None})


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        emit({"type": "terminal_error", "message": str(error)})
        sys.exit(1)
