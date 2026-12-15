#!/usr/bin/env python3
"""POSIX PTY helpers (controlling terminal, window resize, raw writes, group kill)."""

import os
import signal
import struct

try:
    import fcntl
    import termios
except ImportError:  # pragma: no cover - non-POSIX dev hosts
    fcntl = None
    termios = None


def clamp_winsize(cols, rows, default_cols=80, default_rows=24):
    try:
        c = int(cols)
    except (TypeError, ValueError):
        c = default_cols
    try:
        r = int(rows)
    except (TypeError, ValueError):
        r = default_rows
    c = max(2, min(500, c))
    r = max(1, min(500, r))
    return c, r


def set_pty_winsize(fd, cols, rows):
    """Update PTY window dimensions (TIOCSWINSZ)."""
    if fd is None or fcntl is None or termios is None:
        return False
    c, r = clamp_winsize(cols, rows)
    try:
        winsize = struct.pack("HHHH", r, c, 0, 0)
        fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)
        return True
    except OSError:
        return False


def make_pty_preexec(slave_fd):
    """Return a preexec_fn that creates a new session and sets controlling TTY.

    This ensures Ctrl+C (SIGINT), getpass, curses, and interactive shells work properly.
    """
    def _preexec():
        os.setsid()
        if fcntl is not None and termios is not None:
            try:
                fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
            except OSError:
                pass

    return _preexec


def write_all(fd, payload):
    """Write all bytes to a file descriptor."""
    if not payload:
        return
    view = memoryview(payload)
    total = 0
    length = len(payload)
    while total < length:
        written = os.write(fd, view[total:])
        if written <= 0:
            raise OSError("Short write to PTY")
        total += written


def terminate_process_group(proc, timeout=3):
    """Gracefully terminate a process (and its session/group), escalating to SIGKILL."""
    if proc is None or proc.poll() is not None:
        return
    try:
        pgid = os.getpgid(proc.pid)
        os.killpg(pgid, signal.SIGTERM)
    except Exception:
        try:
            proc.terminate()
        except Exception:
            pass
    try:
        proc.wait(timeout=timeout)
        return
    except Exception:
        pass
    try:
        pgid = os.getpgid(proc.pid)
        os.killpg(pgid, signal.SIGKILL)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass
    try:
        proc.wait(timeout=2)
    except Exception:
        pass
