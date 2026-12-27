#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Antigravity 2.0 SessionStart hook for Trellis.

Emits strict AGY 2.0 protojson:
  {"injectSteps": [{"systemMessage": {"systemMessage": "<context>"}}]}
or {} on skip/no-op/error (fail-open).
"""
from __future__ import annotations

import warnings

warnings.filterwarnings("ignore")

import json
import os
import re
import subprocess
import sys
from io import StringIO
from pathlib import Path
from typing import Any

# Force UTF-8 stdio on Windows so Chinese task names / PRD snippets don't crash.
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
SUBAGENT_MARKER = "<!-- trellis-hook-injected -->"
SUBAGENT_HEADERS = (
    "# Implement Agent Task",
    "# Check Agent Task",
    "# Research Agent Task",
)
SUBAGENT_ROLES = ("trellis-implement", "trellis-check", "trellis-research")

_FIRST_REPLY_NOTICE_HEAD = """<first-reply-notice>
On the first visible assistant reply in this session, briefly acknowledge that Trellis SessionStart context loaded."""

_FIRST_REPLY_NOTICE_TAIL = """Choose the acknowledgment language in this order:
1. Use the language of the user's current request (the user message that triggered this reply).
2. If that request has no clear natural language, use an explicitly established project communication language.
3. If neither provides a language, output the language-neutral fallback exactly: `Trellis SessionStart ✓`.
Continue directly with the user's request after the acknowledgment.
The acknowledgment must not alter the language used for the remainder of the response.
This notice is one-shot: do not repeat it after the first visible assistant reply in this session.
</first-reply-notice>"""

_BREADCRUMB_TAG_RE = re.compile(
    r"\[workflow-state:([A-Za-z0-9_-]+)\]\s*\n.*?\n\s*\[/workflow-state:\1\]",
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
    # Hooks run with cwd=<repo>/.agents/; script lives at <repo>/.agents/hooks/session-start.py
    candidates.append(Path(__file__).resolve().parent.parent.parent)

    for candidate in candidates:
        root = _find_trellis_root(candidate)
        if root is not None:
            return root
    return None


def _run_git(repo_root: Path, args: list[str]) -> str:
    try:
        result = subprocess.run(
            ["git", *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=3,
            cwd=str(repo_root),
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
    except (subprocess.TimeoutExpired, OSError):
        return ""
    if result.returncode != 0:
        return ""
    return result.stdout.strip()


def _format_git_state(repo_root: Path) -> str:
    branch = _run_git(repo_root, ["branch", "--show-current"]) or "(detached)"
    dirty_lines = [
        line for line in _run_git(repo_root, ["status", "--porcelain"]).splitlines() if line.strip()
    ]
    dirty_text = "clean" if not dirty_lines else f"dirty {len(dirty_lines)} paths"
    return f"Git: branch {branch}; {dirty_text}."


def _build_first_reply_notice(update_hint: str | None) -> str:
    if not update_hint:
        return f"{_FIRST_REPLY_NOTICE_HEAD}\n{_FIRST_REPLY_NOTICE_TAIL}"
    return (
        f"{_FIRST_REPLY_NOTICE_HEAD}\n"
        f"Also relay this Trellis maintenance notice on its own line in that same reply: {update_hint}\n"
        f"{_FIRST_REPLY_NOTICE_TAIL}"
    )


def _extract_range(content: str, start_header: str, end_header: str) -> str:
    lines = content.splitlines()
    start: int | None = None
    end = len(lines)
    start_match = f"## {start_header}"
    end_match = f"## {end_header}"
    for i, line in enumerate(lines):
        stripped = line.strip()
        if start is None and stripped == start_match:
            start = i
            continue
        if start is not None and stripped == end_match:
            end = i
            break
    if start is None:
        return ""
    return "\n".join(lines[start:end]).rstrip()


def _strip_breadcrumb_tag_blocks(content: str) -> str:
    stripped = _BREADCRUMB_TAG_RE.sub("", content)
    stripped = re.sub(r"<!--.*?-->", "", stripped, flags=re.DOTALL)
    stripped = re.sub(
        r"^\[(?!/?workflow-state:)/?[^\]\n]+\]\s*\n?",
        "",
        stripped,
        flags=re.MULTILINE,
    )
    return re.sub(r"\n{3,}", "\n\n", stripped).strip()


def _build_workflow_overview(workflow_path: Path) -> str:
    try:
        content = workflow_path.read_text(encoding="utf-8")
    except OSError:
        return "No workflow.md found"
    if not content:
        return "No workflow.md found"
    out_lines = [
        "# Development Workflow - Session Summary",
        "Full guide: .trellis/workflow.md. Step detail: `python3 ./.trellis/scripts/get_context.py --mode phase --step <X.Y>`.",
        "",
    ]
    phases = _extract_range(content, "Phase Index", "Phase 1: Plan")
    if phases:
        out_lines.append(_strip_breadcrumb_tag_blocks(phases).rstrip())
    return "\n".join(out_lines).rstrip()


def _has_curated_jsonl_entry(jsonl_path: Path) -> bool:
    try:
        for line in jsonl_path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(row, dict) and row.get("file"):
                return True
    except (OSError, UnicodeDecodeError):
        return False
    return False


def _collect_spec_index_paths(trellis_dir: Path, allowed_pkgs: set[str] | None) -> list[str]:
    paths: list[str] = []
    guides_index = trellis_dir / "spec" / "guides" / "index.md"
    if guides_index.is_file():
        paths.append(".trellis/spec/guides/index.md")
    spec_dir = trellis_dir / "spec"
    if not spec_dir.is_dir():
        return paths
    for sub in sorted(spec_dir.iterdir()):
        if not sub.is_dir() or sub.name.startswith(".") or sub.name == "guides":
            continue
        if (sub / "index.md").is_file():
            paths.append(f".trellis/spec/{sub.name}/index.md")
            continue
        if allowed_pkgs is not None and sub.name not in allowed_pkgs:
            continue
        for nested in sorted(sub.iterdir()):
            if nested.is_dir() and (nested / "index.md").is_file():
                paths.append(f".trellis/spec/{sub.name}/{nested.name}/index.md")
    return paths


def _resolve_task_dir(repo_root: Path, task_ref: str) -> Path:
    normalized = task_ref.strip().replace("\\", "/")
    while normalized.startswith("./"):
        normalized = normalized[2:]
    if normalized.startswith("tasks/"):
        normalized = f".trellis/{normalized}"
    path_obj = Path(normalized)
    if path_obj.is_absolute():
        return path_obj
    if normalized.startswith(".trellis/"):
        return repo_root / path_obj
    return repo_root / DIR_WORKFLOW / "tasks" / path_obj


def _build_task_status(repo_root: Path, active: Any) -> str:
    if not active.task_path:
        return (
            "Status: NO ACTIVE TASK\n"
            "Next-Action: Classify the current turn before creating any Trellis task. "
            "Simple conversation / small task asks only whether this turn should create a Trellis task. "
            "Complex task asks whether task creation and planning are allowed."
        )

    task_dir = _resolve_task_dir(repo_root, active.task_path)
    if active.stale or not task_dir.is_dir():
        return (
            f"Status: STALE POINTER\nTask: {active.task_path}\n"
            "Next-Action: Run `python3 ./.trellis/scripts/task.py finish` to clear the stale pointer, "
            "then ask the user what to work on next."
        )

    task_data: dict[str, Any] = {}
    task_json_path = task_dir / "task.json"
    if task_json_path.is_file():
        try:
            loaded = json.loads(task_json_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                task_data = loaded
        except (OSError, json.JSONDecodeError):
            pass

    task_title = task_data.get("title", active.task_path)
    task_status = task_data.get("status", "unknown")
    artifact_names = ("prd.md", "design.md", "implement.md", "implement.jsonl", "check.jsonl")
    present = [name for name in artifact_names if (task_dir / name).is_file()]
    if (task_dir / "research").is_dir():
        present.append("research/")
    present_line = ", ".join(present) if present else "(none)"

    if task_status == "completed":
        return (
            f"Status: COMPLETED\nTask: {task_title}\n"
            f"Present: {present_line}\n"
            "Next-Action: Run `/trellis-finish-work`. If the working tree is dirty, return to Phase 3.4 first."
        )

    has_prd = (task_dir / "prd.md").is_file()
    has_design = (task_dir / "design.md").is_file()
    has_implement = (task_dir / "implement.md").is_file()
    implement_jsonl = task_dir / "implement.jsonl"
    check_jsonl = task_dir / "check.jsonl"
    jsonl_ready = (not implement_jsonl.is_file() or _has_curated_jsonl_entry(implement_jsonl)) and (
        not check_jsonl.is_file() or _has_curated_jsonl_entry(check_jsonl)
    )

    if task_status == "planning" and not has_prd:
        return (
            f"Status: PLANNING\nTask: {task_title}\n"
            f"Present: {present_line}\n"
            "Next-Action: Load `trellis-brainstorm` and write `prd.md`. Stay in planning."
        )
    if task_status == "planning":
        missing_complex = [
            name
            for name, exists in (("design.md", has_design), ("implement.md", has_implement))
            if not exists
        ]
        next_bits: list[str] = []
        if missing_complex:
            next_bits.append(
                "Lightweight task can request start review with PRD-only; "
                f"complex task must add {', '.join(missing_complex)} before start"
            )
        else:
            next_bits.append("Planning artifacts are present; ask for review before `task.py start`")
        if not jsonl_ready:
            next_bits.append("curate `implement.jsonl` and `check.jsonl` before sub-agent mode start")
        return (
            f"Status: PLANNING\nTask: {task_title}\n"
            f"Present: {present_line}\n"
            f"Next-Action: {'; '.join(next_bits)}. Do not enter implementation until the user confirms start."
        )
    return (
        f"Status: {str(task_status).upper()}\nTask: {task_title}\n"
        f"Present: {present_line}\n"
        "Next-Action: Follow the matching per-turn workflow-state. "
        "Implementation/check context order is jsonl entries -> `prd.md` -> `design.md if present` -> `implement.md if present`."
    )


def _repo_relative(repo_root: Path, path: Path) -> str:
    try:
        return path.relative_to(repo_root).as_posix()
    except ValueError:
        return str(path)


def _build_compact_current_state(
    repo_root: Path,
    active: Any,
    spec_index_paths: list[str],
) -> str:
    lines: list[str] = []
    try:
        from common.paths import count_lines, get_active_journal_file, get_developer, get_tasks_dir
        from common.tasks import iter_active_tasks
    except Exception:
        get_developer = None
        get_active_journal_file = None
        get_tasks_dir = None
        count_lines = None
        iter_active_tasks = None

    developer = get_developer(repo_root) if get_developer else None
    lines.append(f"Developer: {developer or '(not initialized)'}")
    lines.append(_format_git_state(repo_root))

    if active.task_path:
        task_dir = _resolve_task_dir(repo_root, active.task_path)
        status = "unknown"
        task_json = task_dir / "task.json"
        if task_json.is_file():
            try:
                loaded = json.loads(task_json.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    status = str(loaded.get("status") or "unknown")
            except (OSError, json.JSONDecodeError):
                pass
        lines.append(f"Current task: {_repo_relative(repo_root, task_dir)}; status={status}.")
    else:
        lines.append("Current task: none.")

    if get_tasks_dir and iter_active_tasks:
        try:
            task_count = sum(1 for _ in iter_active_tasks(get_tasks_dir(repo_root)))
            lines.append(
                f"Active tasks: {task_count} total. Use `python3 ./.trellis/scripts/task.py list --mine` only if needed."
            )
        except Exception:
            pass

    if get_active_journal_file and count_lines:
        try:
            journal = get_active_journal_file(repo_root)
            if journal:
                lines.append(
                    f"Journal: {_repo_relative(repo_root, journal)}, {count_lines(journal)} / 2000 lines."
                )
        except Exception:
            pass

    if spec_index_paths:
        lines.append(f"Spec indexes: {len(spec_index_paths)} available.")
    return "\n".join(lines)


def main() -> int:
    if _should_skip():
        return _emit({})

    hook_input = _load_hook_input()
    if _is_subagent_invocation(hook_input):
        return _emit({})

    repo_root = _resolve_repo_root(hook_input)
    if repo_root is None:
        return _emit({})

    trellis_dir = repo_root / DIR_WORKFLOW
    scripts_dir = trellis_dir / "scripts"
    if str(scripts_dir) not in sys.path:
        sys.path.insert(0, str(scripts_dir))

    try:
        from common.active_task import resolve_active_task, resolve_context_key
    except Exception:
        return _emit({})

    context_key = resolve_context_key(hook_input, platform=PLATFORM_NAME)
    active = resolve_active_task(repo_root, hook_input, platform=PLATFORM_NAME)

    update_hint: str | None = None
    try:
        from common.session_context import get_update_hint

        update_hint = get_update_hint(repo_root, context_key)
    except Exception:
        update_hint = None

    allowed_pkgs: set[str] | None = None
    try:
        from common.config import get_default_package, get_packages, get_spec_scope, is_monorepo

        if is_monorepo(repo_root):
            packages = get_packages(repo_root) or {}
            scope = get_spec_scope(repo_root)
            if isinstance(scope, str) and scope == "active_task":
                task_pkg = None
                if active.task_path:
                    task_json = _resolve_task_dir(repo_root, active.task_path) / "task.json"
                    if task_json.is_file():
                        loaded = json.loads(task_json.read_text(encoding="utf-8"))
                        if isinstance(loaded, dict) and isinstance(loaded.get("package"), str):
                            task_pkg = loaded["package"]
                default_pkg = get_default_package(repo_root)
                if task_pkg and task_pkg in packages:
                    allowed_pkgs = {task_pkg}
                elif default_pkg and default_pkg in packages:
                    allowed_pkgs = {default_pkg}
            elif isinstance(scope, list):
                valid = {entry for entry in scope if entry in packages}
                if valid:
                    allowed_pkgs = valid
    except Exception:
        allowed_pkgs = None

    spec_index_paths = _collect_spec_index_paths(trellis_dir, allowed_pkgs)

    output = StringIO()
    output.write(
        "<session-context>\n"
        "Trellis compact SessionStart context. Use it to orient the session; load details on demand.\n"
        "</session-context>\n\n"
    )
    output.write(_build_first_reply_notice(update_hint))
    output.write("\n\n<current-state>\n")
    output.write(_build_compact_current_state(repo_root, active, spec_index_paths))
    output.write("\n</current-state>\n\n<trellis-workflow>\n")
    output.write(_build_workflow_overview(trellis_dir / "workflow.md"))
    output.write("\n</trellis-workflow>\n\n<guidelines>\n")
    output.write(
        "Task context order for implementation/check: jsonl entries -> `prd.md` -> "
        "`design.md if present` -> `implement.md if present`. Missing optional artifacts "
        "are skipped for lightweight tasks.\n\n"
    )
    if spec_index_paths:
        output.write("## Available indexes (read on demand)\n")
        for rel in spec_index_paths:
            output.write(f"- {rel}\n")
        output.write("\n")
    output.write(
        "Discover more via: `python3 ./.trellis/scripts/get_context.py --mode packages`\n"
        "</guidelines>\n\n<task-status>\n"
    )
    output.write(_build_task_status(repo_root, active))
    output.write(
        "\n</task-status>\n\n<ready>\n"
        "Context loaded. Follow <task-status>. Load workflow/spec/task details only when needed.\n"
        "</ready>"
    )

    return _emit(
        {
            "injectSteps": [
                {
                    "systemMessage": {
                        "systemMessage": output.getvalue(),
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
