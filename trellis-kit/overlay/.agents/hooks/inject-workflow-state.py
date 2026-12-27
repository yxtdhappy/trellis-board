#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Antigravity 2.0 PreInvocation hook for Trellis workflow-state breadcrumbs.

PreInvocation fires before EVERY model call in a turn; gate on invocationNum == 0
so the <workflow-state> breadcrumb is injected once per user turn.
Outputs strict AGY 2.0 protojson:
  {"injectSteps": [{"systemMessage": {"systemMessage": "<workflow-state>..."}}]}
or {} on skip/no-op/error.
"""
from __future__ import annotations

import json
import os
import re
import sys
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
PLATFORM_NAME = "antigravity"
DEFAULT_SKIP_KEYWORD = "no-trellis"
SUBAGENT_MARKER = "<!-- trellis-hook-injected -->"
SUBAGENT_HEADERS = (
    "# Implement Agent Task",
    "# Check Agent Task",
    "# Research Agent Task",
)
SUBAGENT_ROLES = ("trellis-implement", "trellis-check", "trellis-research")

_TAG_RE = re.compile(
    r"\[workflow-state:([A-Za-z0-9_-]+)\]\s*\n(.*?)\n\s*\[/workflow-state:\1\]",
    re.DOTALL,
)


def _emit(payload: dict[str, Any]) -> int:
    print(json.dumps(payload, ensure_ascii=False), flush=True)
    return 0


def _should_skip() -> bool:
    return (
        os.environ.get("TRELLIS_HOOKS") == "0"
        or os.environ.get("TRELLIS_DISABLE_HOOKS") == "1"
        or os.environ.get("ANTIGRAVITY_NON_INTERACTIVE") == "1"
    )


def _load_hook_input() -> dict[str, Any]:
    try:
        raw = sys.stdin.read()
        data = json.loads(raw) if raw.strip() else {}
    except (OSError, ValueError, json.JSONDecodeError):
        return {}
    return data if isinstance(data, dict) else {}


def _is_subagent_invocation(hook_input: dict[str, Any]) -> bool:
    last_input = hook_input.get("lastUserInput")
    if not isinstance(last_input, str):
        return False
    stripped = last_input.lstrip()
    if not stripped:
        return False
    if SUBAGENT_MARKER in stripped:
        return True
    if any(stripped.startswith(header) for header in SUBAGENT_HEADERS):
        return True
    first_line = stripped.splitlines()[0]
    if first_line.startswith("Active task:") and any(role in stripped for role in SUBAGENT_ROLES):
        return True
    return False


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
    cwd_val = hook_input.get("cwd")
    if isinstance(cwd_val, str) and cwd_val.strip():
        candidates.append(Path(cwd_val.strip()))
    workspace_paths = hook_input.get("workspacePaths")
    if isinstance(workspace_paths, list):
        for entry in workspace_paths:
            if isinstance(entry, str) and entry.strip():
                candidates.append(Path(entry.strip()))
                break
    candidates.append(Path(__file__).resolve().parent.parent.parent)

    for candidate in candidates:
        root = _find_trellis_root(candidate)
        if root is not None:
            return root
    return None


def _resolve_skip_keyword(repo_root: Path) -> str:
    scripts_dir = repo_root / DIR_WORKFLOW / "scripts"
    if str(scripts_dir) not in sys.path:
        sys.path.insert(0, str(scripts_dir))
    try:
        from common.trellis_config import read_trellis_config

        config = read_trellis_config(repo_root)
        if isinstance(config, dict):
            section = config.get("prompt_injection")
            if isinstance(section, dict):
                raw = section.get("skip_keyword", DEFAULT_SKIP_KEYWORD)
                if isinstance(raw, str):
                    return raw
    except Exception:
        pass
    return DEFAULT_SKIP_KEYWORD


def _prompt_has_skip_keyword(prompt: str, keyword: str) -> bool:
    if not keyword or not isinstance(prompt, str):
        return False
    pattern = r"(?<![\w-])" + re.escape(keyword) + r"(?![\w-])"
    return re.search(pattern, prompt, re.IGNORECASE) is not None


def _load_breadcrumbs(repo_root: Path) -> dict[str, str]:
    workflow_path = repo_root / DIR_WORKFLOW / "workflow.md"
    if not workflow_path.is_file():
        return {}
    try:
        content = workflow_path.read_text(encoding="utf-8")
    except OSError:
        return {}
    result: dict[str, str] = {}
    for match in _TAG_RE.finditer(content):
        status = match.group(1)
        body = match.group(2).strip()
        if body:
            result[status] = body
    return result


def _get_active_task(repo_root: Path, hook_input: dict[str, Any]) -> tuple[str, str] | None:
    scripts_dir = repo_root / DIR_WORKFLOW / "scripts"
    if str(scripts_dir) not in sys.path:
        sys.path.insert(0, str(scripts_dir))
    from common.active_task import resolve_active_task

    active = resolve_active_task(repo_root, hook_input, platform=PLATFORM_NAME)
    if not active.task_path:
        return None
    task_dir = Path(active.task_path)
    if not task_dir.is_absolute():
        task_dir = repo_root / task_dir
    if active.stale:
        return task_dir.name, f"stale_{active.source_type}"
    task_json = task_dir / "task.json"
    if not task_json.is_file():
        return task_dir.name, "task_error"
    try:
        data = json.loads(task_json.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return task_dir.name, "task_error"
    if not isinstance(data, dict):
        return task_dir.name, "task_error"
    status = data.get("status", "")
    if not isinstance(status, str) or not status:
        return task_dir.name, "task_error"
    task_id = data.get("id") or task_dir.name
    return str(task_id), status


def _build_breadcrumb(task_id: str | None, status: str, templates: dict[str, str]) -> str:
    body = templates.get(status, "Refer to workflow.md for current step.")
    header = f"Status: {status}" if task_id is None else f"Task: {task_id} ({status})"
    return f"<workflow-state>\n{header}\n{body}\n</workflow-state>"


def main() -> int:
    if _should_skip():
        return _emit({})

    hook_input = _load_hook_input()
    invocation_num = hook_input.get("invocationNum", 0)
    if isinstance(invocation_num, bool) or invocation_num != 0:
        return _emit({})

    if _is_subagent_invocation(hook_input):
        return _emit({})

    repo_root = _resolve_repo_root(hook_input)
    if repo_root is None:
        return _emit({})

    last_user_input = hook_input.get("lastUserInput", "")
    if isinstance(last_user_input, str) and _prompt_has_skip_keyword(
        last_user_input, _resolve_skip_keyword(repo_root)
    ):
        return _emit({})

    templates = _load_breadcrumbs(repo_root)
    task = _get_active_task(repo_root, hook_input)
    if task is None:
        breadcrumb = _build_breadcrumb(None, "no_task", templates)
    else:
        task_id, status = task
        breadcrumb = _build_breadcrumb(task_id, status, templates)

    return _emit(
        {
            "injectSteps": [
                {
                    "systemMessage": {
                        "systemMessage": breadcrumb,
                    }
                }
            ]
        }
    )


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception:
        _emit({})
        raise SystemExit(0)
