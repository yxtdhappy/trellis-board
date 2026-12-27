#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Antigravity 2.0 PreToolUse(run_command) hook: bridge conversationId into task.py.

Writes a short-lived runtime shell ticket when a run_command call invokes
`task.py create|start|current|finish`. Always outputs `{}` so permission
policy is untouched.
"""
from __future__ import annotations

import hashlib
import json
import os
import shlex
import sys
import time
from pathlib import Path
from typing import Any

if sys.platform.startswith("win"):
    import io as _io

    for _stream_name in ("stdin", "stdout", "stderr"):
        _stream = getattr(sys, _stream_name, None)
        if _stream is None:
            continue
        if hasattr(_stream, "reconfigure"):
            try:
                _stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass
        elif hasattr(_stream, "detach"):
            try:
                setattr(
                    sys,
                    _stream_name,
                    _io.TextIOWrapper(_stream.detach(), encoding="utf-8", errors="replace"),
                )
            except Exception:
                pass

DIR_WORKFLOW = ".trellis"
DIR_RUNTIME = ".runtime"
DIR_SHELL_TICKETS = "shell-tickets"
PLATFORM_NAME = "antigravity"
SESSION_SUBCOMMANDS = {"create", "start", "current", "finish"}
TICKET_TTL_SECONDS = 30
CONTEXT_IDENTITY_KEYS = (
    "session_id",
    "sessionId",
    "sessionID",
    "conversation_id",
    "conversationId",
    "conversationID",
    "transcript_path",
    "transcriptPath",
    "transcript",
)


def _emit_noop() -> int:
    print("{}", flush=True)
    return 0


def _should_skip() -> bool:
    return (
        os.environ.get("TRELLIS_HOOKS") == "0"
        or os.environ.get("TRELLIS_DISABLE_HOOKS") == "1"
        or os.environ.get("ANTIGRAVITY_NON_INTERACTIVE") == "1"
    )


def _string_value(value: Any) -> str | None:
    if isinstance(value, str):
        stripped = value.strip()
        return stripped or None
    return None


def _load_hook_input() -> dict[str, Any]:
    try:
        raw = sys.stdin.read()
        data = json.loads(raw) if raw.strip() else {}
    except (OSError, ValueError, json.JSONDecodeError):
        return {}
    return data if isinstance(data, dict) else {}


def _find_trellis_root(start: Path) -> Path | None:
    try:
        current = start.resolve()
    except OSError:
        return None
    while True:
        if (current / DIR_WORKFLOW).is_dir():
            return current
        if current == current.parent:
            return None
        current = current.parent


def _resolve_repo_root(hook_input: dict[str, Any]) -> Path | None:
    candidates: list[Path] = []
    cwd_val = _string_value(hook_input.get("cwd"))
    if cwd_val:
        candidates.append(Path(cwd_val))
    workspace_paths = hook_input.get("workspacePaths")
    if isinstance(workspace_paths, list):
        for entry in workspace_paths:
            value = _string_value(entry)
            if value:
                candidates.append(Path(value))
                break
    candidates.append(Path(__file__).resolve().parent.parent.parent)

    for candidate in candidates:
        root = _find_trellis_root(candidate)
        if root is not None:
            return root
    return None


def _pending_command(hook_input: dict[str, Any]) -> str:
    tool_call = hook_input.get("toolCall")
    if not isinstance(tool_call, dict):
        return ""
    tool_name = _string_value(tool_call.get("name"))
    if tool_name and tool_name != "run_command":
        return ""
    args = tool_call.get("args")
    if not isinstance(args, dict):
        return ""
    for key in ("CommandLine", "commandLine", "command"):
        command = _string_value(args.get(key))
        if command:
            return command
    return ""


def _extract_task_subcommands(command: str) -> list[dict[str, str]]:
    try:
        tokens = shlex.split(command, posix=os.name != "nt")
    except ValueError:
        return []
    subcommands: list[dict[str, str]] = []
    for index, token in enumerate(tokens[:-1]):
        if Path(token.strip("\"'")).name != "task.py":
            continue
        name = tokens[index + 1]
        if name not in SESSION_SUBCOMMANDS:
            continue
        item: dict[str, str] = {"name": name}
        if name == "start" and index + 2 < len(tokens):
            item["task_ref"] = tokens[index + 2]
        subcommands.append(item)
    return subcommands


def _has_context_identity(hook_input: dict[str, Any]) -> bool:
    return any(_string_value(hook_input.get(key)) for key in CONTEXT_IDENTITY_KEYS)


def _cleanup_expired_tickets(ticket_dir: Path, now: float) -> None:
    if not ticket_dir.is_dir():
        return
    for ticket_path in ticket_dir.glob("*.json"):
        try:
            data = json.loads(ticket_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        expires_at = data.get("expires_at_epoch")
        if isinstance(expires_at, (int, float)) and expires_at < now:
            try:
                ticket_path.unlink()
            except OSError:
                pass


def _write_ticket(
    root: Path,
    hook_input: dict[str, Any],
    context_key: str,
    command: str,
    subcommands: list[dict[str, str]],
) -> None:
    now = time.time()
    ticket_dir = root / DIR_WORKFLOW / DIR_RUNTIME / DIR_SHELL_TICKETS
    ticket_dir.mkdir(parents=True, exist_ok=True)
    _cleanup_expired_tickets(ticket_dir, now)

    digest = hashlib.sha256(f"{context_key}\0{command}\0{now}".encode("utf-8")).hexdigest()[:16]
    ticket_path = ticket_dir / f"{int(now * 1000)}-{digest}.json"
    payload = {
        "platform": PLATFORM_NAME,
        "context_key": context_key,
        "conversation_id": _string_value(
            hook_input.get("conversationId") or hook_input.get("conversation_id")
        ),
        "session_id": _string_value(hook_input.get("sessionId") or hook_input.get("session_id")),
        "cwd": str(root),
        "host_cwd": _string_value(hook_input.get("cwd")),
        "command": command,
        "subcommands": subcommands,
        "created_at_epoch": now,
        "expires_at_epoch": now + TICKET_TTL_SECONDS,
    }
    ticket_path.write_text(
        json.dumps(payload, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )


def main() -> int:
    if _should_skip():
        return _emit_noop()

    hook_input = _load_hook_input()
    command = _pending_command(hook_input)
    if not command:
        return _emit_noop()

    subcommands = _extract_task_subcommands(command)
    if not subcommands:
        return _emit_noop()

    if not _has_context_identity(hook_input):
        return _emit_noop()

    repo_root = _resolve_repo_root(hook_input)
    if repo_root is None:
        return _emit_noop()

    scripts_dir = repo_root / DIR_WORKFLOW / "scripts"
    if str(scripts_dir) not in sys.path:
        sys.path.insert(0, str(scripts_dir))
    from common.active_task import resolve_context_key

    context_key = resolve_context_key(hook_input, platform=PLATFORM_NAME)
    if not context_key:
        return _emit_noop()

    try:
        _write_ticket(repo_root, hook_input, context_key, command, subcommands)
    except OSError:
        return _emit_noop()
    return _emit_noop()


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception:
        _emit_noop()
        raise SystemExit(0)
