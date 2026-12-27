#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Antigravity 2.0 PreToolUse(invoke_subagent) hook: inject Trellis context.

Rewrites toolCall.args.Prompt via strict AGY 2.0 protojson:
  {"decision": "allow", "overwrite": {"Prompt": "<injected_prompt>"}}
or {} when the call is not a Trellis subagent, already injected, or on error.
"""
from __future__ import annotations

import warnings

warnings.filterwarnings("ignore")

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
DIR_SPEC = "spec"
PLATFORM_NAME = "antigravity"
SUBAGENT_MARKER = "<!-- trellis-hook-injected -->"

AGENT_IMPLEMENT = "trellis-implement"
AGENT_CHECK = "trellis-check"
AGENT_RESEARCH = "trellis-research"
AGENTS_REQUIRE_TASK = (AGENT_IMPLEMENT, AGENT_CHECK)
AGENTS_ALL = (AGENT_IMPLEMENT, AGENT_CHECK, AGENT_RESEARCH)

DEFAULT_MAX_FILE_BYTES = 32768
DEFAULT_MAX_ARTIFACT_BYTES = 65536
DEFAULT_MAX_TOTAL_BYTES = 131072
DEFAULT_LIMITS: dict[str, int] = {
    "max_file_bytes": DEFAULT_MAX_FILE_BYTES,
    "max_artifact_bytes": DEFAULT_MAX_ARTIFACT_BYTES,
    "max_total_bytes": DEFAULT_MAX_TOTAL_BYTES,
}

_ACTIVE_TASK_RE = re.compile(r"^\s*Active task:\s*(.+?)\s*$", re.MULTILINE)


def _emit(payload: dict[str, Any]) -> int:
    print(json.dumps(payload, ensure_ascii=False), flush=True)
    return 0


def _should_skip() -> bool:
    return (
        os.environ.get("TRELLIS_HOOKS") == "0"
        or os.environ.get("TRELLIS_DISABLE_HOOKS") == "1"
        or os.environ.get("ANTIGRAVITY_NON_INTERACTIVE") == "1"
    )


def _string_value(value: Any) -> str:
    if isinstance(value, str):
        return value.strip()
    return ""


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


def _real_path_contained(base_real: str, target_real: str) -> bool:
    try:
        return os.path.commonpath([base_real, target_real]) == base_real
    except ValueError:
        return False


def _is_contained_path(repo_root: Path, candidate: Path) -> bool:
    try:
        root_real = os.path.realpath(str(repo_root))
        workflow_real = os.path.realpath(str(repo_root / DIR_WORKFLOW))
        target_real = os.path.realpath(str(candidate))
        return _real_path_contained(root_real, target_real) or _real_path_contained(
            workflow_real, target_real
        )
    except OSError:
        return False


def _read_file_bytes(repo_root: Path, file_path: str) -> bytes | None:
    full_path = repo_root / file_path
    if not _is_contained_path(repo_root, full_path):
        return None
    if not full_path.is_file():
        return None
    try:
        return full_path.read_bytes()
    except OSError:
        return None


def _truncate_utf8(data: bytes, cap: int) -> bytes:
    if cap <= 0 or len(data) <= cap:
        return data
    truncated = data[:cap]
    i = len(truncated)
    while i > 0 and (truncated[i - 1] & 0xC0) == 0x80:
        i -= 1
    if i == 0:
        return b""
    lead = truncated[i - 1]
    if lead & 0x80:
        if (lead & 0xE0) == 0xC0:
            seq_len = 2
        elif (lead & 0xF0) == 0xE0:
            seq_len = 3
        elif (lead & 0xF8) == 0xF0:
            seq_len = 4
        else:
            seq_len = 1
        if (i - 1) + seq_len > len(truncated):
            i -= 1
    return truncated[:i]


def _is_binary_content(data: bytes) -> bool:
    if b"\x00" in data:
        return True
    try:
        data.decode("utf-8", errors="strict")
    except UnicodeDecodeError:
        return True
    return False


class _Budget:
    def __init__(self, max_total_bytes: int) -> None:
        self.max_total_bytes = max_total_bytes
        self.used = 0

    def has_room(self, size: int) -> bool:
        return self.max_total_bytes <= 0 or self.used + size <= self.max_total_bytes

    def add(self, size: int) -> None:
        self.used += size


def _get_limits(repo_root: Path) -> dict[str, int]:
    scripts_dir = repo_root / DIR_WORKFLOW / "scripts"
    if str(scripts_dir) not in sys.path:
        sys.path.insert(0, str(scripts_dir))
    try:
        from common.config import get_context_injection_limits

        loaded = get_context_injection_limits(repo_root)
        if isinstance(loaded, dict):
            return {
                "max_file_bytes": int(loaded.get("max_file_bytes", DEFAULT_MAX_FILE_BYTES)),
                "max_artifact_bytes": int(
                    loaded.get("max_artifact_bytes", DEFAULT_MAX_ARTIFACT_BYTES)
                ),
                "max_total_bytes": int(loaded.get("max_total_bytes", DEFAULT_MAX_TOTAL_BYTES)),
            }
    except Exception:
        pass
    return dict(DEFAULT_LIMITS)


def _budgeted_block(
    budget: _Budget,
    header: str,
    plain_path: str,
    content: str,
    reason: str,
    size_for_index: int,
) -> str:
    block = f"=== {header} ===\n{content}"
    block_bytes = len(block.encode("utf-8"))
    if not budget.has_room(block_bytes):
        notice = (
            f"[Trellis: not inlined (total context limit reached) — "
            f"{plain_path} ({size_for_index} bytes): {reason}]"
        )
        budget.add(len(notice.encode("utf-8")))
        return notice
    budget.add(block_bytes)
    return block


def _materialize_file(
    repo_root: Path,
    file_path: str,
    reason: str,
    limits: dict[str, int],
    budget: _Budget,
) -> str | None:
    data = _read_file_bytes(repo_root, file_path)
    if data is None:
        return None
    size = len(data)
    if _is_binary_content(data):
        notice = f"[Trellis: not inlined (binary file) — {file_path} ({size} bytes): {reason}]"
        budget.add(len(notice.encode("utf-8")))
        return notice
    cap = limits["max_file_bytes"]
    truncated = _truncate_utf8(data, cap)
    content = truncated.decode("utf-8", errors="replace")
    if len(truncated) < size:
        content += f"\n[Trellis: truncated at {cap} bytes — read {file_path} for the full content]"
    return _budgeted_block(budget, file_path, file_path, content, reason, size)


def _materialize_directory(
    repo_root: Path,
    dir_path: str,
    reason: str,
    limits: dict[str, int],
    budget: _Budget,
    max_files: int = 20,
) -> list[str]:
    full_path = repo_root / dir_path
    if not _is_contained_path(repo_root, full_path) or not full_path.is_dir():
        return []
    blocks: list[str] = []
    try:
        md_files = sorted(
            f for f in os.listdir(full_path) if f.endswith(".md") and (full_path / f).is_file()
        )
        for filename in md_files[:max_files]:
            rel = Path(dir_path, filename).as_posix()
            block = _materialize_file(repo_root, rel, reason, limits, budget)
            if block:
                blocks.append(block)
    except OSError:
        pass
    return blocks


def _read_jsonl_entries(repo_root: Path, jsonl_rel: str) -> list[dict[str, str]]:
    full_path = repo_root / jsonl_rel
    if not _is_contained_path(repo_root, full_path) or not full_path.is_file():
        return []
    entries: list[dict[str, str]] = []
    try:
        for raw_line in full_path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line:
                continue
            try:
                item = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(item, dict):
                continue
            file_path = item.get("file") or item.get("path")
            if not isinstance(file_path, str) or not file_path.strip():
                continue
            entries.append(
                {
                    "file": file_path.strip(),
                    "type": str(item.get("type") or "file"),
                    "reason": str(item.get("reason") or "-"),
                }
            )
    except OSError:
        pass
    return entries


def _materialize_artifact(
    repo_root: Path,
    rel_path: str,
    header_label: str,
    reason: str,
    limits: dict[str, int],
    budget: _Budget,
) -> str | None:
    data = _read_file_bytes(repo_root, rel_path)
    if data is None:
        return None
    size = len(data)
    cap = limits["max_artifact_bytes"]
    truncated = _truncate_utf8(data, cap)
    content = truncated.decode("utf-8", errors="replace")
    if len(truncated) < size:
        content += f"\n[Trellis: truncated at {cap} bytes — read {rel_path} for the full content]"
    return _budgeted_block(budget, header_label, rel_path, content, reason, size)


def _get_task_context(repo_root: Path, task_dir: str, jsonl_name: str) -> str:
    limits = _get_limits(repo_root)
    budget = _Budget(limits["max_total_bytes"])
    parts: list[str] = []

    jsonl_rel = f"{task_dir}/{jsonl_name}.jsonl"
    jsonl_blocks: list[str] = []
    for entry in _read_jsonl_entries(repo_root, jsonl_rel):
        if entry["type"] == "directory":
            jsonl_blocks.extend(
                _materialize_directory(repo_root, entry["file"], entry["reason"], limits, budget)
            )
        else:
            block = _materialize_file(repo_root, entry["file"], entry["reason"], limits, budget)
            if block:
                jsonl_blocks.append(block)
    if jsonl_blocks:
        parts.append("\n\n".join(jsonl_blocks))
    else:
        parts.append(
            f"[Trellis] {jsonl_rel} has no curated entries, so no spec/research "
            "context was injected. Before working, read the guidelines relevant "
            "to the code you will touch under .trellis/spec/, and treat the task "
            "artifacts below as the only prepared context."
        )

    for filename, label, reason in (
        ("prd.md", "Requirements", "Requirements document"),
        ("design.md", "Technical Design", "Technical design document"),
        ("implement.md", "Execution Plan", "Execution plan document"),
    ):
        rel_path = f"{task_dir}/{filename}"
        block = _materialize_artifact(repo_root, rel_path, f"{rel_path} ({label})", reason, limits, budget)
        if block:
            parts.append(block)

    return "\n\n".join(parts)


def _get_research_context(repo_root: Path) -> str:
    spec_root = repo_root / DIR_WORKFLOW / DIR_SPEC
    tree_lines = [f"{DIR_WORKFLOW}/{DIR_SPEC}/"]
    if spec_root.is_dir():
        pkg_dirs = sorted(d for d in spec_root.iterdir() if d.is_dir())
        for i, pkg_dir in enumerate(pkg_dirs):
            prefix = "└── " if i == len(pkg_dirs) - 1 else "├── "
            layers = sorted(d.name for d in pkg_dir.iterdir() if d.is_dir())
            layer_info = f" ({', '.join(layers)})" if layers else ""
            tree_lines.append(f"{prefix}{pkg_dir.name}/{layer_info}")
    spec_tree = "\n".join(tree_lines)
    return (
        "## Project Spec Directory Structure\n\n"
        f"```\n{spec_tree}\n```\n\n"
        f"To get structured package info, run: `python3 ./{DIR_WORKFLOW}/scripts/get_context.py --mode packages`"
    )


def _build_implement_prompt(original_prompt: str, context: str) -> str:
    return f"""{SUBAGENT_MARKER}
# Implement Agent Task

You are already the `trellis-implement` sub-agent. Implement directly and do NOT spawn another `trellis-implement` or `trellis-check` sub-agent.

## Your Context

{context}

---

## Your Task

{original_prompt}

---

## Workflow

1. Understand the specs and task artifacts above
2. Implement following existing patterns and minimal scope
3. Run relevant verification commands
4. Write `<task-path>/implementation-report.md` and report modified files

## Important Constraints

- Do NOT execute `git commit`, `git push`, or `git merge`
- Do NOT modify `task.json` or `.state-events.jsonl`"""


def _build_check_prompt(original_prompt: str, context: str) -> str:
    return f"""{SUBAGENT_MARKER}
# Check Agent Task

You are already the `trellis-check` sub-agent. Review and fix directly and do NOT spawn another `trellis-check` or `trellis-implement` sub-agent.

## Your Context

{context}

---

## Your Task

{original_prompt}

---

## Workflow

1. Run `git diff --name-only` and `git diff` to inspect changes
2. Review item by item against specs and task artifacts above
3. Self-fix mechanical issues directly
4. Run verification commands
5. Write `<task-path>/check-report.md` with front matter `mode: independent`, `agent: trellis-check`, `session` (do not invent `commit`)

## Important Constraints

- Do NOT execute `git commit`, `git push`, or `git merge`
- Do NOT modify `task.json` or `.state-events.jsonl`"""


def _build_finish_prompt(original_prompt: str, context: str) -> str:
    return f"""{SUBAGENT_MARKER}
# Check Agent Task

You are already the `trellis-check` sub-agent performing the final pre-commit check. Do NOT spawn another `trellis-check` or `trellis-implement` sub-agent.

## Your Context

{context}

---

## Your Task

{original_prompt}

---

## Workflow

1. Review all changed files with `git diff --name-only`
2. Verify acceptance criteria in `prd.md` and constraints in `design.md` / `implement.md`
3. Check spec sync needs and run final verification commands
4. Write `<task-path>/check-report.md` with front matter `mode: independent`, `agent: trellis-check`, `session`"""


def _build_research_prompt(original_prompt: str, context: str) -> str:
    return f"""{SUBAGENT_MARKER}
# Research Agent Task

You are already the `trellis-research` sub-agent. Find, explain, and persist findings to `{{TASK_DIR}}/research/*.md`.

## Project Info

{context}

---

## Your Task

{original_prompt}

---

## Strict Boundaries

- Allowed writes: `{{TASK_DIR}}/research/*.md` only
- Forbidden: modifying code files, `.trellis/spec/`, `task.json`, `.state-events.jsonl`, or running git commit/push"""


def _resolve_task_dir(
    repo_root: Path,
    hook_input: dict[str, Any],
    original_prompt: str,
) -> str | None:
    scripts_dir = repo_root / DIR_WORKFLOW / "scripts"
    if str(scripts_dir) not in sys.path:
        sys.path.insert(0, str(scripts_dir))
    from common.active_task import resolve_active_task, resolve_task_ref

    header_slice = "\n".join(original_prompt.splitlines()[:5])
    match = _ACTIVE_TASK_RE.search(header_slice)
    if match:
        task_ref = match.group(1).strip().strip("`\"'")
        resolved = resolve_task_ref(task_ref, repo_root)
        if resolved is not None and resolved.is_dir() and _is_contained_path(repo_root, resolved):
            try:
                return resolved.relative_to(repo_root.resolve()).as_posix()
            except ValueError:
                return task_ref

    active = resolve_active_task(
        repo_root,
        hook_input,
        platform=PLATFORM_NAME,
        allow_single_session_fallback=True,
    )
    if not active.task_path or active.stale:
        return None
    resolved = resolve_task_ref(active.task_path, repo_root)
    if resolved is None or not resolved.is_dir() or not _is_contained_path(repo_root, resolved):
        return None
    try:
        return resolved.relative_to(repo_root.resolve()).as_posix()
    except ValueError:
        return active.task_path


def _parse_invoke_subagent(hook_input: dict[str, Any]) -> tuple[str, str]:
    tool_call = hook_input.get("toolCall")
    if not isinstance(tool_call, dict):
        return "", ""
    tool_name = _string_value(tool_call.get("name"))
    if tool_name and tool_name != "invoke_subagent":
        return "", ""
    args = tool_call.get("args")
    if not isinstance(args, dict):
        return "", ""
    type_name = _string_value(args.get("TypeName") or args.get("typeName"))
    prompt = args.get("Prompt")
    if not isinstance(prompt, str):
        prompt = args.get("prompt")
    if not isinstance(prompt, str):
        prompt = ""
    return type_name, prompt


def main() -> int:
    if _should_skip():
        return _emit({})

    hook_input = _load_hook_input()
    subagent_type, original_prompt = _parse_invoke_subagent(hook_input)
    if subagent_type not in AGENTS_ALL:
        return _emit({})
    if SUBAGENT_MARKER in original_prompt:
        return _emit({})

    repo_root = _resolve_repo_root(hook_input)
    if repo_root is None:
        return _emit({})

    task_dir = _resolve_task_dir(repo_root, hook_input, original_prompt)
    if subagent_type in AGENTS_REQUIRE_TASK and not task_dir:
        return _emit({})

    if subagent_type == AGENT_IMPLEMENT:
        assert task_dir is not None
        context = _get_task_context(repo_root, task_dir, "implement")
        new_prompt = _build_implement_prompt(original_prompt, context)
    elif subagent_type == AGENT_CHECK:
        assert task_dir is not None
        context = _get_task_context(repo_root, task_dir, "check")
        if "[finish]" in original_prompt.lower():
            new_prompt = _build_finish_prompt(original_prompt, context)
        else:
            new_prompt = _build_check_prompt(original_prompt, context)
    else:
        context = _get_research_context(repo_root)
        new_prompt = _build_research_prompt(original_prompt, context)

    return _emit(
        {
            "decision": "allow",
            "overwrite": {
                "Prompt": new_prompt,
            },
        }
    )


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception:
        _emit({})
        raise SystemExit(0)
