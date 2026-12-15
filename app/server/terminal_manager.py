#!/usr/bin/env python3
"""Persistent interactive PTY terminals for scripts and shells."""

import codecs
import json
import os
import pty
import queue
import shlex
import shutil
import subprocess
import threading
import uuid
from datetime import datetime
from pathlib import Path

from pty_utils import (
    clamp_winsize,
    make_pty_preexec,
    set_pty_winsize,
    terminate_process_group,
    write_all,
)

TERMINAL_LOCK = threading.Lock()

# ANSI SGR — info banner color
_ANSI_GREEN = "\x1b[32m"
_ANSI_RESET = "\x1b[0m"


def _now():
    return datetime.now().isoformat()


def _detect_shell():
    candidates = [os.environ.get("SHELL"), "/bin/bash", "/bin/sh"]
    for cand in candidates:
        if cand and os.path.isfile(cand) and os.access(cand, os.X_OK):
            return cand
    return shutil.which("bash") or shutil.which("sh") or "/bin/sh"


class TerminalManager:
    def __init__(self, config_dir):
        self.config_dir = Path(config_dir)
        self.terminals_dir = self.config_dir / "terminals"
        self.terminals_dir.mkdir(parents=True, exist_ok=True)
        self._active = {}
        self.recover_stale_running()

    def recover_stale_running(self):
        for meta in self._iter_meta_files():
            if meta.get("status") in ("running", "pending"):
                meta["status"] = "interrupted"
                meta["finished_at"] = _now()
                meta["exit_code"] = meta.get("exit_code", -1)
                self._write_meta(meta["id"], meta)
                log_path = self._log_path(meta["id"])
                with open(log_path, "ab") as fh:
                    fh.write("\r\n[服务重启，后台任务已中断]\r\n".encode("utf-8"))

    def _meta_path(self, terminal_id):
        return self.terminals_dir / f"{terminal_id}.json"

    def _log_path(self, terminal_id):
        return self.terminals_dir / f"{terminal_id}.log"

    def _iter_meta_files(self):
        for path in sorted(self.terminals_dir.glob("*.json"), reverse=True):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(data, dict) and data.get("id"):
                    yield data
            except (OSError, json.JSONDecodeError):
                continue

    def _read_meta(self, terminal_id):
        path = self._meta_path(terminal_id)
        if not path.is_file():
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else None
        except (OSError, json.JSONDecodeError):
            return None

    def _write_meta(self, terminal_id, meta):
        self._meta_path(terminal_id).write_text(
            json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8"
        )

    def _append_log_and_broadcast(self, terminal_id, text):
        if not text:
            return
        raw = text.encode("utf-8")
        with TERMINAL_LOCK:
            log_path = self._log_path(terminal_id)
            with open(log_path, "ab") as fh:
                fh.write(raw)
                new_size = fh.tell()
            active = self._active.get(terminal_id)
            if active:
                subs = list(active.get("subscribers") or ())
                for q in subs:
                    try:
                        q.put_nowait((text, new_size))
                    except queue.Full:
                        pass

    def _notify_eof(self, terminal_id):
        with TERMINAL_LOCK:
            active = self._active.get(terminal_id)
            if active:
                for q in list(active.get("subscribers") or ()):
                    try:
                        q.put_nowait(None)
                    except queue.Full:
                        pass

    def _read_log_from_unlocked(self, terminal_id, offset=0):
        path = self._log_path(terminal_id)
        if not path.is_file():
            return "", 0
        size = path.stat().st_size
        if offset < 0:
            offset = 0
        if offset >= size:
            return "", size
        with open(path, "rb") as fh:
            fh.seek(offset)
            data = fh.read()
        return data.decode("utf-8", errors="replace"), size

    def _read_log_from(self, terminal_id, offset=0):
        with TERMINAL_LOCK:
            return self._read_log_from_unlocked(terminal_id, offset)

    def list_terminals(self):
        items = []
        for meta in self._iter_meta_files():
            tid = meta["id"]
            log_size = self._log_size(tid)
            items.append(self._public_meta(meta, log_size))
        items.sort(key=lambda x: x.get("created_at") or "", reverse=True)
        return {"terminals": items}

    def _public_meta(self, meta, log_size=0):
        tid = meta["id"]
        with TERMINAL_LOCK:
            active = self._active.get(tid)
            live = bool(active and active.get("pty_master") is not None)
        return {
            "id": tid,
            "kind": meta.get("kind", "script"),
            "title": meta.get("title") or Path(meta.get("script_path", "")).name or tid,
            "script_path": meta.get("script_path", ""),
            "args": meta.get("args", ""),
            "cwd": meta.get("cwd", ""),
            "status": meta.get("status", "unknown"),
            "exit_code": meta.get("exit_code"),
            "created_at": meta.get("created_at"),
            "started_at": meta.get("started_at"),
            "finished_at": meta.get("finished_at"),
            "runtime": meta.get("runtime") or {},
            "log_size": log_size,
            "interactive": live and meta.get("status") == "running",
        }

    def get_terminal(self, terminal_id, offset=0):
        meta = self._read_meta(terminal_id)
        if not meta:
            return None
        output, log_size = self._read_log_from(terminal_id, offset)
        pub = self._public_meta(meta, log_size)
        pub["output"] = output
        pub["offset"] = offset
        return pub

    def subscribe(self, terminal_id, offset=0):
        """Atomically read backlog from offset and attach a live queue if active."""
        with TERMINAL_LOCK:
            meta = self._read_meta(terminal_id)
            if not meta:
                return None, "", 0, None
            backlog, size = self._read_log_from_unlocked(terminal_id, offset)
            active = self._active.get(terminal_id)
            sub_queue = None
            if active is not None or meta.get("status") in ("pending", "running"):
                sub_queue = queue.Queue(maxsize=512)
                if active is not None:
                    active.setdefault("subscribers", set()).add(sub_queue)
            pub = {
                "id": terminal_id,
                "kind": meta.get("kind", "script"),
                "title": meta.get("title") or Path(meta.get("script_path", "")).name or terminal_id,
                "script_path": meta.get("script_path", ""),
                "args": meta.get("args", ""),
                "cwd": meta.get("cwd", ""),
                "status": meta.get("status", "unknown"),
                "exit_code": meta.get("exit_code"),
                "runtime": meta.get("runtime") or {},
                "log_size": size,
                "interactive": bool(
                    active and active.get("pty_master") is not None and meta.get("status") == "running"
                ),
            }
            return pub, backlog, size, sub_queue

    def unsubscribe(self, terminal_id, sub_queue):
        if sub_queue is None:
            return
        with TERMINAL_LOCK:
            active = self._active.get(terminal_id)
            if active and "subscribers" in active:
                active["subscribers"].discard(sub_queue)

    def delete_terminal(self, terminal_id):
        with TERMINAL_LOCK:
            if terminal_id in self._active:
                raise ValueError("终端仍在运行，请先停止任务")
        meta = self._read_meta(terminal_id)
        if not meta:
            raise ValueError("Terminal not found")
        if meta.get("status") == "running":
            raise ValueError("终端仍在运行，请先停止任务")
        try:
            self._meta_path(terminal_id).unlink(missing_ok=True)
            self._log_path(terminal_id).unlink(missing_ok=True)
        except OSError as exc:
            raise ValueError(str(exc)) from exc
        return {"deleted": terminal_id}

    def create_and_run(self, script_path, args_str, cwd_str, runtime, env_manager, cols=80, rows=24):
        terminal_id = uuid.uuid4().hex[:12]
        target = Path(script_path)
        title = target.name or terminal_id
        cmd_line = runtime.get("python_path", "python3") + " " + script_path
        if args_str:
            cmd_line += " " + args_str

        cwd = cwd_str if cwd_str else str(target.parent)
        cols, rows = clamp_winsize(cols, rows)

        meta = {
            "id": terminal_id,
            "kind": "script",
            "title": title,
            "script_path": script_path,
            "args": args_str or "",
            "cwd": cwd,
            "runtime": runtime,
            "status": "pending",
            "exit_code": None,
            "created_at": _now(),
            "started_at": None,
            "finished_at": None,
            "background": True,
        }
        self._write_meta(terminal_id, meta)

        header = f"{_ANSI_GREEN}$ {cmd_line}{_ANSI_RESET}\r\n"
        if runtime.get("mode") == "venv" and runtime.get("venv_path"):
            header += f"{_ANSI_GREEN}# venv: {runtime['venv_path']}{_ANSI_RESET}\r\n"
        self._log_path(terminal_id).write_bytes(header.encode("utf-8"))

        cmd = [runtime["python_path"], str(target)]
        if args_str:
            try:
                cmd.extend(shlex.split(args_str))
            except ValueError:
                cmd.append(args_str)

        with TERMINAL_LOCK:
            self._active[terminal_id] = {
                "proc": None,
                "pty_master": None,
                "subscribers": set(),
            }

        thread = threading.Thread(
            target=self._run_process,
            args=(terminal_id, cmd, cwd, runtime, env_manager, cols, rows),
            daemon=True,
        )
        thread.start()
        return self._public_meta(meta, self._log_size(terminal_id))

    def create_shell(self, cwd_str, script_path, runtime, env_manager, cols=80, rows=24):
        """Spawn a standalone interactive shell terminal (bash/sh) with active venv."""
        terminal_id = uuid.uuid4().hex[:12]
        shell_bin = _detect_shell()
        shell_name = Path(shell_bin).name

        cwd = ""
        if cwd_str and os.path.isdir(cwd_str):
            cwd = cwd_str
        elif script_path and os.path.isdir(str(Path(script_path).parent)):
            cwd = str(Path(script_path).parent)
        else:
            home = os.path.expanduser("~")
            cwd = home if os.path.isdir(home) else "/"

        dir_label = Path(cwd).name or cwd
        title = f"{shell_name} ({dir_label})"
        cols, rows = clamp_winsize(cols, rows)

        meta = {
            "id": terminal_id,
            "kind": "shell",
            "title": title,
            "script_path": script_path or "",
            "args": "",
            "cwd": cwd,
            "runtime": runtime or {},
            "status": "pending",
            "exit_code": None,
            "created_at": _now(),
            "started_at": None,
            "finished_at": None,
            "background": True,
        }
        self._write_meta(terminal_id, meta)

        banner = ""
        if runtime and runtime.get("mode") == "venv" and runtime.get("venv_path"):
            banner = f"{_ANSI_GREEN}# 交互式终端 — venv: {runtime['venv_path']}{_ANSI_RESET}\r\n"
        self._log_path(terminal_id).write_bytes(banner.encode("utf-8"))

        cmd = [shell_bin, "-i"] if shell_name in ("bash", "zsh") else [shell_bin]

        with TERMINAL_LOCK:
            self._active[terminal_id] = {
                "proc": None,
                "pty_master": None,
                "subscribers": set(),
            }

        thread = threading.Thread(
            target=self._run_process,
            args=(terminal_id, cmd, cwd, runtime or {}, env_manager, cols, rows),
            daemon=True,
        )
        thread.start()
        return self._public_meta(meta, self._log_size(terminal_id))

    def _run_process(self, terminal_id, cmd, cwd, runtime, env_manager, cols, rows):
        meta = self._read_meta(terminal_id)
        if not meta:
            with TERMINAL_LOCK:
                self._active.pop(terminal_id, None)
            return
        meta["status"] = "running"
        meta["started_at"] = _now()
        self._write_meta(terminal_id, meta)

        proc_env = env_manager.build_script_env(runtime)
        proc_env["TERM"] = "xterm-256color"
        proc_env["COLORTERM"] = "truecolor"
        proc_env.setdefault("LANG", "C.UTF-8")

        master_fd = None
        slave_fd = None
        proc = None
        try:
            master_fd, slave_fd = pty.openpty()
            set_pty_winsize(master_fd, cols, rows)
            set_pty_winsize(slave_fd, cols, rows)

            proc = subprocess.Popen(
                cmd,
                stdin=slave_fd,
                stdout=slave_fd,
                stderr=slave_fd,
                cwd=cwd,
                env=proc_env,
                close_fds=True,
                preexec_fn=make_pty_preexec(slave_fd),
            )
            os.close(slave_fd)
            slave_fd = None

            with TERMINAL_LOCK:
                active = self._active.setdefault(terminal_id, {"subscribers": set()})
                active["proc"] = proc
                active["pty_master"] = master_fd
                for q in list(active.get("subscribers") or ()):
                    try:
                        q.put_nowait(("__status__", "running", None, True))
                    except queue.Full:
                        pass

            def _read_pty():
                decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
                try:
                    while True:
                        try:
                            data = os.read(master_fd, 4096)
                        except OSError:
                            break
                        if not data:
                            break
                        text = decoder.decode(data, final=False)
                        if text:
                            self._append_log_and_broadcast(terminal_id, text)
                    tail = decoder.decode(b"", final=True)
                    if tail:
                        self._append_log_and_broadcast(terminal_id, tail)
                finally:
                    try:
                        os.close(master_fd)
                    except OSError:
                        pass
                    with TERMINAL_LOCK:
                        active = self._active.get(terminal_id)
                        if active and active.get("pty_master") == master_fd:
                            active["pty_master"] = None

            reader = threading.Thread(target=_read_pty, daemon=True)
            reader.start()

            proc.wait()
            reader.join(timeout=5)
            exit_code = proc.returncode

            meta = self._read_meta(terminal_id) or meta
            if meta.get("status") != "killed":
                meta["status"] = "done"
                meta["exit_code"] = exit_code
                meta["finished_at"] = _now()
                self._write_meta(terminal_id, meta)
        except Exception as exc:
            if slave_fd is not None:
                try:
                    os.close(slave_fd)
                except OSError:
                    pass
            if master_fd is not None:
                try:
                    os.close(master_fd)
                except OSError:
                    pass
            meta = self._read_meta(terminal_id) or meta
            meta["status"] = "error"
            meta["exit_code"] = -1
            meta["finished_at"] = _now()
            self._write_meta(terminal_id, meta)
            self._append_log_and_broadcast(terminal_id, f"\r\n[Error: {exc}]\r\n")
        finally:
            self._notify_eof(terminal_id)
            with TERMINAL_LOCK:
                self._active.pop(terminal_id, None)

    def write_input(self, terminal_id, data):
        """Write raw UTF-8 terminal input bytes directly to PTY master."""
        with TERMINAL_LOCK:
            active = self._active.get(terminal_id)
            meta = self._read_meta(terminal_id)
            if not meta or meta.get("status") != "running" or not active:
                raise ValueError("Terminal not accepting input")
            master = active.get("pty_master")
            if master is None:
                raise ValueError("Interactive input unavailable")
        if not data:
            return
        try:
            write_all(master, data.encode("utf-8"))
        except OSError as exc:
            raise ValueError(str(exc)) from exc

    def write_stdin(self, terminal_id, line):
        """Backwards-compatible line-oriented input."""
        if line and not line.endswith("\n"):
            line += "\n"
        self.write_input(terminal_id, line)

    def resize_terminal(self, terminal_id, cols, rows):
        with TERMINAL_LOCK:
            active = self._active.get(terminal_id)
            master = active.get("pty_master") if active else None
        if master is None:
            return False
        return set_pty_winsize(master, cols, rows)

    def stop_terminal(self, terminal_id):
        with TERMINAL_LOCK:
            active = self._active.get(terminal_id)
            meta = self._read_meta(terminal_id)
            if not meta:
                raise ValueError("Terminal not found")
            if meta.get("status") != "running":
                return self._public_meta(meta, self._log_size(terminal_id))
            proc = active.get("proc") if active else None
            master = active.get("pty_master") if active else None
            if master is not None:
                try:
                    os.close(master)
                except OSError:
                    pass
                active["pty_master"] = None
        terminate_process_group(proc, timeout=3)
        meta = self._read_meta(terminal_id) or meta
        meta["status"] = "killed"
        meta["exit_code"] = -9
        meta["finished_at"] = _now()
        self._write_meta(terminal_id, meta)
        self._append_log_and_broadcast(terminal_id, "\r\n[Process killed by user]\r\n")
        self._notify_eof(terminal_id)
        with TERMINAL_LOCK:
            self._active.pop(terminal_id, None)
        return self._public_meta(meta, self._log_size(terminal_id))

    def _log_size(self, terminal_id):
        path = self._log_path(terminal_id)
        return path.stat().st_size if path.is_file() else 0

    def is_running(self, terminal_id):
        meta = self._read_meta(terminal_id)
        return bool(meta and meta.get("status") == "running")
