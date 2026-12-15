"""Stops the SSH port-forward this milestone opened (no taskkill: the goal is a
clean, non-destructive shutdown of our own process).

    python stop-tunnel.py 25028
"""
import ctypes
import sys

pid = int(sys.argv[1])
PROCESS_TERMINATE = 0x0001
kernel32 = ctypes.windll.kernel32
handle = kernel32.OpenProcess(PROCESS_TERMINATE, False, pid)
if not handle:
    print(f"pid {pid}: not running")
    raise SystemExit(0)
ok = kernel32.TerminateProcess(handle, 0)
kernel32.CloseHandle(handle)
print(f"pid {pid}: terminated={bool(ok)}")
