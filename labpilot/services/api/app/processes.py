import ctypes
import os
from typing import Optional


PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
STILL_ACTIVE = 259
_kernel32: Optional[object] = None


def _windows_kernel32() -> Optional[object]:
    global _kernel32
    if _kernel32 is None and os.name == "nt":
        _kernel32 = ctypes.windll.kernel32
    return _kernel32


def pid_exists(pid: int) -> bool:
    """Check process liveness without signalling it.

    POSIX uses kill(pid, 0). On Windows os.kill would terminate the target
    process, so query the process handle instead.
    """
    if pid <= 0:
        return False
    if os.name == "nt":
        kernel32 = _windows_kernel32()
        if kernel32 is None:
            return False
        handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not handle:
            return False
        try:
            exit_code = ctypes.c_ulong()
            if not kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
                return False
            return int(exit_code.value) == STILL_ACTIVE
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False
