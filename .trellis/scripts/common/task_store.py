#!/usr/bin/env python3
"""
Task CRUD operations.

Provides:
    ensure_tasks_dir   - Ensure tasks directory exists
    cmd_create         - Create a new task
    cmd_rename         - Rename a task and every reference to it
    cmd_archive        - Archive completed task
    cmd_set_branch     - Set git branch for task
    cmd_set_base_branch - Set PR target branch
    cmd_set_scope      - Set scope for PR title
    cmd_set_meta       - Set/overwrite a task metadata key
    cmd_add_subtask    - Link child task to parent
    cmd_remove_subtask - Unlink child task from parent
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import secrets
import sys
import tempfile
import time
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from urllib.parse import urlparse

from .config import (
    get_codex_dispatch_mode,
    get_packages,
    get_session_auto_commit,
    is_monorepo,
    resolve_package,
    validate_package,
)
from .git import (
    INDEX_LOCK_RETRY_ATTEMPTS,
    branch_exists_locally,
    has_git_remote,
    index_lock_path,
    resolve_default_branch,
    run_git,
    run_git_retry_index_lock,
    stderr_indicates_index_lock,
)
from .io import describe_json_read_failure, read_json_checked, write_json
from .log import Colors, colored
from .paths import (
    DEVELOPER_HINT,
    DIR_ARCHIVE,
    DIR_TASKS,
    DIR_WORKFLOW,
    FILE_TASK_JSON,
    generate_task_date_prefix,
    get_developer,
    get_repo_root,
    get_tasks_dir,
)
from .safe_commit import (
    print_gitignore_warning,
    safe_archive_paths_to_add,
    safe_git_add,
)
from .state_events import append_state_event, last_status_intent, read_state_events
from .task_utils import (
    archive_destination_for,
    archive_task_complete,
    find_task_by_name,
    is_within_tasks_dir,
    resolve_task_dir,
    run_task_hooks,
)


# =============================================================================
# Helper Functions
# =============================================================================

WORK_TYPE_IDS = ("backend", "frontend", "fullstack", "research", "docs")
TASK_TYPE_IDS = ("simple", "complex", "research")

# Top-level task.json keys that must go through their dedicated command.
# `set-meta` writes into `meta`, so accepting these keys there would create a
# second, invisible copy (the board and task.py read the top-level field).
RESERVED_META_KEYS = frozenset({
    "id", "name", "title", "status", "commit", "pr_url", "completedAt",
    "work_type", "task_type", "branch", "base_branch", "subtasks", "children",
    "parent",
})

# Characters stripped before deciding whether a title / description is empty.
# This is deliberately the *union* of Python's str.strip() default set and
# ECMAScript's String.trim() set, because the two disagree: Python strips
# U+0085 (NEL) and U+001C-U+001F, which JS keeps; JS strips U+FEFF (BOM),
# which Python keeps. Stripping the union means anything create accepts is
# still non-empty after either side trims it, so a record cannot pass here and
# then be refused as empty by a JS pre-archive validator.
BLANK_CHARS = (
    "\t\n\v\f\r"                              # U+0009-U+000D
    "\x1c\x1d\x1e\x1f"                        # U+001C-U+001F separators (Python only)
    " "                                       # U+0020 space
    "\x85"                                    # U+0085 next line (Python only)
    "\xa0"                                    # U+00A0 no-break space
    "\u1680"                                  # ogham space mark
    "\u2000\u2001\u2002\u2003\u2004\u2005"    # en/em quad, en/em/three/four-per-em
    "\u2006\u2007\u2008\u2009\u200a"          # six-per-em .. hair space
    "\u2028\u2029"                            # line / paragraph separator
    "\u202f\u205f\u3000"                      # narrow nbsp, math space, ideographic space
    "\ufeff"                                  # zero-width no-break space / BOM (JS only)
)


def strip_blank(value: str | None) -> str:
    """Return ``value`` with :data:`BLANK_CHARS` trimmed from both ends."""
    return (value or "").strip(BLANK_CHARS)


def _slugify(title: str) -> str:
    """Convert title to slug (only works with ASCII)."""
    result = title.lower()
    result = re.sub(r"[^a-z0-9]", "-", result)
    result = re.sub(r"-+", "-", result)
    result = result.strip("-")
    return result


def ensure_tasks_dir(repo_root: Path) -> Path:
    """Ensure tasks directory exists."""
    tasks_dir = get_tasks_dir(repo_root)
    archive_dir = tasks_dir / "archive"

    if not tasks_dir.exists():
        tasks_dir.mkdir(parents=True)
        print(colored(f"Created tasks directory: {tasks_dir}", Colors.GREEN), file=sys.stderr)

    if not archive_dir.exists():
        archive_dir.mkdir(parents=True)

    return tasks_dir


def _find_archived_task_by_dir_name(tasks_dir: Path, dir_name: str) -> Path | None:
    """Find an archived task directory with the exact active-task dir name."""
    archive_dir = tasks_dir / DIR_ARCHIVE
    if not archive_dir.is_dir():
        return None

    for month_dir in sorted(archive_dir.iterdir()):
        if not month_dir.is_dir():
            continue
        candidate = month_dir / dir_name
        if candidate.is_dir():
            return candidate

    return None


def _repo_relative_path(path: Path, repo_root: Path) -> str:
    """Format a path relative to the repo root when possible."""
    try:
        return path.relative_to(repo_root).as_posix()
    except ValueError:
        return str(path)


def _report_read_failure(path: Path, reason: str | None) -> None:
    """Print why a JSON file could not be loaded, and what to do about it.

    These commands are about to rewrite the file they just failed to read, so
    this message is the last warning the user gets. Exiting non-zero with no
    output at all leaves a parse error, a permissions error and an empty file
    indistinguishable.
    """
    problem, hint = describe_json_read_failure(path, reason)
    print(colored(f"Error: {problem}", Colors.RED), file=sys.stderr)
    print(hint, file=sys.stderr)


def _ensure_children_list(data: dict) -> list:
    """The task's `children` as a list, repaired in place if it is not one.

    `.get(key, default)` returns the default only when the key is *absent*. A
    task.json carrying `"children": null` — older format, or hand-edited —
    yields None, and every caller below goes on to use the result as a list.
    In `cmd_create` that raise lands *after* the new task.json is written,
    leaving a task on disk its parent does not reference.

    The repair is written into `data` rather than only returned, because the
    unlink path removes a name it may not find and would otherwise persist the
    malformed value untouched — no crash, but the next caller inherits it.

    Anything that is not a list is discarded rather than coerced: a string
    would iterate per character and a dict per key, each producing a plausible
    child set that is not one.
    """
    children = data.get("children")
    if not isinstance(children, list):
        children = []
        data["children"] = children
    return children


def _report_write_failure(path: Path) -> None:
    """Print that a JSON write failed. Writes are atomic, so nothing changed."""
    print(colored(f"Error: Failed to write {path}", Colors.RED), file=sys.stderr)
    print(
        "The existing file is unchanged (writes are atomic). "
        "Check permissions and free disk space, then retry.",
        file=sys.stderr,
    )


def _restore_child_links(unlinked: dict[Path, str | None]) -> None:
    """Put back the parent links this archive attempt already removed.

    The unlink loop below walks a parent's children one at a time, so a
    failure part-way through leaves the earlier children carrying
    ``parent: null`` while their parent is still in the active tree. That is
    the mirror image of the dangling reference the same loop already refuses
    to create, and nothing repairs it later either, so undo it before the
    failure is reported.

    Restoring is best-effort: if a child cannot be written back, name it so
    the caller can re-link it by hand instead of guessing which one broke.
    """
    broken: list[str] = []
    for child_json, original_parent in unlinked.items():
        child_data, _ = read_json_checked(child_json)
        if child_data is None:
            broken.append(child_json.parent.name)
            continue
        child_data["parent"] = original_parent
        if not write_json(child_json, child_data):
            broken.append(child_json.parent.name)
    if broken:
        print(
            colored(
                f"Warning: could not restore the parent link on: {', '.join(broken)}. "
                "Re-link each one with `python .trellis/scripts/task.py "
                "add-subtask <parent> <child>`.",
                Colors.RED,
            ),
            file=sys.stderr,
        )


# =============================================================================
# Sub-agent platform detection + JSONL context files
# =============================================================================

# Config directories of platforms that consume implement.jsonl / check.jsonl.
# Keep in sync with src/types/ai-tools.ts AI_TOOLS entries — these are the
# platforms listed in workflow.md's "agent-capable" Skill Routing block.
# Codex is checked separately because explicit inline mode does not consume
# JSONL. Antigravity 2.0 is checked separately via `.agents/hooks.json` or
# `.agents/agents` so bare `.agents/skills` does not trigger JSONL creation.
# Kilo / Devin are NOT in this list either: they load specs through skills
# instead of JSONL.
_SUBAGENT_CONFIG_DIRS: tuple[str, ...] = (
    ".claude",
    ".cursor",
    ".kiro",
    ".gemini",
    ".opencode",
    ".qoder",
    ".codebuddy",
    ".factory",   # Factory Droid
    ".github/copilot",
    ".pi",        # Pi Agent
    ".trae",      # Trae IDE
    ".omp",       # Oh My Pi
    ".zcode",     # ZCode
    ".grok",      # Grok Build
    ".kimi-code", # Kimi Code
)
_CODEX_CONFIG_DIR = ".codex"


def _has_subagent_platform(repo_root: Path) -> bool:
    """Return True if any sub-agent-capable platform is configured.

    Detected by probing well-known config directories at the repo root. Codex
    counts by default through ``codex.dispatch_mode: auto`` (including the
    legacy ``sub-agent`` alias); explicit inline mode loads context through
    skills, not JSONL.
    """
    for config_dir in _SUBAGENT_CONFIG_DIRS:
        if (repo_root / config_dir).is_dir():
            return True
    if (repo_root / ".agents" / "hooks.json").is_file() or (
        repo_root / ".agents" / "agents"
    ).is_dir():
        return True
    if (repo_root / _CODEX_CONFIG_DIR).is_dir():
        return get_codex_dispatch_mode(repo_root) == "auto"
    return False


def _parse_meta_pairs(pairs: list[str] | None) -> dict[str, str] | None:
    """Parse repeatable ``--meta key=value`` pairs into a dict.

    Returns ``None`` (after printing an error naming the bad value) on the
    first malformed pair: missing ``=`` or an empty key. Values are stored
    as-is (strings, no nesting, no type coercion).
    """
    meta: dict[str, str] = {}
    for pair in pairs or []:
        key, sep, value = pair.partition("=")
        if not sep or not key:
            print(
                colored(f"Error: malformed --meta value '{pair}' (expected key=value)", Colors.RED),
                file=sys.stderr,
            )
            return None
        meta[key] = value
    return meta


def _default_prd_content(title: str, description: str | None = None) -> str:
    """Return the default PRD skeleton created with every task."""
    goal = (description or "").strip() or "TBD."
    heading = title.strip() or "Untitled task"
    return f"""# {heading}

## Goal

{goal}

## Requirements

- TBD

## Acceptance Criteria

- [ ] TBD

## Notes

- Keep `prd.md` focused on requirements, constraints, and acceptance criteria.
- Lightweight tasks can remain PRD-only.
- For complex tasks, add `design.md` for technical design and `implement.md` for execution planning before `task.py start`.
"""


# =============================================================================
# Command: create
# =============================================================================

def new_task_uid() -> str:
    """Return a uuidv7 string: 48-bit millisecond timestamp + random tail."""
    millis = int(time.time() * 1000)
    tail = bytearray(secrets.token_bytes(16))
    tail[0:6] = millis.to_bytes(6, "big")
    tail[6] = (tail[6] & 0x0F) | 0x70
    tail[8] = (tail[8] & 0x3F) | 0x80
    hexed = tail.hex()
    return f"{hexed[0:8]}-{hexed[8:12]}-{hexed[12:16]}-{hexed[16:20]}-{hexed[20:32]}"


def task_uid(data: dict) -> str:
    """Stable task identity; falls back to a legacy marker for pre-uid files."""
    uid = str(data.get("uid") or "").strip()
    if uid:
        return uid
    return f"legacy:{data.get('id') or ''}"


def iter_task_json_files(tasks_root: Path, include_archive: bool = False):
    for path in sorted(tasks_root.glob("**/task.json")):
        relative = path.relative_to(tasks_root)
        if not include_archive and relative.parts and relative.parts[0] == "archive":
            continue
        yield path


def external_entries_from_witops(meta: dict, namespace: str) -> list[dict]:
    """Translate legacy meta.witops into the provider-agnostic meta.external shape."""
    if not isinstance(meta, dict):
        return []
    business_id = str(meta.get("businessId") or "").strip()
    story_id = str(meta.get("storyId") or "").strip()
    business_type = meta.get("type")
    code = str(meta.get("code") or meta.get("storyCode") or "").strip()
    if business_type == 3 or (not business_id and story_id):
        ref_id = story_id or business_id
        if not ref_id:
            return []
        ref = f"story:{ref_id}"
    else:
        if not business_id:
            return []
        ref = f"workitem:{business_id}"
    payload = {"code": code} if code else {}
    return [{"namespace": namespace, "ref": ref, "payload": payload}]


def cmd_create(args: argparse.Namespace) -> int:
    """Create a new task."""
    repo_root = get_repo_root()

    # Title and description are checked first, before ensure_tasks_dir and any
    # other write, so a rejected create leaves the tree untouched. Both are
    # required non-empty by pre-archive validation; catching that here costs
    # one retyped command instead of blocking a PR hours later.
    if not strip_blank(args.title):
        print(colored("Error: title is required", Colors.RED), file=sys.stderr)
        print(
            'Pass a non-empty <title> (whitespace only does not count): a task '
            "with an empty title is refused at archive.",
            file=sys.stderr,
        )
        return 1

    description = strip_blank(getattr(args, "description", None))
    if not description:
        print(colored("Error: --description is required", Colors.RED), file=sys.stderr)
        print(
            'Pass --description "<what this task delivers>" (whitespace only does '
            "not count): a task with an empty description is refused at archive.",
            file=sys.stderr,
        )
        return 1

    work_type = strip_blank(getattr(args, "work_type", None))
    if work_type and work_type not in WORK_TYPE_IDS:
        print(
            colored(
                f"Error: --work-type must be one of: {', '.join(WORK_TYPE_IDS)}",
                Colors.RED,
            ),
            file=sys.stderr,
        )
        return 1

    task_type = strip_blank(getattr(args, "task_type", None))
    if task_type and task_type not in TASK_TYPE_IDS:
        print(
            colored(
                f"Error: --task-type must be one of: {', '.join(TASK_TYPE_IDS)}",
                Colors.RED,
            ),
            file=sys.stderr,
        )
        return 1
    if not work_type and not getattr(args, "allow_unlabeled", False):
        print(
            colored("Error: --work-type required for new tasks.", Colors.RED),
            file=sys.stderr,
        )
        print(
            "Pick the task's work surface explicitly (backend/frontend/fullstack/"
            "research/docs). Task complexity is classified by the agent later, "
            "not at creation. Legacy migration only: --allow-unlabeled.",
            file=sys.stderr,
        )
        return 1

    # Validate --meta (CLI source: fail-fast, before any directory is created)
    meta = _parse_meta_pairs(getattr(args, "meta", None))
    if meta is None:
        return 1

    # Validate --package (CLI source: fail-fast)
    package: str | None = getattr(args, "package", None)
    if not is_monorepo(repo_root):
        # Single-repo: ignore --package, no package prefix
        if package:
            print(colored(f"Warning: --package ignored in single-repo project", Colors.YELLOW), file=sys.stderr)
        package = None
    elif package:
        if not validate_package(package, repo_root):
            packages = get_packages(repo_root)
            available = ", ".join(sorted(packages.keys())) if packages else "(none)"
            print(colored(f"Error: unknown package '{package}'. Available: {available}", Colors.RED), file=sys.stderr)
            return 1
    else:
        # Inferred: default_package → None (no task.json yet for create)
        package = resolve_package(repo_root=repo_root)

    # Default assignee to current developer
    assignee = args.assignee
    if not assignee:
        assignee = get_developer(repo_root)
        if not assignee:
            print(colored("Error: No developer set. Run init_developer.py first or use --assignee", Colors.RED), file=sys.stderr)
            print(DEVELOPER_HINT, file=sys.stderr)
            return 1

    ensure_tasks_dir(repo_root)

    # Get current developer as creator
    creator = get_developer(repo_root) or assignee

    # Generate slug if not provided. A title-derived slug is sanitized by
    # _slugify; an explicit --slug is not, so reject the characters that would
    # let it escape the tasks directory once joined into the dir name.
    slug = args.slug or _slugify(args.title)
    if not slug:
        print(colored("Error: could not generate slug from title", Colors.RED), file=sys.stderr)
        return 1

    if args.slug and ("/" in slug or "\\" in slug or ".." in slug):
        print(
            colored(
                f"Error: --slug must be a plain name without path separators or '..': {slug}",
                Colors.RED,
            ),
            file=sys.stderr,
        )
        return 1

    # Create task directory with MM-DD-slug format
    tasks_dir = get_tasks_dir(repo_root)
    date_prefix = generate_task_date_prefix()

    # Guard against date-prefixed --slug (e.g. a full task dir name pasted in),
    # which would otherwise produce MM-DD-MM-DD-slug (issue #377). Only an
    # explicit --slug is guarded; title-derived slugs are left untouched.
    if args.slug:
        m = re.match(r"^(\d{2})-(\d{2})-(.+)$", slug)
        if m and 1 <= int(m.group(1)) <= 12 and 1 <= int(m.group(2)) <= 31:
            slug_prefix = f"{m.group(1)}-{m.group(2)}"
            if slug_prefix == date_prefix:
                slug = m.group(3)
                print(
                    colored(
                        f'warning: --slug should not include the MM-DD prefix; normalized to "{slug}"',
                        Colors.YELLOW,
                    ),
                    file=sys.stderr,
                )
            else:
                print(
                    colored(
                        f"Error: --slug starts with a date prefix ({slug_prefix}-), but task.py create always uses today's date ({date_prefix}).",
                        Colors.RED,
                    ),
                    file=sys.stderr,
                )
                print(f"Pass only the slug body, e.g. --slug {m.group(3)}", file=sys.stderr)
                return 1

    # Resolve --parent before anything is created. An explicit --parent that
    # cannot be linked is a failed request, not a warning: creating the task
    # anyway leaves a half-specified relationship that reads as success.
    parent_dir: Path | None = None
    parent_data: dict | None = None
    if args.parent:
        parent_dir = resolve_task_dir(args.parent, repo_root)
        if parent_dir is None:
            print(colored(f"Error: Parent task not resolved: {args.parent}", Colors.RED), file=sys.stderr)
            print("No task was created. Pass an existing task directory to --parent.", file=sys.stderr)
            return 1
        parent_json_path = parent_dir / FILE_TASK_JSON
        if not parent_json_path.is_file():
            print(colored(f"Error: Parent task.json not found: {args.parent}", Colors.RED), file=sys.stderr)
            print("No task was created. Pass an existing task directory to --parent.", file=sys.stderr)
            return 1
        parent_data, parent_reason = read_json_checked(parent_json_path)
        if parent_data is None:
            _report_read_failure(parent_json_path, parent_reason)
            print("No task was created. Fix the parent task.json, then retry.", file=sys.stderr)
            return 1

    dir_name = f"{date_prefix}-{slug}"
    task_dir = tasks_dir / dir_name
    task_json_path = task_dir / FILE_TASK_JSON

    archived_task_dir = _find_archived_task_by_dir_name(tasks_dir, dir_name)
    if archived_task_dir:
        print(colored(f"Error: Task already archived: {dir_name}", Colors.RED), file=sys.stderr)
        print(f"Archived at: {_repo_relative_path(archived_task_dir, repo_root)}", file=sys.stderr)
        print("Use a new slug if you intend to create a new task.", file=sys.stderr)
        return 1

    # Reusing a slug on the same day is an ordinary accident, and continuing
    # would rewrite the existing task.json below — resetting status, children,
    # parent, branch and meta, which nothing else can reconstruct. Fail like
    # the archived-name collision above unless the caller asks for it.
    if task_dir.exists():
        if not getattr(args, "force", False):
            print(colored(f"Error: Task already exists: {dir_name}", Colors.RED), file=sys.stderr)
            print(f"Existing task at: {_repo_relative_path(task_dir, repo_root)}", file=sys.stderr)
            print(
                "Use a different --slug, or pass --force to overwrite its task.json.",
                file=sys.stderr,
            )
            return 1
        print(
            colored(
                f"Warning: --force: overwriting task.json in existing task: {dir_name}",
                Colors.YELLOW,
            ),
            file=sys.stderr,
        )
        created_dir = False
    else:
        task_dir.mkdir(parents=True)
        created_dir = True

    today = datetime.now().strftime("%Y-%m-%d")

    # Record the PR target branch. Prefer the repo's actual default branch
    # (origin/HEAD) so creating a task from a feature branch doesn't
    # mis-stamp that feature branch as the PR target (#399 item 1). Falls
    # back to the checked-out branch when the default can't be resolved
    # (no remote configured, offline, etc.) — the pre-existing behavior.
    # --base-branch lets the caller override both when neither is correct.
    _, branch_out, _ = run_git(["branch", "--show-current"], cwd=repo_root)
    current_branch = branch_out.strip() or "main"
    explicit_base_branch: str | None = getattr(args, "base_branch", None)
    if explicit_base_branch:
        base_branch = explicit_base_branch
    else:
        resolved_base_branch = resolve_default_branch(repo_root)
        if resolved_base_branch:
            base_branch = resolved_base_branch
        else:
            base_branch = current_branch
            print(
                colored(
                    f"warning: could not resolve the repository's default branch "
                    f"(no remote configured, offline, etc.); stamping base_branch as "
                    f"the checked-out branch '{base_branch}'. Pass --base-branch to override.",
                    Colors.YELLOW,
                ),
                file=sys.stderr,
            )

    task_data = {
        "id": slug,
        "uid": new_task_uid(),
        "name": slug,
        "title": args.title,
        "description": description,
        "status": "planning",
        "dev_type": None,
        "task_type": task_type or None,
        "work_type": work_type or None,
        "scope": None,
        "package": package,
        "priority": args.priority,
        "creator": creator,
        "assignee": assignee,
        "createdAt": today,
        "completedAt": None,
        "branch": None,
        "base_branch": base_branch,
        "worktree_path": None,
        "commit": None,
        "pr_url": None,
        "subtasks": [],
        "children": [],
        "parent": None,
        "relatedFiles": [],
        "notes": "",
        "meta": meta,
    }
    if work_type and isinstance(meta, dict) and "label_source" not in meta:
        meta["label_source"] = "user-explicit"
    if work_type and not task_type and isinstance(meta, dict):
        meta.setdefault("task_type_pending", True)

    # A directory without task.json is not a task: `list` hides it and every
    # lifecycle command refuses it. Fail here rather than printing "Created
    # task" and emitting the path for script chaining.
    if not write_json(task_json_path, task_data):
        _report_write_failure(task_json_path)
        print(colored(f"No task was created: {dir_name}", Colors.RED), file=sys.stderr)
        if created_dir:
            try:
                task_dir.rmdir()
            except OSError:
                print(
                    f"Leftover empty directory: {_repo_relative_path(task_dir, repo_root)}",
                    file=sys.stderr,
                )
        return 1

    prd_path = task_dir / "prd.md"
    if not prd_path.exists():
        prd_path.write_text(
            _default_prd_content(args.title, description),
            encoding="utf-8",
            newline="\n",
        )

    # Create empty implement.jsonl / check.jsonl for sub-agent-capable
    # platforms. They stay empty until the agent curates real entries during
    # planning — a placeholder row would read as unresolved scaffolding to
    # `task.py validate` and to PR preflight, so the curation instructions go
    # to the console below instead of into the files. Agent-less platforms
    # (Kilo / Devin) skip this — they load specs via the
    # trellis-before-dev skill instead of JSONL.
    created_jsonl = False
    if _has_subagent_platform(repo_root):
        for jsonl_name in ("implement.jsonl", "check.jsonl"):
            jsonl_path = task_dir / jsonl_name
            if not jsonl_path.exists():
                jsonl_path.write_text("", encoding="utf-8", newline="\n")
        created_jsonl = True

    # Establish the bidirectional link. Both sides were validated above, so a
    # failure here is a write failure, not a bad argument.
    if parent_dir is not None and parent_data is not None:
        parent_json_path = parent_dir / FILE_TASK_JSON

        # Add child to parent's children list
        parent_children = _ensure_children_list(parent_data)
        if dir_name not in parent_children:
            parent_children.append(dir_name)
            parent_data["children"] = parent_children
            if not write_json(parent_json_path, parent_data):
                _report_write_failure(parent_json_path)
                print(
                    f"The task exists at {_repo_relative_path(task_dir, repo_root)} but is NOT "
                    f"linked to {parent_dir.name}. Re-link with: task.py add-subtask "
                    f"{parent_dir.name} {dir_name}",
                    file=sys.stderr,
                )
                return 1

        # Set parent in child's task.json
        task_data["parent"] = parent_dir.name
        if not write_json(task_json_path, task_data):
            _report_write_failure(task_json_path)
            print(
                f"Link is half-written: {parent_dir.name} now lists '{dir_name}' as a child, "
                f"but the new task does not record its parent.",
                file=sys.stderr,
            )
            return 1

        print(colored(f"Linked as child of: {parent_dir.name}", Colors.GREEN), file=sys.stderr)

    # Auto-activate the new task so the per-turn breadcrumb fires planning
    # state. Best-effort: gracefully degrade if no session identity (CLI run
    # outside an AI session) — the task is still created, the user can run
    # task.py start later. Pointer is session-scoped so this never affects
    # other AI sessions.
    if getattr(args, "no_start", False):
        print(
            colored(
                "Skipped session activation (--no-start); run task.py start when ready.",
                Colors.YELLOW,
            ),
            file=sys.stderr,
        )
    else:
        try:
            from .active_task import resolve_context_key, set_active_task
        except Exception as exc:
            print(
                colored(f"Warning: session activation unavailable (import failed: {exc})", Colors.YELLOW),
                file=sys.stderr,
            )
        else:
            try:
                context_key = resolve_context_key()
            except Exception as exc:
                print(
                    colored(f"Warning: session activation failed (context resolution: {exc})", Colors.YELLOW),
                    file=sys.stderr,
                )
            else:
                # No session identity is the normal CLI-outside-an-AI-session
                # case (see comment above) — stay silent, not a failure.
                if context_key:
                    try:
                        rel_dir = task_dir.relative_to(repo_root).as_posix()
                    except ValueError:
                        rel_dir = str(task_dir)
                    try:
                        active = set_active_task(rel_dir, repo_root)
                    except Exception as exc:
                        print(
                            colored(f"Warning: session activation failed (pointer persistence: {exc})", Colors.YELLOW),
                            file=sys.stderr,
                        )
                    else:
                        if active:
                            print(
                                colored(f"Activated task for this session: {active.task_path}", Colors.GREEN),
                                file=sys.stderr,
                            )
                            print(f"Source: {active.source}", file=sys.stderr)
                        else:
                            print(
                                colored("Warning: session activation failed (no pointer returned)", Colors.YELLOW),
                                file=sys.stderr,
                            )

    print(colored(f"Created task: {dir_name}", Colors.GREEN), file=sys.stderr)
    print("", file=sys.stderr)
    print(colored("Next steps:", Colors.BLUE), file=sys.stderr)
    print("  - Fill prd.md with requirements and acceptance criteria", file=sys.stderr)
    print("  - Lightweight task: PRD-only is valid", file=sys.stderr)
    print("  - Complex task: add design.md and implement.md before task.py start", file=sys.stderr)
    if created_jsonl:
        print(
            "  - Curate implement.jsonl / check.jsonl (created empty) as spec/research "
            "manifests before task.py start when sub-agents need context:",
            file=sys.stderr,
        )
        print(
            '      one JSON object per line — {"file": "<path>", "reason": "<why>"}; '
            "spec/research docs only, no code paths",
            file=sys.stderr,
        )
        print(
            "      list available specs: python .trellis/scripts/get_context.py --mode packages",
            file=sys.stderr,
        )
    print("  - Use /trellis:continue or phase context to decide the next step", file=sys.stderr)
    print("", file=sys.stderr)

    # Output relative path for script chaining
    print(f"{DIR_WORKFLOW}/{DIR_TASKS}/{dir_name}")

    run_task_hooks("after_create", task_json_path, repo_root)
    return 0


# =============================================================================
# Command: rename
# =============================================================================

# task.json fields that carry the task's own slug. The directory name carries
# it too, prefixed with the creation date; everything else that names the task
# (parent / children / subtasks in *other* tasks, jsonl paths) stores the full
# directory name instead.
RENAME_IDENTITY_FIELDS: tuple[str, ...] = ("id", "name")

_JSONL_NAMES: tuple[str, ...] = ("implement.jsonl", "check.jsonl")


@dataclass
class _RenamePlan:
    """Every change a rename would make, computed before anything is written.

    ``--dry-run`` and the real run render their output from this one structure,
    so the printed change set cannot drift from the applied one.
    """

    task_dir: Path
    new_dir: Path
    old_name: str
    new_name: str
    old_rel: str
    new_rel: str
    task_json_path: Path
    task_data: dict
    # (field, current value, new value) for each identity field that changes.
    identity: list[tuple[str, object, str]] = field(default_factory=list)
    # (jsonl path, changed line numbers, full new file text)
    jsonl: list[tuple[Path, list[int], str]] = field(default_factory=list)
    # (other task's task.json, rewritten data, labels of the changed refs)
    backrefs: list[tuple[Path, dict, list[str]]] = field(default_factory=list)
    # (file, line number) of old-name mentions elsewhere under .trellis/
    reported: list[tuple[Path, int]] = field(default_factory=list)
    # Task dirs whose task.json could not be read, so back-refs in them are
    # neither rewritten nor ruled out.
    unreadable: list[Path] = field(default_factory=list)


def _split_date_prefix(dir_name: str) -> tuple[str, str]:
    """Split ``MM-DD-slug`` into ``("MM-DD", "slug")``.

    Returns ``("", dir_name)`` when there is no plausible date prefix, so a
    hand-made directory name without one is renamed to the bare slug.
    """
    m = re.match(r"^(\d{2})-(\d{2})-(.+)$", dir_name)
    if m and 1 <= int(m.group(1)) <= 12 and 1 <= int(m.group(2)) <= 31:
        return f"{m.group(1)}-{m.group(2)}", m.group(3)
    return "", dir_name


def _validate_rename_slug(slug: str, date_prefix: str) -> str | None:
    """Return the slug body to rename to, or None after reporting the refusal.

    Mirrors ``create``'s ``--slug`` handling: no path separators or ``..`` (the
    slug is joined into a directory name), and a pasted-in date prefix is
    normalized away rather than doubled — but a rename keeps the task's
    *original* creation date, not today's.
    """
    if not slug:
        print(colored("Error: new slug is required", Colors.RED), file=sys.stderr)
        return None

    if "/" in slug or "\\" in slug or ".." in slug:
        print(
            colored(
                f"Error: <new-slug> must be a plain name without path separators or '..': {slug}",
                Colors.RED,
            ),
            file=sys.stderr,
        )
        return None

    slug_prefix, body = _split_date_prefix(slug)
    if not slug_prefix:
        return slug
    if slug_prefix == date_prefix:
        print(
            colored(
                f'warning: <new-slug> should not include the MM-DD prefix; normalized to "{body}"',
                Colors.YELLOW,
            ),
            file=sys.stderr,
        )
        return body
    print(
        colored(
            f"Error: <new-slug> starts with a date prefix ({slug_prefix}-), but rename keeps "
            f"the task's own creation date ({date_prefix}).",
            Colors.RED,
        ),
        file=sys.stderr,
    )
    print(f"Pass only the slug body, e.g. {body}", file=sys.stderr)
    return None


def _plan_jsonl_rewrites(
    task_dir: Path, old_rel: str, new_rel: str
) -> list[tuple[Path, list[int], str]]:
    """Plan rewrites of context entries pointing under the old task directory.

    Matching on ``<old path>/`` rather than the bare path keeps a sibling task
    whose name merely starts with this one's out of the rewrite.
    """
    rewrites: list[tuple[Path, list[int], str]] = []
    needle = f"{old_rel}/"
    replacement = f"{new_rel}/"

    for jsonl_name in _JSONL_NAMES:
        jsonl_path = task_dir / jsonl_name
        if not jsonl_path.is_file():
            continue
        try:
            lines = jsonl_path.read_text(encoding="utf-8").splitlines(keepends=True)
        except (OSError, UnicodeDecodeError):
            continue

        changed: list[int] = []
        for index, line in enumerate(lines):
            if needle in line:
                lines[index] = line.replace(needle, replacement)
                changed.append(index + 1)
        if changed:
            rewrites.append((jsonl_path, changed, "".join(lines)))

    return rewrites


def _plan_backrefs(
    tasks_dir: Path, task_dir: Path, old_name: str, new_name: str
) -> tuple[list[tuple[Path, dict, list[str]]], list[Path]]:
    """Plan back-reference rewrites in the other active tasks.

    Returns ``(changes, unreadable)``. ``subtasks`` is the legacy spelling of
    ``children`` and is still carried in older task.json files, so both lists
    are rewritten.
    """
    changes: list[tuple[Path, dict, list[str]]] = []
    unreadable: list[Path] = []

    for candidate in sorted(tasks_dir.iterdir()):
        if not candidate.is_dir() or candidate.name == DIR_ARCHIVE:
            continue
        if candidate == task_dir:
            continue
        json_path = candidate / FILE_TASK_JSON
        if not json_path.is_file():
            continue

        data, _reason = read_json_checked(json_path)
        if data is None:
            unreadable.append(json_path)
            continue

        labels: list[str] = []
        if data.get("parent") == old_name:
            data["parent"] = new_name
            labels.append("parent")
        for list_field in ("children", "subtasks"):
            values = data.get(list_field)
            if not isinstance(values, list):
                continue
            for index, value in enumerate(values):
                if value == old_name:
                    values[index] = new_name
                    labels.append(f"{list_field}[{index}]")

        if labels:
            changes.append((json_path, data, labels))

    return changes, unreadable


def _plan_reported_refs(
    repo_root: Path, task_dir: Path, rewritten: set[Path], old_name: str
) -> list[tuple[Path, int]]:
    """Find remaining mentions of the old task name elsewhere under .trellis/.

    These are reported, never rewritten: journal entries and workflow prose
    cite tasks in free text, and a blind substitution there is how a rename
    turns into a diff nobody asked for. The boundary-anchored pattern keeps a
    longer task name that merely contains this one out.

    Runtime session pointers are excluded because they are not prose and they
    *are* rewritten — see ``repoint_task_in_sessions``. Listing them here as
    "not rewritten" would be a false statement about the one file whose
    staleness actually breaks the next command.
    """
    from .active_task import _runtime_sessions_dir

    pattern = re.compile(
        r"(?<![0-9A-Za-z_-])" + re.escape(old_name) + r"(?![0-9A-Za-z_-])"
    )
    hits: list[tuple[Path, int]] = []
    trellis_dir = repo_root / DIR_WORKFLOW
    sessions_dir = _runtime_sessions_dir(repo_root)
    if not trellis_dir.is_dir():
        return hits

    for path in sorted(trellis_dir.rglob("*")):
        if not path.is_file() or path in rewritten:
            continue
        if path == task_dir or task_dir in path.parents:
            continue
        if path.parent == sessions_dir:
            continue
        if any(
            part == "__pycache__" or part.startswith(".backup-")
            for part in path.relative_to(trellis_dir).parts[:-1]
        ):
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        for lineno, line in enumerate(text.splitlines(), 1):
            if pattern.search(line):
                hits.append((path, lineno))

    return hits


def _render_rename_plan(plan: _RenamePlan, repo_root: Path) -> list[str]:
    """Render the change set. Identical for --dry-run and the real run."""
    lines = [
        f"rename: {plan.old_name} -> {plan.new_name}",
        f"  dir: {plan.old_rel} -> {plan.new_rel}",
    ]
    for field_name, old_value, new_value in plan.identity:
        lines.append(f"  task.json: {field_name}: {old_value} -> {new_value}")
    for json_path, _data, labels in plan.backrefs:
        rel = _repo_relative_path(json_path, repo_root)
        for label in labels:
            lines.append(
                f"  backref: {rel}: {label}: {plan.old_name} -> {plan.new_name}"
            )
    for jsonl_path, linenos, _text in plan.jsonl:
        rel = _repo_relative_path(jsonl_path, repo_root)
        for lineno in linenos:
            lines.append(
                f"  jsonl: {rel}:{lineno}: {plan.old_rel}/ -> {plan.new_rel}/"
            )
    for path, lineno in plan.reported:
        lines.append(
            f"  reported (not rewritten): {_repo_relative_path(path, repo_root)}:{lineno}"
        )
    lines.append(
        f"  sessions: any active-task pointer at {plan.old_rel} is repointed to {plan.new_rel}"
    )
    return lines


def _rename_interrupted(plan: _RenamePlan) -> None:
    """Explain how to finish a rename that stopped part-way through."""
    print(
        f"The task is still at {plan.old_rel} and was NOT moved. Every step up to "
        f"this one is idempotent: fix the write failure, then run the same rename "
        f"again to finish it.",
        file=sys.stderr,
    )


def _apply_rename(plan: _RenamePlan, repo_root: Path) -> int:
    """Write the planned change set.

    The directory move goes last on purpose. Everything before it is an
    in-place edit that re-running the identical command recomputes as
    already-done, so an interruption leaves a tree that the same command
    finishes; a move-first ordering would instead leave the old name
    unresolvable and the remaining edits to be made by hand.
    """
    if plan.identity:
        data = dict(plan.task_data)
        for field_name, _old_value, new_value in plan.identity:
            data[field_name] = new_value
        if not write_json(plan.task_json_path, data):
            _report_write_failure(plan.task_json_path)
            print("Nothing was renamed.", file=sys.stderr)
            return 1

    for jsonl_path, _linenos, text in plan.jsonl:
        try:
            jsonl_path.write_text(text, encoding="utf-8", newline="\n")
        except OSError as exc:
            print(
                colored(f"Error: Failed to write {jsonl_path}: {exc}", Colors.RED),
                file=sys.stderr,
            )
            _rename_interrupted(plan)
            return 1

    for json_path, data, _labels in plan.backrefs:
        if not write_json(json_path, data):
            _report_write_failure(json_path)
            _rename_interrupted(plan)
            return 1

    try:
        plan.task_dir.rename(plan.new_dir)
    except OSError as exc:
        print(
            colored(f"Error: Failed to move {plan.old_rel} -> {plan.new_rel}: {exc}", Colors.RED),
            file=sys.stderr,
        )
        _rename_interrupted(plan)
        return 1

    # Last, and after the move: a session pointing at the old path would now
    # resolve to a missing directory, so `current` would report the task stale
    # and the context hook would inject nothing until the user ran `start`
    # again. Archive clears these pointers because the task is leaving; rename
    # moves them, because the task is still the one being worked on.
    from .active_task import repoint_task_in_sessions

    repoint_task_in_sessions(str(plan.task_dir), str(plan.new_dir), repo_root)

    return 0


def cmd_rename(args: argparse.Namespace) -> int:
    """Rename a task and every reference to it."""
    repo_root = get_repo_root()
    tasks_dir = get_tasks_dir(repo_root)

    task_dir = resolve_task_dir(args.name, repo_root)
    if task_dir is None or not task_dir.is_dir():
        if task_dir is not None:
            print(colored(f"Error: Task not found: {args.name}", Colors.RED), file=sys.stderr)
        return 1

    # Narrower than resolve_task_dir's containment: an archived task has left
    # the active set, so its back-references are no longer maintained here.
    if not is_within_tasks_dir(task_dir, repo_root):
        print(
            colored(
                f"Error: refusing to rename '{args.name}': "
                f"{task_dir} is not an active task under {tasks_dir}",
                Colors.RED,
            ),
            file=sys.stderr,
        )
        return 1

    old_name = task_dir.name
    date_prefix, _old_slug = _split_date_prefix(old_name)

    slug = _validate_rename_slug(args.new_slug, date_prefix)
    if slug is None:
        return 1

    new_name = f"{date_prefix}-{slug}" if date_prefix else slug
    if new_name == old_name:
        print(
            colored(f"Error: '{new_name}' is the task's current name", Colors.RED),
            file=sys.stderr,
        )
        return 1

    new_dir = task_dir.parent / new_name
    if new_dir.exists():
        print(
            colored(f"Error: Task already exists: {new_name}", Colors.RED),
            file=sys.stderr,
        )
        print(f"Existing task at: {_repo_relative_path(new_dir, repo_root)}", file=sys.stderr)
        print("Pick a different slug.", file=sys.stderr)
        return 1

    archived_task_dir = _find_archived_task_by_dir_name(tasks_dir, new_name)
    if archived_task_dir:
        print(
            colored(f"Error: Task already archived: {new_name}", Colors.RED),
            file=sys.stderr,
        )
        print(f"Archived at: {_repo_relative_path(archived_task_dir, repo_root)}", file=sys.stderr)
        print("Pick a different slug.", file=sys.stderr)
        return 1

    task_json_path = task_dir / FILE_TASK_JSON
    if not task_json_path.is_file():
        print(
            colored(f"Error: task.json not found at {task_dir}", Colors.RED),
            file=sys.stderr,
        )
        return 1

    task_data, reason = read_json_checked(task_json_path)
    if task_data is None:
        _report_read_failure(task_json_path, reason)
        print("Nothing was renamed.", file=sys.stderr)
        return 1

    plan = _RenamePlan(
        task_dir=task_dir,
        new_dir=new_dir,
        old_name=old_name,
        new_name=new_name,
        old_rel=_repo_relative_path(task_dir, repo_root),
        new_rel=_repo_relative_path(new_dir, repo_root),
        task_json_path=task_json_path,
        task_data=task_data,
    )
    plan.identity = [
        (name, task_data.get(name), slug)
        for name in RENAME_IDENTITY_FIELDS
        if task_data.get(name) != slug
    ]
    plan.jsonl = _plan_jsonl_rewrites(task_dir, plan.old_rel, plan.new_rel)
    plan.backrefs, plan.unreadable = _plan_backrefs(
        tasks_dir, task_dir, old_name, new_name
    )
    rewritten = {path for path, _linenos, _text in plan.jsonl}
    rewritten.update(path for path, _data, _labels in plan.backrefs)
    plan.reported = _plan_reported_refs(repo_root, task_dir, rewritten, old_name)

    for line in _render_rename_plan(plan, repo_root):
        print(line)

    for json_path in plan.unreadable:
        print(
            colored(
                f"Warning: {_repo_relative_path(json_path, repo_root)} could not be read; "
                "any back-reference in it is left as-is.",
                Colors.YELLOW,
            ),
            file=sys.stderr,
        )

    if getattr(args, "dry_run", False):
        print(colored("Dry run: nothing was written.", Colors.YELLOW), file=sys.stderr)
        return 0

    rc = _apply_rename(plan, repo_root)
    if rc != 0:
        return rc

    print(colored(f"Renamed: {old_name} -> {new_name}", Colors.GREEN), file=sys.stderr)
    if plan.reported:
        print(
            colored(
                f"{len(plan.reported)} reference(s) elsewhere under {DIR_WORKFLOW}/ "
                "still name the old task; they are listed above and were not rewritten.",
                Colors.YELLOW,
            ),
            file=sys.stderr,
        )
    return 0


# =============================================================================
# Command: archive
# =============================================================================

def _task_branch_field(data: dict, key: str) -> str:
    """Read a branch field as a trimmed string ("" when unset or not a string)."""
    value = data.get(key)
    return strip_blank(value) if isinstance(value, str) else ""


def _validate_branch_metadata(
    data: dict,
    task_name: str,
    repo_root: Path,
    skip: bool,
) -> bool:
    """Check branch metadata before the task leaves the active tree.

    Returns False when archiving must stop. Archive is the last gate that sees
    a task, so metadata nobody can reconstruct afterwards is refused here
    rather than repaired by hand later (#399 follow-up).

    "PR-backed" is deliberately pragmatic: a task carrying a base_branch in a
    repo that has a remote was created expecting a PR, so a missing `branch`
    means the metadata was never recorded — not that the work had no branch.
    Local-only repos and tasks without a base_branch are left alone.

    A recorded branch that no longer exists locally stays a warning: after a
    merge the feature branch is normally deleted, and refusing to archive then
    would be backwards.
    """
    branch = _task_branch_field(data, "branch")
    base_branch = _task_branch_field(data, "base_branch")
    task_py = f"python {DIR_WORKFLOW}/scripts/task.py"

    if branch and not branch_exists_locally(branch, repo_root):
        print(
            colored(
                f"Warning: recorded branch '{branch}' no longer exists locally "
                "(likely merged and deleted).",
                Colors.YELLOW,
            ),
            file=sys.stderr,
        )

    if skip:
        return True

    if branch and base_branch and branch == base_branch:
        print(
            colored(
                f"Error: refusing to archive '{task_name}': branch and base_branch "
                f"are both '{branch}'. A PR cannot target its own branch, so this "
                "metadata cannot describe the work that was merged.",
                Colors.RED,
            ),
            file=sys.stderr,
        )
        print("Repair whichever field is wrong:", file=sys.stderr)
        print(f"  {task_py} set-branch {task_name} <feature-branch>", file=sys.stderr)
        print(f"  {task_py} set-base-branch {task_name} <target-branch>", file=sys.stderr)
        print(
            f"  {task_py} archive {task_name} --skip-branch-validation"
            "   # only if this task was never PR-backed",
            file=sys.stderr,
        )
        return False

    if not branch and base_branch and has_git_remote(repo_root):
        print(
            colored(
                f"Error: refusing to archive '{task_name}': no branch is recorded, "
                f"but the task targets base_branch '{base_branch}' in a repo with a "
                "remote — the branch it was built on was never written down.",
                Colors.RED,
            ),
            file=sys.stderr,
        )
        print("Repair with:", file=sys.stderr)
        print(f"  {task_py} set-branch {task_name} <branch>", file=sys.stderr)
        print(
            f"  {task_py} archive {task_name} --skip-branch-validation"
            "   # only if the work landed without a branch of its own",
            file=sys.stderr,
        )
        return False

    return True


def cmd_archive(args: argparse.Namespace) -> int:
    """Archive completed task."""
    repo_root = get_repo_root()
    task_name = args.name

    if not task_name:
        print(colored("Error: Task name is required", Colors.RED), file=sys.stderr)
        return 1

    tasks_dir = get_tasks_dir(repo_root)

    # Resolve task directory (supports task name, relative path, or absolute path)
    task_dir = resolve_task_dir(task_name, repo_root)

    if task_dir is None or not task_dir.is_dir():
        if task_dir is None:
            # resolve_task_dir already reported why; keep the archive-specific
            # refusal so it reads the same as the is_within_tasks_dir guard.
            print(colored(
                f"Error: refusing to archive '{task_name}': "
                f"it does not resolve to a task under {tasks_dir}",
                Colors.RED), file=sys.stderr)
        else:
            print(colored(f"Error: Task not found: {task_name}", Colors.RED), file=sys.stderr)
        print("Active tasks:", file=sys.stderr)
        # Import lazily to avoid circular dependency
        from .tasks import iter_active_tasks
        for t in iter_active_tasks(tasks_dir):
            print(f"  - {t.dir_name}/", file=sys.stderr)
        return 1

    # Refuse to archive anything that isn't a real task directly under
    # .trellis/tasks/. resolve_task_dir keeps the target inside the tasks dir;
    # this narrows it further to a direct child, so an already-archived task
    # (.trellis/tasks/archive/<month>/<task>) is not archived a second time.
    if not is_within_tasks_dir(task_dir, repo_root):
        print(colored(
            f"Error: refusing to archive '{task_name}': "
            f"{task_dir} is not a task under {tasks_dir}",
            Colors.RED), file=sys.stderr)
        return 1

    # Check the destination before anything below mutates task state. The
    # mover refuses a collision too, but by then this command has already
    # marked the task completed, re-parented its children and cleared the
    # sessions pointing at it — all of which would have to be undone by hand.
    archive_dest_check = archive_destination_for(task_dir)
    if archive_dest_check.exists():
        print(colored(
            f"Error: refusing to archive '{task_name}': "
            f"archive destination already exists: "
            f"{_repo_relative_path(archive_dest_check, repo_root)}",
            Colors.RED), file=sys.stderr)
        print(f"Task remains at: {_repo_relative_path(task_dir, repo_root)}", file=sys.stderr)
        print("Move or rename the existing archived task, then retry.", file=sys.stderr)
        return 1

    dir_name = task_dir.name
    task_json_path = task_dir / FILE_TASK_JSON

    # Update status before archiving
    today = datetime.now().strftime("%Y-%m-%d")
    # Names of child task dirs whose task.json gets modified below; passed
    # into safe_archive_paths_to_add so they're staged in this commit.
    modified_children: list[str] = []
    if task_json_path.is_file():
        data, read_reason = read_json_checked(task_json_path)
        if data is None:
            # Archiving is still the right outcome for a task whose task.json
            # is broken — but say so, or the missing "completed" status looks
            # like the archive silently did half its job.
            problem, _ = describe_json_read_failure(task_json_path, read_reason)
            print(
                colored(
                    f"Warning: {problem}; archiving without updating status/children.",
                    Colors.YELLOW,
                ),
                file=sys.stderr,
            )
        else:
            old_status = data.get("status")
            # Before any mutation: branch metadata is unrecoverable once the
            # task leaves the active tree. Stale branches only warn.
            if not _validate_branch_metadata(
                data,
                task_name,
                repo_root,
                getattr(args, "skip_branch_validation", False),
            ):
                print(
                    f"Not archived: {_repo_relative_path(task_dir, repo_root)} is unchanged.",
                    file=sys.stderr,
                )
                return 1

            planning_only = bool(getattr(args, "planning_only", False))
            if planning_only:
                if data.get("task_type") not in (None, "research"):
                    print(colored(
                        "Error: --planning-only is reserved for research tasks; "
                        "for an abandoned code task use meta.abandoned + a normal archive.",
                        Colors.RED,
                    ), file=sys.stderr)
                    return 1
                meta = data.get("meta") if isinstance(data.get("meta"), dict) else {}
                meta["no_code"] = True
                meta["planning_only"] = True
                data["meta"] = meta
            elif data.get("task_type") in {"simple", "complex"} or _is_task_type_pending(data):
                # Evidence gate for labelled tasks. Archive is a terminal
                # transition, so it uses the same strictness as finish-work:
                # warnings are not allowed to disappear silently.
                findings = _verify_task(task_dir, data)
                blocking = []
                for finding in findings:
                    if finding.get("level") == "warning":
                        finding = {
                            **finding,
                            "level": "error",
                            "code": f"{finding.get('code')}_warning",
                        }
                    if finding.get("level") == "error":
                        blocking.append(finding)
                if blocking:
                    print(colored(
                        f"Error: refusing to archive '{task_name}': evidence gate failed.",
                        Colors.RED,
                    ), file=sys.stderr)
                    for finding in blocking:
                        print(f"  - [{finding.get('code')}] {finding.get('message')}", file=sys.stderr)
                    print(
                        "Repair with set-commit/set-evidence/set-check-override, "
                        "or re-run with --planning-only for a no-code task. "
                        f"Task remains at {_repo_relative_path(task_dir, repo_root)}.",
                        file=sys.stderr,
                    )
                    return 1

            data["status"] = "completed"
            data["completedAt"] = today
            if not write_json(task_json_path, data):
                _report_write_failure(task_json_path)
                print(
                    f"Not archived: {_repo_relative_path(task_dir, repo_root)} is unchanged. "
                    "Archiving a task still marked in progress would hide it from `list` "
                    "with the wrong status.",
                    file=sys.stderr,
                )
                return 1

            if old_status != "completed":
                append_state_event(
                    task_dir,
                    "status_transition",
                    from_status=old_status,
                    to_status="completed",
                    actor=data.get("assignee"),
                    reason="task.py archive",
                )

            # Handle subtask relationships on archive.
            # Keep this task in its parent's children list so progress
            # counters (children_progress) stay consistent — children
            # missing from the active set are treated as completed.
            task_children = data.get("children", [])

            # If this is a parent, clear parent field in all children.
            # Remember each link removed so a later failure in this loop can
            # put it back (see _restore_child_links). Keyed by the child's
            # task.json: a `children` list that names the same child twice
            # would otherwise record a second, already-cleared snapshot and
            # the restore would write that `null` back over the real parent.
            unlinked_children: dict[Path, str | None] = {}
            if task_children:
                for child_name in task_children:
                    child_dir_path = find_task_by_name(child_name, tasks_dir)
                    if child_dir_path:
                        child_json = child_dir_path / FILE_TASK_JSON
                        if child_json.is_file():
                            child_data, child_reason = read_json_checked(child_json)
                            if child_data is None:
                                problem, _ = describe_json_read_failure(child_json, child_reason)
                                print(
                                    colored(
                                        f"Warning: {problem}; child '{child_dir_path.name}' "
                                        "keeps its parent reference.",
                                        Colors.YELLOW,
                                    ),
                                    file=sys.stderr,
                                )
                                continue
                            # Only the first visit to a child records its original
                            # parent: a `children` list naming the same child twice
                            # would otherwise snapshot the already-cleared value and
                            # the restore would write that `null` back over the link.
                            first_visit = child_json not in unlinked_children
                            original_parent = child_data.get("parent")
                            if first_visit:
                                unlinked_children[child_json] = original_parent
                            child_data["parent"] = None
                            if not write_json(child_json, child_data):
                                # Stop before the move: a child pointing at a
                                # parent that has left .trellis/tasks/ is a
                                # dangling reference nothing repairs later.
                                # Put back the children already unlinked above —
                                # their parent is staying, so losing the link the
                                # other way round is just as unrecoverable.
                                # Retrying is safe — every step so far is
                                # idempotent.
                                if first_visit:
                                    # The link never came off, so there is nothing
                                    # to put back for this child.
                                    del unlinked_children[child_json]
                                _restore_child_links(unlinked_children)
                                _report_write_failure(child_json)
                                print(
                                    f"Not archived: {_repo_relative_path(task_dir, repo_root)} is "
                                    f"marked completed but stays in place because child "
                                    f"'{child_dir_path.name}' could not be unlinked. "
                                    "Fix the child, then run archive again.",
                                    file=sys.stderr,
                                )
                                return 1
                            modified_children.append(child_dir_path.name)

    # Clear any session that still points at this task before the path moves.
    from .active_task import clear_task_from_sessions
    clear_task_from_sessions(str(task_dir), repo_root)

    # Archive
    result = archive_task_complete(task_dir, repo_root)
    if "archived_to" in result:
        archive_dest = Path(result["archived_to"])
        year_month = archive_dest.parent.name
        print(colored(f"Archived: {dir_name} -> archive/{year_month}/", Colors.GREEN), file=sys.stderr)

        # Auto-commit unless --no-commit
        if not getattr(args, "no_commit", False):
            if not _auto_commit_archive(dir_name, repo_root, modified_children):
                print(
                    colored(
                        "Archive moved on disk, but git auto-commit did not complete. "
                        "Resolve `git status` before continuing.",
                        Colors.RED,
                    ),
                    file=sys.stderr,
                )
                return 1

        # Return the archive path
        print(f"{DIR_WORKFLOW}/{DIR_TASKS}/{DIR_ARCHIVE}/{year_month}/{dir_name}")

        # Run hooks with the archived path
        archived_json = archive_dest / FILE_TASK_JSON
        run_task_hooks("after_archive", archived_json, repo_root)
        return 0

    return 1


def _auto_commit_archive(
    task_name: str,
    repo_root: Path,
    modified_children: list[str] | None = None,
) -> bool:
    """Stage Trellis-owned task paths and commit after archive.

    Scoped narrowly to the archived task's source + destination paths
    plus any child task dirs whose ``task.json`` was edited (parent →
    children relationship update). Dirty changes in OTHER active task
    dirs are NOT bundled into the archive commit.

    If ``.gitignore`` blocks the paths, we warn + skip — we do NOT
    retry with ``git add -f``. The warning explicitly forbids
    ``git add -f .trellis/`` (which would fan out to caches/backups)
    and points users at ``session_auto_commit: false``.

    Honors ``session_auto_commit`` in ``.trellis/config.yaml``: when
    set to ``false``, this function returns immediately without
    touching git (the archive directory move on disk is unaffected).
    """
    if not get_session_auto_commit(repo_root):
        print(
            "[OK] session_auto_commit: false — skipping git stage/commit.",
            file=sys.stderr,
        )
        return True

    source_rel = f"{DIR_WORKFLOW}/{DIR_TASKS}/{task_name}"
    rc, tracked_out, _ = run_git(
        ["ls-files", "--", source_rel],
        cwd=repo_root,
    )
    source_was_tracked = rc == 0 and bool(tracked_out.strip())

    paths = safe_archive_paths_to_add(
        repo_root, task_name=task_name, modified_children=modified_children
    )
    if not paths:
        print("[OK] No task changes to commit.", file=sys.stderr)
        return True

    success, _, err = safe_git_add(paths, repo_root, retry_on_index_lock=True)
    if not success:
        if err and "ignored by" in err.lower():
            print_gitignore_warning(paths)
        elif stderr_indicates_index_lock(err):
            _print_index_lock_warning(
                "git add", task_name, repo_root, [*paths, source_rel]
            )
        else:
            print(
                f"[WARN] git add failed: {err.strip() if err else 'unknown error'}",
                file=sys.stderr,
            )
        return not source_was_tracked

    # Belt-and-suspenders for the phantom-delete bug: `safe_git_add` uses
    # `git add` (no -A) which only stages additions/modifications. The
    # source task directory was moved away by `shutil.move`, so its files
    # need an explicit `git rm --cached` to stage the deletions in this
    # same commit — otherwise they sit as uncommitted "phantom deletes"
    # against HEAD until something later picks them up.
    #
    # `--ignore-unmatch` makes this a no-op when the task was never tracked
    # (e.g. archiving a task that lived only in working tree).
    rc, _, err = run_git_retry_index_lock(
        ["rm", "-r", "--cached", "--ignore-unmatch", "--", source_rel],
        cwd=repo_root,
    )
    if rc != 0 and stderr_indicates_index_lock(err):
        # Committing now would record the archived copy without the
        # source-side deletes — a half-archived tree in history.
        _print_index_lock_warning(
            "git rm --cached", task_name, repo_root, [*paths, source_rel]
        )
        return not source_was_tracked

    rc, _, _ = run_git(
        ["diff", "--cached", "--quiet", "--", *paths, source_rel],
        cwd=repo_root,
    )
    if rc == 0:
        print("[OK] No task changes to commit.", file=sys.stderr)
        return True

    commit_msg = f"chore(task): archive {task_name}"
    # Commit with an explicit pathspec: a bare `git commit` would sweep any
    # unrelated entries the developer had staged before archiving into the
    # chore commit (#579). `source_rel` is included so the source-side
    # deletions staged above land in the same commit.
    rc, _, err = run_git_retry_index_lock(
        ["commit", "-m", commit_msg, "--", *paths, source_rel], cwd=repo_root
    )
    if rc == 0:
        print(f"[OK] Auto-committed: {commit_msg}", file=sys.stderr)
        return True
    elif stderr_indicates_index_lock(err):
        _print_index_lock_warning(
            "git commit", task_name, repo_root, [*paths, source_rel]
        )
        return not source_was_tracked
    else:
        print(f"[WARN] Auto-commit failed: {err.strip()}", file=sys.stderr)
        return not source_was_tracked


def _print_index_lock_warning(
    action: str, task_name: str, repo_root: Path, paths: list[str]
) -> None:
    """Report an archive auto-commit that gave up on a held index.lock.

    The move itself already succeeded, so the state is consistent — the task
    lives in archive/ and its changes are staged-or-not but never half of
    both in a commit. Only the commit is outstanding, which the user (or an
    agent reading the log) has to finish by hand.

    ``paths`` are the paths the auto-commit would have staged, so the manual
    command keeps the same narrow scope — a blanket ``git add -A -- .trellis/``
    would sweep dirty changes from other active tasks into the archive commit.
    """
    lock = index_lock_path(repo_root)
    print(
        f"[WARN] {action} gave up after {INDEX_LOCK_RETRY_ATTEMPTS} attempts: "
        f"another process is holding {lock}",
        file=sys.stderr,
    )
    print(
        "[WARN] The task was moved into archive/ on disk; only the commit is pending.",
        file=sys.stderr,
    )
    print(
        "[WARN] Close whatever holds the lock (an IDE git integration, a status",
        file=sys.stderr,
    )
    print(
        f"[WARN] daemon, another session), or delete {lock} if it is stale, then",
        file=sys.stderr,
    )
    print(
        f'[WARN] commit manually: git add -A -- {" ".join(paths)} && '
        f'git commit -m "chore(task): archive {task_name}"',
        file=sys.stderr,
    )


# =============================================================================
# Command: add-subtask
# =============================================================================

def cmd_add_subtask(args: argparse.Namespace) -> int:
    """Link a child task to a parent task."""
    repo_root = get_repo_root()

    parent_dir = resolve_task_dir(args.parent_dir, repo_root)
    child_dir = resolve_task_dir(args.child_dir, repo_root)
    if parent_dir is None or child_dir is None:
        return 1

    if not parent_dir:
        print(colored(f"Error: Parent task.json not found: {args.parent_dir}", Colors.RED), file=sys.stderr)
        return 1

    if not child_dir:
        print(colored(f"Error: Child task.json not found: {args.child_dir}", Colors.RED), file=sys.stderr)
        return 1

    parent_json_path = parent_dir / FILE_TASK_JSON
    child_json_path = child_dir / FILE_TASK_JSON

    if not parent_json_path.is_file():
        print(colored(f"Error: Parent task.json not found: {args.parent_dir}", Colors.RED), file=sys.stderr)
        return 1

    if not child_json_path.is_file():
        print(colored(f"Error: Child task.json not found: {args.child_dir}", Colors.RED), file=sys.stderr)
        return 1

    parent_data, parent_reason = read_json_checked(parent_json_path)
    if parent_data is None:
        _report_read_failure(parent_json_path, parent_reason)
        return 1
    child_data, child_reason = read_json_checked(child_json_path)
    if child_data is None:
        _report_read_failure(child_json_path, child_reason)
        return 1

    # Check if child already has a parent
    existing_parent = child_data.get("parent")
    if existing_parent:
        print(colored(f"Error: Child task already has a parent: {existing_parent}", Colors.RED), file=sys.stderr)
        return 1

    # Add child to parent's children list
    parent_children = _ensure_children_list(parent_data)
    child_dir_name = child_dir.name
    if child_dir_name not in parent_children:
        parent_children.append(child_dir_name)
        parent_data["children"] = parent_children

    # Set parent in child's task.json
    child_data["parent"] = parent_dir.name

    # Write both. A link is two files; if the second write fails silently the
    # two sides disagree with no error, so check each and name the side that
    # did land so the user knows what to undo.
    if not write_json(parent_json_path, parent_data):
        print(colored(f"Error: Failed to write parent task.json: {parent_json_path}", Colors.RED), file=sys.stderr)
        print("No link was written.", file=sys.stderr)
        return 1
    if not write_json(child_json_path, child_data):
        print(colored(f"Error: Failed to write child task.json: {child_json_path}", Colors.RED), file=sys.stderr)
        print(
            f"Link is half-written: {parent_json_path} now lists "
            f"'{child_dir.name}' as a child, but the child does not record the parent.",
            file=sys.stderr,
        )
        return 1

    print(colored(f"Linked: {child_dir.name} -> {parent_dir.name}", Colors.GREEN), file=sys.stderr)
    return 0


# =============================================================================
# Command: remove-subtask
# =============================================================================

def cmd_remove_subtask(args: argparse.Namespace) -> int:
    """Unlink a child task from a parent task."""
    repo_root = get_repo_root()

    parent_dir = resolve_task_dir(args.parent_dir, repo_root)
    child_dir = resolve_task_dir(args.child_dir, repo_root)
    if parent_dir is None or child_dir is None:
        return 1

    if not parent_dir:
        print(colored(f"Error: Parent task.json not found: {args.parent_dir}", Colors.RED), file=sys.stderr)
        return 1

    if not child_dir:
        print(colored(f"Error: Child task.json not found: {args.child_dir}", Colors.RED), file=sys.stderr)
        return 1

    parent_json_path = parent_dir / FILE_TASK_JSON
    child_json_path = child_dir / FILE_TASK_JSON

    if not parent_json_path.is_file():
        print(colored(f"Error: Parent task.json not found: {args.parent_dir}", Colors.RED), file=sys.stderr)
        return 1

    if not child_json_path.is_file():
        print(colored(f"Error: Child task.json not found: {args.child_dir}", Colors.RED), file=sys.stderr)
        return 1

    parent_data, parent_reason = read_json_checked(parent_json_path)
    if parent_data is None:
        _report_read_failure(parent_json_path, parent_reason)
        return 1
    child_data, child_reason = read_json_checked(child_json_path)
    if child_data is None:
        _report_read_failure(child_json_path, child_reason)
        return 1

    # Remove child from parent's children list
    parent_children = _ensure_children_list(parent_data)
    child_dir_name = child_dir.name
    if child_dir_name in parent_children:
        parent_children.remove(child_dir_name)
        parent_data["children"] = parent_children

    # Clear parent in child's task.json
    child_data["parent"] = None

    # Write both — see cmd_add_subtask: an unchecked second write leaves the
    # two sides disagreeing with no error.
    if not write_json(parent_json_path, parent_data):
        print(colored(f"Error: Failed to write parent task.json: {parent_json_path}", Colors.RED), file=sys.stderr)
        print("Nothing was unlinked.", file=sys.stderr)
        return 1
    if not write_json(child_json_path, child_data):
        print(colored(f"Error: Failed to write child task.json: {child_json_path}", Colors.RED), file=sys.stderr)
        print(
            f"Unlink is half-written: {parent_json_path} no longer lists "
            f"'{child_dir.name}', but the child still records the parent.",
            file=sys.stderr,
        )
        return 1

    print(colored(f"Unlinked: {child_dir.name} from {parent_dir.name}", Colors.GREEN), file=sys.stderr)
    return 0


# =============================================================================
# Command: set-branch
# =============================================================================

def cmd_set_branch(args: argparse.Namespace) -> int:
    """Set git branch for task."""
    repo_root = get_repo_root()
    target_dir = resolve_task_dir(args.dir, repo_root)
    if target_dir is None:
        return 1
    branch = args.branch

    if not branch:
        print(colored("Error: Missing arguments", Colors.RED))
        print("Usage: python task.py set-branch <task-dir> <branch-name>")
        return 1

    if not target_dir:
        # target_dir is None here, so it must not appear in the message. This
        # is also the branch a ref pointing outside the repo lands in.
        print(colored(f"Error: Task not found: {args.dir}", Colors.RED))
        return 1

    task_json = target_dir / FILE_TASK_JSON
    if not task_json.is_file():
        print(colored(f"Error: task.json not found at {target_dir}", Colors.RED))
        return 1

    data, reason = read_json_checked(task_json)
    if data is None:
        _report_read_failure(task_json, reason)
        return 1

    data["branch"] = branch
    if not write_json(task_json, data):
        _report_write_failure(task_json)
        return 1

    print(colored(f"✓ Branch set to: {branch}", Colors.GREEN))
    return 0


# =============================================================================
# Command: set-base-branch
# =============================================================================

def cmd_set_base_branch(args: argparse.Namespace) -> int:
    """Set the base branch (PR target) for task."""
    repo_root = get_repo_root()
    target_dir = resolve_task_dir(args.dir, repo_root)
    if target_dir is None:
        return 1
    base_branch = args.base_branch

    if not base_branch:
        print(colored("Error: Missing arguments", Colors.RED))
        print("Usage: python task.py set-base-branch <task-dir> <base-branch>")
        print("Example: python task.py set-base-branch <dir> develop")
        print()
        print("This sets the target branch for PR (the branch your feature will merge into).")
        return 1

    if not target_dir:
        # target_dir is None here, so it must not appear in the message. This
        # is also the branch a ref pointing outside the repo lands in.
        print(colored(f"Error: Task not found: {args.dir}", Colors.RED))
        return 1

    task_json = target_dir / FILE_TASK_JSON
    if not task_json.is_file():
        print(colored(f"Error: task.json not found at {target_dir}", Colors.RED))
        return 1

    data, reason = read_json_checked(task_json)
    if data is None:
        _report_read_failure(task_json, reason)
        return 1

    data["base_branch"] = base_branch
    if not write_json(task_json, data):
        _report_write_failure(task_json)
        return 1

    print(colored(f"✓ Base branch set to: {base_branch}", Colors.GREEN))
    print(f"  PR will target: {base_branch}")
    return 0


# =============================================================================
# Command: set-scope
# =============================================================================

def cmd_set_scope(args: argparse.Namespace) -> int:
    """Set scope for PR title."""
    repo_root = get_repo_root()
    target_dir = resolve_task_dir(args.dir, repo_root)
    if target_dir is None:
        return 1
    scope = args.scope

    if not scope:
        print(colored("Error: Missing arguments", Colors.RED))
        print("Usage: python task.py set-scope <task-dir> <scope>")
        return 1

    if not target_dir:
        # target_dir is None here, so it must not appear in the message. This
        # is also the branch a ref pointing outside the repo lands in.
        print(colored(f"Error: Task not found: {args.dir}", Colors.RED))
        return 1

    task_json = target_dir / FILE_TASK_JSON
    if not task_json.is_file():
        print(colored(f"Error: task.json not found at {target_dir}", Colors.RED))
        return 1

    data, reason = read_json_checked(task_json)
    if data is None:
        _report_read_failure(task_json, reason)
        return 1

    data["scope"] = scope
    if not write_json(task_json, data):
        _report_write_failure(task_json)
        return 1

    print(colored(f"✓ Scope set to: {scope}", Colors.GREEN))
    return 0


# =============================================================================
# Command: set-meta
# =============================================================================

def cmd_migrate_uid(args: argparse.Namespace) -> int:
    """Assign a stable uid to task files that predate the field."""
    repo_root = get_repo_root()
    tasks_root = repo_root / ".trellis" / "tasks"
    if not tasks_root.is_dir():
        print(colored("Error: .trellis/tasks not found", Colors.RED), file=sys.stderr)
        return 1
    include_archive = bool(getattr(args, "all", False))
    dry_run = bool(getattr(args, "dry_run", False))
    owner = str(getattr(args, "owner", None) or "").strip()
    assigned = skipped = failed = 0
    for path in iter_task_json_files(tasks_root, include_archive):
        data, reason = read_json_checked(path)
        if data is None:
            _report_read_failure(path, reason)
            failed += 1
            continue
        if owner and str(data.get("assignee") or "").strip() != owner:
            skipped += 1
            continue
        if str(data.get("uid") or "").strip():
            skipped += 1
            continue
        relative = path.relative_to(repo_root)
        assigned += 1
        if dry_run:
            print(f"[dry-run] assign uid -> {relative}")
            continue
        data["uid"] = new_task_uid()
        if not write_json(path, data):
            _report_write_failure(path)
            failed += 1
            continue
        append_state_event(
            path.parent,
            "uid_assigned",
            from_status=data.get("status"),
            to_status=data.get("status"),
            actor=data.get("assignee") or get_developer(repo_root),
            extra={"uid": data["uid"]},
        )
        print(f"assign uid -> {relative}")
    verb = "would assign" if dry_run else "assigned"
    print(f"{verb}={assigned} skipped={skipped} failed={failed}")
    return 0 if failed == 0 else 1


def cmd_migrate_external(args: argparse.Namespace) -> int:
    """Backfill provider-agnostic meta.external from legacy meta.witops."""
    repo_root = get_repo_root()
    tasks_root = repo_root / ".trellis" / "tasks"
    if not tasks_root.is_dir():
        print(colored("Error: .trellis/tasks not found", Colors.RED), file=sys.stderr)
        return 1
    namespace = str(getattr(args, "namespace", None) or "witops@prod").strip()
    include_archive = bool(getattr(args, "all", False))
    dry_run = bool(getattr(args, "dry_run", False))
    owner = str(getattr(args, "owner", None) or "").strip()
    written = skipped = failed = 0
    for path in iter_task_json_files(tasks_root, include_archive):
        data, reason = read_json_checked(path)
        if data is None:
            _report_read_failure(path, reason)
            failed += 1
            continue
        if owner and str(data.get("assignee") or "").strip() != owner:
            skipped += 1
            continue
        meta = data.get("meta")
        if not isinstance(meta, dict):
            skipped += 1
            continue
        incoming = external_entries_from_witops(meta.get("witops"), namespace)
        if not incoming:
            skipped += 1
            continue
        current = meta.get("external") if isinstance(meta.get("external"), list) else []
        existing = {
            (str(item.get("namespace") or ""), str(item.get("ref") or ""))
            for item in current
            if isinstance(item, dict)
        }
        merged = list(current)
        added = 0
        for entry in incoming:
            key = (entry["namespace"], entry["ref"])
            if key in existing:
                continue
            existing.add(key)
            merged.append(entry)
            added += 1
        if not added:
            skipped += 1
            continue
        written += 1
        relative = path.relative_to(repo_root)
        if dry_run:
            print(f"[dry-run] meta.external += {added} -> {relative}")
            continue
        meta["external"] = merged
        data["meta"] = meta
        if not write_json(path, data):
            _report_write_failure(path)
            failed += 1
            continue
        print(f"meta.external += {added} -> {relative}")
    verb = "would update" if dry_run else "updated"
    print(f"{verb}={written} skipped={skipped} failed={failed} namespace={namespace}")
    return 0 if failed == 0 else 1


def cmd_set_meta(args: argparse.Namespace) -> int:
    """Set/overwrite one metadata key on an existing task."""
    repo_root = get_repo_root()
    target_dir = resolve_task_dir(args.dir, repo_root)
    if target_dir is None:
        return 1
    key = args.key
    value = args.value

    if not key:
        print(colored("Error: Missing arguments", Colors.RED))
        print("Usage: python task.py set-meta <task-dir> <key> <value>")
        return 1

    if not target_dir:
        # target_dir is None here, so it must not appear in the message. This
        # is also the branch a ref pointing outside the repo lands in.
        print(colored(f"Error: Task not found: {args.dir}", Colors.RED))
        return 1

    task_json = target_dir / FILE_TASK_JSON
    if not task_json.is_file():
        print(colored(f"Error: task.json not found at {target_dir}", Colors.RED))
        return 1

    data, reason = read_json_checked(task_json)
    if data is None:
        _report_read_failure(task_json, reason)
        return 1

    if key in RESERVED_META_KEYS:
        print(
            colored(
                f"Error: '{key}' is a top-level task field and cannot be set via set-meta.",
                Colors.RED,
            ),
            file=sys.stderr,
        )
        print(
            "Use the dedicated command instead: task.py set-task-type, "
            "set-work-type, set-commit, set-pr, set-branch, or set-base-branch.",
            file=sys.stderr,
        )
        return 1

    meta = data.get("meta")
    if not isinstance(meta, dict):
        meta = {}
    meta[key] = value
    data["meta"] = meta
    if not write_json(task_json, data):
        _report_write_failure(task_json)
        return 1

    print(colored(f"✓ Meta set: {key} = {value}", Colors.GREEN))
    return 0


# =============================================================================
# Commands: task_type / work_type / commit / pr / evidence
# =============================================================================

def _load_task_for_write(args: argparse.Namespace) -> tuple[Path, Path, dict] | None:
    """Resolve a task directory and read its task.json for a write command."""
    repo_root = get_repo_root()
    target_dir = resolve_task_dir(args.dir, repo_root)
    if target_dir is None:
        return None
    task_json = target_dir / FILE_TASK_JSON
    data, reason = read_json_checked(task_json)
    if data is None:
        _report_read_failure(task_json, reason)
        return None
    return target_dir, task_json, data


def _set_label(args: argparse.Namespace, key: str, value: str, event: str) -> int:
    """Shared implementation for set-task-type / set-work-type."""
    loaded = _load_task_for_write(args)
    if loaded is None:
        return 1
    target_dir, task_json, data = loaded

    if data.get("status") != "planning":
        if not getattr(args, "force", False):
            print(
                colored(
                    f"Error: {key} can only be changed before task.py start "
                    f"(current status: {data.get('status')}).",
                    Colors.RED,
                ),
                file=sys.stderr,
            )
            print("Use --force --reason '<why>' to change it after start.", file=sys.stderr)
            return 1
        reason = strip_blank(getattr(args, "reason", None))
        if not reason:
            print(colored("Error: --force requires --reason '<why>'.", Colors.RED), file=sys.stderr)
            return 1
    else:
        reason = strip_blank(getattr(args, "reason", None))

    old_value = data.get(key)
    data[key] = value
    meta = data.get("meta")
    if not isinstance(meta, dict):
        meta = {}
    meta["label_source"] = "user-explicit"
    if key == "task_type":
        meta.pop("task_type_pending", None)
    meta[f"{key}_updated_at"] = datetime.now().isoformat(timespec="seconds")
    if reason:
        meta[f"{key}_updated_reason"] = reason
    data["meta"] = meta

    if not write_json(task_json, data):
        _report_write_failure(task_json)
        return 1

    append_state_event(
        target_dir,
        event,
        from_status=data.get("status"),
        to_status=data.get("status"),
        actor=data.get("assignee") or get_developer(get_repo_root()),
        reason=reason,
        extra={key: value, "from_value": old_value},
    )
    print(colored(f"✓ {key} set to: {value}", Colors.GREEN))
    return 0


def cmd_set_task_type(args: argparse.Namespace) -> int:
    """Set the explicit task complexity label."""
    value = strip_blank(getattr(args, "task_type", None))
    if value not in TASK_TYPE_IDS:
        print(
            colored(f"Error: task_type must be one of: {', '.join(TASK_TYPE_IDS)}", Colors.RED),
            file=sys.stderr,
        )
        return 1
    return _set_label(args, "task_type", value, "task_type_set")


def cmd_set_work_type(args: argparse.Namespace) -> int:
    """Set the explicit work surface label."""
    value = strip_blank(getattr(args, "work_type", None))
    if value not in WORK_TYPE_IDS:
        print(
            colored(f"Error: work_type must be one of: {', '.join(WORK_TYPE_IDS)}", Colors.RED),
            file=sys.stderr,
        )
        return 1
    result = _set_label(args, "work_type", value, "work_type_set")
    if result != 0:
        return result

    if getattr(args, "check_report_required", False):
        loaded = _load_task_for_write(args)
        if loaded is None:
            return 1
        _, task_json, data = loaded
        meta = data.get("meta")
        if not isinstance(meta, dict):
            meta = {}
        meta["frontend_check_report_required"] = True
        data["meta"] = meta
        if not write_json(task_json, data):
            _report_write_failure(task_json)
            return 1
        print("✓ Frontend check-report is now required for this task")
    return 0


def cmd_set_commit(args: argparse.Namespace) -> int:
    """Record the final implementation commit on the task."""
    raw = strip_blank(getattr(args, "commit", None))
    if not raw:
        print(colored("Error: commit hash is required.", Colors.RED), file=sys.stderr)
        return 1
    if raw.upper() != "HEAD" and not re.fullmatch(r"[0-9a-fA-F]{7,40}", raw):
        print(
            colored("Error: commit must be 7-40 hex characters or HEAD.", Colors.RED),
            file=sys.stderr,
        )
        return 1

    loaded = _load_task_for_write(args)
    if loaded is None:
        return 1
    target_dir, task_json, data = loaded
    repo_root = get_repo_root()

    if raw.upper() == "HEAD":
        rc, out, err = run_git(["rev-parse", "HEAD"], cwd=repo_root)
    else:
        rc, out, err = run_git(["rev-parse", "--verify", f"{raw}^{{commit}}"], cwd=repo_root)
    resolved = out.strip().splitlines()[0] if rc == 0 and out.strip() else None
    object_present = resolved is not None

    if resolved is None:
        if not getattr(args, "allow_missing_object", False):
            print(
                colored(f"Error: commit object not found: {raw}", Colors.RED),
                file=sys.stderr,
            )
            print(
                "Fetch the commit first, or pass --allow-missing-object for a "
                "shallow clone / cross-repo hash.",
                file=sys.stderr,
            )
            return 1
        resolved = raw
        print(
            colored(
                f"Warning: commit object not present locally; recording {raw} anyway.",
                Colors.YELLOW,
            ),
            file=sys.stderr,
        )

    check_binding: dict | None = None
    check_report = target_dir / "check-report.md"
    if check_report.is_file():
        report_meta = _read_report_front_matter(check_report)
        diff = strip_blank(report_meta.get("diff"))
        if diff:
            base = strip_blank(report_meta.get("base"))
            scope_raw = strip_blank(report_meta.get("scope"))
            if not base or not scope_raw:
                print(
                    colored(
                        "Error: check-report.md has a diff but no base/scope; re-run stamp-check.",
                        Colors.RED,
                    ),
                    file=sys.stderr,
                )
                return 1
            try:
                scope = _parse_check_scope(scope_raw)
            except ValueError as exc:
                print(colored(f"Error: {exc}", Colors.RED), file=sys.stderr)
                return 1
            if object_present:
                commit_fingerprint, fingerprint_err = _scoped_fingerprint(
                    repo_root, base, scope, commit=resolved
                )
                if commit_fingerprint is None:
                    print(
                        colored(
                            f"Error: could not fingerprint the checked scope at {resolved}: "
                            f"{fingerprint_err}",
                            Colors.RED,
                        ),
                        file=sys.stderr,
                    )
                    return 1
                if commit_fingerprint != diff:
                    print(
                        colored(
                            "Error: the checked worktree differs from the commit; "
                            "re-check the current tree or update the check-report.",
                            Colors.RED,
                        ),
                        file=sys.stderr,
                    )
                    return 1
                check_binding = {
                    "commit": resolved,
                    "base": base,
                    "scope": scope,
                    "diff": diff,
                    "report_sha256": hashlib.sha256(
                        _canonical_report_bytes(check_report.read_bytes())
                    ).hexdigest(),
                }
            else:
                print(
                    colored(
                        "Warning: commit object is missing; check binding cannot be verified.",
                        Colors.YELLOW,
                    ),
                    file=sys.stderr,
                )
        elif (
            (data.get("task_type") or "legacy") == "complex"
            and (report_meta.get("mode") or "").strip().lower() == "independent"
        ):
            print(
                colored(
                    "Error: complex independent check-report is not stamped; run "
                    "`task.py stamp-check` before set-commit.",
                    Colors.RED,
                ),
                file=sys.stderr,
            )
            return 1

    meta = data.get("meta")
    if not isinstance(meta, dict):
        meta = {}
    override_bound = False
    override = meta.get("check_override")
    if isinstance(override, dict):
        bound_override = strip_blank(override.get("commit"))
        if not bound_override:
            override["commit"] = resolved
            meta["check_override"] = override
            override_bound = True
        elif bound_override != resolved:
            print(
                colored(
                    "Error: existing check override is bound to a different commit; "
                    "re-authorize it for this commit.",
                    Colors.RED,
                ),
                file=sys.stderr,
            )
            return 1
    meta.pop("check_binding", None)
    if check_binding is not None:
        meta["check_binding"] = check_binding
    commits = meta.get("commits")
    if not isinstance(commits, list):
        commits = []
    if resolved not in commits:
        commits.append(resolved)
    meta["commits"] = commits
    meta["commit_set_at"] = datetime.now().isoformat(timespec="seconds")
    if object_present:
        meta.pop("commit_object_present", None)
    else:
        meta["commit_object_present"] = False
    data["commit"] = resolved
    data["meta"] = meta

    if not write_json(task_json, data):
        _report_write_failure(task_json)
        return 1

    append_state_event(
        target_dir,
        "commit_set",
        from_status=data.get("status"),
        to_status=data.get("status"),
        actor=data.get("assignee") or get_developer(repo_root),
        extra={
            "commit": resolved,
            "check_bound": check_binding is not None,
            "check_override_bound": override_bound,
        },
    )

    if getattr(args, "persist", False):
        rel = task_json.relative_to(repo_root).as_posix()
        paths = [rel]
        events_path = target_dir / ".state-events.jsonl"
        if events_path.is_file():
            paths.append(events_path.relative_to(repo_root).as_posix())
        ok, _, add_err = safe_git_add(paths, repo_root)
        if not ok:
            print(
                colored(f"Error: could not stage {', '.join(paths)}: {add_err}", Colors.RED),
                file=sys.stderr,
            )
            return 1
        rc, _, commit_err = run_git(
            [
                "commit",
                "--no-verify",
                "-m",
                f"chore(task): record commit {resolved[:7]}",
                "--",
                *paths,
            ],
            cwd=repo_root,
        )
        if rc != 0:
            if "nothing to commit" in commit_err.lower() or "no changes added" in commit_err.lower():
                print("✓ Commit already recorded; no bookkeeping commit needed")
            else:
                print(
                    colored(
                        "Warning: commit recorded in task.json but the bookkeeping "
                        f"commit failed: {commit_err.strip()}",
                        Colors.YELLOW,
                    ),
                    file=sys.stderr,
                )
                return 1

    print(colored(f"✓ Commit recorded: {resolved}", Colors.GREEN))
    return 0


def cmd_set_pr(args: argparse.Namespace) -> int:
    """Record the pull-request URL on the task."""
    url = strip_blank(getattr(args, "url", None))
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        print(colored("Error: PR URL must be an http(s) URL.", Colors.RED), file=sys.stderr)
        return 1

    loaded = _load_task_for_write(args)
    if loaded is None:
        return 1
    target_dir, task_json, data = loaded
    data["pr_url"] = url
    if not write_json(task_json, data):
        _report_write_failure(task_json)
        return 1
    append_state_event(
        target_dir,
        "pr_set",
        from_status=data.get("status"),
        to_status=data.get("status"),
        extra={"pr_url": url},
    )
    print(colored(f"✓ PR recorded: {url}", Colors.GREEN))
    return 0


def cmd_set_evidence(args: argparse.Namespace) -> int:
    """Record a frontend evidence reference (screenshot, preview, E2E run)."""
    artifact = strip_blank(getattr(args, "artifact", None))
    evidence_type = strip_blank(getattr(args, "type", None))
    if not artifact or evidence_type not in ("e2e", "visual", "manual"):
        print(
            colored("Error: --type e2e|visual|manual and --artifact are required.", Colors.RED),
            file=sys.stderr,
        )
        return 1

    loaded = _load_task_for_write(args)
    if loaded is None:
        return 1
    target_dir, task_json, data = loaded
    repo_root = get_repo_root()
    meta = data.get("meta")
    if not isinstance(meta, dict):
        meta = {}
    entries = meta.get("frontend_evidence")
    if not isinstance(entries, list):
        entries = []
    entry = {
        "type": evidence_type,
        "artifact": artifact,
        "at": datetime.now().isoformat(timespec="seconds"),
    }
    commit = strip_blank(getattr(args, "commit", None))
    if commit:
        rc, out, err = run_git(["rev-parse", "--verify", f"{commit}^{{commit}}"], cwd=repo_root)
        if rc != 0 or not out.strip():
            print(
                colored(f"Error: evidence commit not found: {commit}", Colors.RED),
                file=sys.stderr,
            )
            return 1
        commit = out.strip().splitlines()[0]
    confirmed_by = strip_blank(getattr(args, "confirmed_by", None))
    if commit:
        entry["commit"] = commit
    if confirmed_by:
        entry["confirmed_by"] = confirmed_by
    entries.append(entry)
    meta["frontend_evidence"] = entries
    meta["frontend_evidence_at"] = entry["at"]
    data["meta"] = meta
    if not write_json(task_json, data):
        _report_write_failure(task_json)
        return 1
    append_state_event(
        target_dir,
        "evidence_set",
        from_status=data.get("status"),
        to_status=data.get("status"),
        extra={"evidence": entry},
    )
    print(colored(f"✓ Frontend evidence recorded: {evidence_type} {artifact}", Colors.GREEN))
    return 0


def cmd_set_check_override(args: argparse.Namespace) -> int:
    """Record an explicit user authorization to skip the check artifact."""
    by = strip_blank(getattr(args, "by", None))
    reason = strip_blank(getattr(args, "reason", None))
    if not by or not reason:
        print(colored("Error: --by and --reason are required.", Colors.RED), file=sys.stderr)
        return 1

    loaded = _load_task_for_write(args)
    if loaded is None:
        return 1
    target_dir, task_json, data = loaded
    repo_root = get_repo_root()
    meta = data.get("meta") if isinstance(data.get("meta"), dict) else {}
    commit = strip_blank(getattr(args, "commit", None)) or strip_blank(data.get("commit"))
    if commit:
        rc, out, err = run_git(["rev-parse", "--verify", f"{commit}^{{commit}}"], cwd=repo_root)
        if rc != 0 or not out.strip():
            print(
                colored(f"Error: override commit not found: {commit}", Colors.RED),
                file=sys.stderr,
            )
            return 1
        commit = out.strip().splitlines()[0]
    override = {
        "by": by,
        "reason": reason,
        "commit": commit or None,
        "at": datetime.now().isoformat(timespec="seconds"),
    }
    meta["check_override"] = override
    data["meta"] = meta
    if not write_json(task_json, data):
        _report_write_failure(task_json)
        return 1
    append_state_event(
        target_dir,
        "check_override",
        from_status=data.get("status"),
        to_status=data.get("status"),
        reason=reason,
        extra={"override": override},
    )
    print(colored("✓ Check override recorded", Colors.GREEN))
    return 0


def _acceptance_checked(task_dir: Path) -> bool:
    prd = task_dir / "prd.md"
    if not prd.is_file():
        return False
    try:
        return any(
            line.lstrip().startswith("- [x]")
            for line in prd.read_text(encoding="utf-8").splitlines()
        )
    except OSError:
        return False


def _has_frontend_check_evidence(meta: dict, task_commit: str | None = None) -> bool:
    """Return True for a frontend evidence entry that can close the check gate.

    E2E evidence is objective enough to stand alone; visual/manual evidence
    needs an explicit owner confirmation so a screenshot alone cannot pass.
    Evidence must also point at the task commit; stale screenshots from an
    earlier revision cannot close the gate.
    """
    entries = meta.get("frontend_evidence")
    if not isinstance(entries, list) or not task_commit:
        return False
    for item in entries:
        if not isinstance(item, dict):
            continue
        if item.get("commit") != task_commit:
            continue
        evidence_type = item.get("type")
        if evidence_type == "e2e":
            return True
        if evidence_type in ("visual", "manual") and item.get("confirmed_by"):
            return True
    return False


def _read_report_front_matter(path: Path) -> dict[str, str]:
    """Read a small YAML-ish front-matter block without a YAML dependency."""
    try:
        text = path.read_text(encoding="utf-8")[:4096]
    except OSError:
        return {}
    text = text.lstrip(chr(0xFEFF))
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}
    result: dict[str, str] = {}
    for line in lines[1:]:
        if line.strip() == "---":
            break
        if ":" not in line:
            continue
        key, value = line.split(":", 1)
        key = key.strip().lower()
        if key:
            result[key] = value.strip().strip('"').strip("'")
    return result


def _parse_check_scope(raw: str) -> list[str]:
    """Normalize a comma/newline separated check scope into repo paths."""
    scope: list[str] = []
    for item in re.split(r"[,\n]", raw or ""):
        value = item.strip().replace("\\", "/")
        if not value:
            continue
        if value.startswith("/") or re.match(r"^[A-Za-z]:", value):
            raise ValueError(f"scope must be repo-relative: {value}")
        if ".." in Path(value).parts:
            raise ValueError(f"scope cannot contain '..': {value}")
        scope.append(value)
    return scope


def _scoped_fingerprint(
    repo_root: Path,
    base: str,
    scope: list[str],
    commit: str | None = None,
) -> tuple[str | None, str]:
    """Return a stable hash of the scoped files at a commit or in the worktree."""
    if commit:
        rc, out, err = run_git(["ls-tree", "-r", commit, "--", *scope], cwd=repo_root)
        if rc != 0:
            return None, err
        entries: list[str] = []
        for line in out.splitlines():
            if "\t" not in line:
                continue
            left, path = line.split("\t", 1)
            parts = left.split()
            if len(parts) >= 3 and parts[1] == "blob":
                entries.append(f"{parts[0]} {parts[2]}\t{path}")
    else:
        with tempfile.TemporaryDirectory(prefix="trellis-check-") as tmp:
            index = Path(tmp) / "index"
            env = {"GIT_INDEX_FILE": str(index)}
            rc, _, err = run_git(["read-tree", base], cwd=repo_root, env=env)
            if rc != 0:
                return None, err
            rc, _, err = run_git(["add", "-A", "--", *scope], cwd=repo_root, env=env)
            if rc != 0:
                return None, err
            rc, out, err = run_git(["ls-files", "-s", "--", *scope], cwd=repo_root, env=env)
            if rc != 0:
                return None, err
            entries = []
            for line in out.splitlines():
                if "\t" not in line:
                    continue
                left, path = line.split("\t", 1)
                parts = left.split()
                if len(parts) >= 3 and parts[2] == "0":
                    entries.append(f"{parts[0]} {parts[1]}\t{path}")

    digest = hashlib.sha256("\n".join(sorted(entries)).encode("utf-8")).hexdigest()
    return f"sha256:{digest}", ""


def _canonical_report_bytes(data: bytes) -> bytes:
    """Normalize report bytes the same way the desktop sync does."""
    stripped = data.removeprefix(b"\xef\xbb\xbf")
    try:
        text = stripped.decode("utf-8")
    except UnicodeDecodeError:
        return data
    return text.replace("\r\n", "\n").replace("\r", "\n").encode("utf-8")


def _update_report_front_matter(path: Path, updates: dict[str, str]) -> None:
    """Replace/add keys in a Markdown front-matter block, preserving the body."""
    text = path.read_text(encoding="utf-8").lstrip(chr(0xFEFF))
    lines = text.splitlines()
    if lines and lines[0].strip() == "---":
        end = next((i for i in range(1, len(lines)) if lines[i].strip() == "---"), None)
        if end is not None:
            front = lines[1:end]
            body = lines[end + 1 :]
        else:
            front = []
            body = lines
    else:
        front = []
        body = lines

    wanted = {key.lower(): value for key, value in updates.items()}
    rendered: list[str] = []
    seen: set[str] = set()
    for line in front:
        if ":" in line:
            key = line.split(":", 1)[0].strip().lower()
            if key in wanted:
                rendered.append(f"{key}: {wanted[key]}")
                seen.add(key)
                continue
        rendered.append(line)
    for key, value in updates.items():
        if key.lower() not in seen:
            rendered.append(f"{key.lower()}: {value}")

    body_text = "\n".join(body).lstrip("\n")
    path.write_text(
        "---\n" + "\n".join(rendered).rstrip() + "\n---\n" + body_text,
        encoding="utf-8",
        newline="\n",
    )


def cmd_stamp_check(args: argparse.Namespace) -> int:
    """Stamp a check report with the exact worktree slice it checked."""
    loaded = _load_task_for_write(args)
    if loaded is None:
        return 1
    target_dir, _task_json, data = loaded
    report = target_dir / "check-report.md"
    if not report.is_file():
        print(colored("Error: check-report.md does not exist.", Colors.RED), file=sys.stderr)
        return 1
    try:
        scope = _parse_check_scope(getattr(args, "scope", ""))
    except ValueError as exc:
        print(colored(f"Error: {exc}", Colors.RED), file=sys.stderr)
        return 1
    if not scope:
        print(colored("Error: --scope is required.", Colors.RED), file=sys.stderr)
        return 1

    repo_root = get_repo_root()
    base_arg = strip_blank(getattr(args, "base", None)) or "HEAD"
    rc, out, _ = run_git(["rev-parse", "--verify", f"{base_arg}^{{commit}}"], cwd=repo_root)
    if rc != 0 or not out.strip():
        print(colored(f"Error: base commit not found: {base_arg}", Colors.RED), file=sys.stderr)
        return 1
    base = out.strip().splitlines()[0]
    fingerprint, err = _scoped_fingerprint(repo_root, base, scope)
    if fingerprint is None:
        print(colored(f"Error: could not fingerprint scope: {err}", Colors.RED), file=sys.stderr)
        return 1

    _update_report_front_matter(
        report,
        {"base": base, "scope": ",".join(scope), "diff": fingerprint},
    )
    append_state_event(
        target_dir,
        "check_stamped",
        from_status=data.get("status"),
        to_status=data.get("status"),
        actor=data.get("assignee") or get_developer(repo_root),
        extra={"base": base, "scope": scope, "diff": fingerprint},
    )
    print(colored(f"✓ Check report stamped: {fingerprint}", Colors.GREEN))
    return 0


def _verify_check_report_provenance(
    task_dir: Path,
    data: dict,
    findings: list[dict],
    add,
) -> None:
    """Require complex check reports to say who checked and in which mode."""
    report = task_dir / "check-report.md"
    if not report.is_file():
        return
    meta = _read_report_front_matter(report)
    if not meta:
        add(
            "error",
            "check_report_provenance_missing",
            "check-report.md needs front matter: mode, agent, session",
        )
        return

    mode = (meta.get("mode") or "").strip().lower()
    agent = (meta.get("agent") or "").strip()
    session = (meta.get("session") or "").strip()
    if mode not in ("independent", "inline-self-check"):
        add(
            "error",
            "check_report_mode_invalid",
            "check-report.md mode must be 'independent' or 'inline-self-check'",
        )
    if not agent:
        add("error", "check_report_agent_missing", "check-report.md agent is required")
    if not session:
        add("error", "check_report_session_missing", "check-report.md session is required")
    elif mode == "independent" and agent.lower() in {"main-session", "main", "self"}:
        add(
            "error",
            "check_report_agent_invalid",
            "an independent check-report cannot be authored by the main session",
        )
    if mode == "inline-self-check" and not (
        isinstance(data.get("meta"), dict) and data["meta"].get("check_override")
    ):
        add(
            "error",
            "inline_check_unconfirmed",
            "inline-self-check needs meta.check_override (owner confirmation)",
        )

    bound = (meta.get("commit") or "").strip()
    if bound and data.get("commit") and bound != data.get("commit"):
        add(
            "error",
            "check_report_commit_stale",
            "check-report.md is bound to a different commit",
        )

    task_meta = data.get("meta") if isinstance(data.get("meta"), dict) else {}
    binding = task_meta.get("check_binding")
    if binding is not None and not isinstance(binding, dict):
        add("error", "check_binding_invalid", "meta.check_binding must be an object")
    elif isinstance(binding, dict):
        if binding.get("commit") != data.get("commit"):
            add(
                "error",
                "check_binding_stale",
                "meta.check_binding is bound to a different commit",
            )
        raw_report = report.read_bytes()
        report_sha = hashlib.sha256(_canonical_report_bytes(raw_report)).hexdigest()
        legacy_sha = hashlib.sha256(raw_report).hexdigest()
        if binding.get("report_sha256") not in {report_sha, legacy_sha}:
            add(
                "error",
                "check_report_changed_after_binding",
                "check-report.md changed after it was bound to the commit",
            )
    elif (
        mode == "independent"
        and (data.get("task_type") or "legacy") == "complex"
        and data.get("status") != "completed"
    ):
        add(
            "error",
            "check_report_unbound",
            "independent complex check-report is not bound to a commit; "
            "run `task.py stamp-check` before commit",
        )


def has_unresolved_degradation(events: list[dict]) -> bool:
    """Return True when the latest state_persist_degraded lacks a newer state_committed."""
    last_degraded = -1
    last_committed = -1
    for index, event in enumerate(events):
        name = event.get("event")
        if name == "state_persist_degraded":
            last_degraded = index
        elif name == "state_committed":
            last_committed = index
    return last_degraded > last_committed


def _is_task_type_pending(data: dict) -> bool:
    """Return True for new-flow tasks whose task_type has not been classified yet."""
    if data.get("task_type"):
        return False
    meta = data.get("meta")
    if isinstance(meta, dict) and bool(meta.get("task_type_pending")):
        return True
    return bool(strip_blank(data.get("work_type")))


def _verify_task(task_dir: Path, data: dict) -> list[dict]:
    """Return findings without mutating the task."""
    findings: list[dict] = []

    def add(level: str, code: str, message: str) -> None:
        findings.append({"level": level, "code": code, "message": message})

    status = data.get("status")
    task_type = data.get("task_type") or "legacy"
    meta = data.get("meta") if isinstance(data.get("meta"), dict) else {}

    intent = last_status_intent(task_dir)
    if intent == "in_progress" and status == "planning":
        add("error", "state_regressed", "event log says in_progress but task.json is planning")

    events = read_state_events(task_dir)
    if events and events[-1].get("event") == "state_commit_failed":
        add("error", "state_not_persisted", "the last state transition failed its bookkeeping commit")
    if has_unresolved_degradation(events):
        degraded_level = "error" if task_type == "complex" and not data.get("commit") else "warning"
        add(
            degraded_level,
            "state_persist_degraded",
            "start state was explicitly degraded; run `task.py start <task> --commit-state` "
            "to persist it",
        )

    if _is_task_type_pending(data):
        add(
            "error",
            "task_type_pending",
            "task_type is not set; classify it with `task.py set-task-type <task> simple|complex|research`",
        )

    if not data.get("commit"):
        if status in ("in_progress", "completed") and meta.get("commit"):
            add("error", "commit_in_meta_only", "commit is in meta.commit, not the top-level field")
        elif status in ("in_progress", "completed") and task_type != "research":
            level = "error" if task_type == "complex" else "warning"
            add(level, "commit_missing", "no top-level commit recorded")
    elif meta.get("commit_object_present") is False:
        add("warning", "commit_object_missing", "commit object was not present locally")

    reports = {
        "implementation": (task_dir / "implementation-report.md").is_file(),
        "check": (task_dir / "check-report.md").is_file(),
    }
    override = meta.get("check_override")
    if override and not isinstance(override, dict):
        add("error", "check_override_invalid", "meta.check_override must be an object")
    elif isinstance(override, dict):
        bound = override.get("commit")
        if bound and data.get("commit") and bound != data.get("commit"):
            add("error", "check_override_stale", "meta.check_override is bound to a different commit")
        if not override.get("by") or not override.get("reason"):
            add("error", "check_override_incomplete", "meta.check_override needs by and reason")

    frontend_check_ok = _has_frontend_check_evidence(meta, data.get("commit"))
    if task_type == "complex":
        if not reports["implementation"]:
            add(
                "error",
                "implementation_report_missing",
                "complex task needs implementation-report.md",
            )
        if not (reports["check"] or _acceptance_checked(task_dir) or override or frontend_check_ok):
            add(
                "error",
                "check_evidence_missing",
                "complex task needs check-report, a checked acceptance item, "
                "confirmed frontend evidence, or meta.check_override",
            )
        if reports["check"]:
            _verify_check_report_provenance(task_dir, data, findings, add)
    elif task_type == "simple":
        if not (
            data.get("commit")
            or reports["implementation"]
            or reports["check"]
            or _acceptance_checked(task_dir)
            or meta.get("frontend_evidence")
        ):
            add("error", "simple_evidence_missing", "simple task has no commit, report, acceptance, or frontend evidence")

    work_type = data.get("work_type")
    if work_type in ("frontend", "fullstack") and task_type == "complex":
        if not (reports["check"] or frontend_check_ok or meta.get("check_override")):
            add(
                "error",
                "frontend_evidence_missing",
                "complex frontend/fullstack task needs check-report, confirmed "
                "frontend evidence, or meta.check_override",
            )

    if work_type == "frontend" and meta.get("frontend_check_report_required"):
        if not reports["check"]:
            add("error", "frontend_check_report_missing", "frontend check-report is required")

    if not (task_dir / "task.json").is_file():
        add("error", "task_json_missing", "task.json does not exist")
    return findings


def cmd_verify(args: argparse.Namespace) -> int:
    """Check task evidence without changing it."""
    loaded = _load_task_for_write(args)
    if loaded is None:
        return 1
    target_dir, task_json, data = loaded

    if getattr(args, "authorize_no_evidence", False):
        by = strip_blank(getattr(args, "by", None))
        reason = strip_blank(getattr(args, "reason", None))
        if not by or not reason:
            print(
                colored("Error: --authorize-no-evidence needs --by and --reason.", Colors.RED),
                file=sys.stderr,
            )
            return 1
        meta = data.get("meta")
        if not isinstance(meta, dict):
            meta = {}
        override = {
            "by": by,
            "reason": reason,
            "commit": strip_blank(data.get("commit")) or None,
            "at": datetime.now().isoformat(timespec="seconds"),
        }
        meta["check_override"] = override
        data["meta"] = meta
        if not write_json(task_json, data):
            _report_write_failure(task_json)
            return 1
        append_state_event(
            target_dir,
            "check_override",
            from_status=data.get("status"),
            to_status=data.get("status"),
            reason=reason,
            extra={"override": override},
        )

    findings = _verify_task(target_dir, data)
    strict = getattr(args, "strict", False)
    if strict:
        for finding in findings:
            if finding["level"] == "warning":
                finding["level"] = "error"
    errors = [item for item in findings if item["level"] == "error"]
    warnings = [item for item in findings if item["level"] == "warning"]

    decision_codes = {"check_evidence_missing", "frontend_evidence_missing"}
    needs_user_decision = bool(
        errors
        and (data.get("task_type") or "legacy") == "complex"
        and all(item["code"] in decision_codes for item in errors)
    )

    if getattr(args, "json", False):
        print(
            json.dumps(
                {
                    "ok": not errors,
                    "needs_user_decision": needs_user_decision,
                    "errors": errors,
                    "warnings": warnings,
                },
                ensure_ascii=False,
                indent=2,
            )
        )
    else:
        for item in findings:
            color = Colors.RED if item["level"] == "error" else Colors.YELLOW
            print(colored(f"[{item['level']}] {item['code']}: {item['message']}", color))
        if needs_user_decision:
            print(
                colored(
                    "Need user decision: rerun with "
                    "`--authorize-no-evidence --by <name> --reason <why>` "
                    "if the missing check artifact is acceptable.",
                    Colors.YELLOW,
                )
            )
        if not findings:
            print(colored("✓ No findings", Colors.GREEN))

    if needs_user_decision:
        return 4
    if errors:
        return 1
    if warnings:
        return 2
    return 0


def cmd_doctor(args: argparse.Namespace) -> int:
    """Reconcile safe, unambiguous state inconsistencies."""
    loaded = _load_task_for_write(args)
    if loaded is None:
        return 1
    target_dir, task_json, data = loaded
    meta = data.get("meta") if isinstance(data.get("meta"), dict) else {}
    changes: list[str] = []

    intent = last_status_intent(target_dir)
    if intent == "in_progress" and data.get("status") == "planning":
        changes.append("status: planning → in_progress (last event says in_progress)")
        data["status"] = "in_progress"

    if not data.get("commit") and isinstance(meta.get("commit"), str) and meta["commit"].strip():
        changes.append(f"commit: meta.commit → top-level ({meta['commit'].strip()})")
        data["commit"] = meta["commit"].strip()

    if data.get("commit"):
        commits = meta.get("commits")
        if not isinstance(commits, list):
            commits = []
        if data["commit"] not in commits:
            changes.append("meta.commits: append top-level commit")
            commits.append(data["commit"])
        meta["commits"] = commits
        data["meta"] = meta

    if not changes:
        print(colored("✓ Nothing to repair", Colors.GREEN))
        return 0

    for change in changes:
        print(("would " if not getattr(args, "fix", False) else "") + change)

    if getattr(args, "fix", False):
        if not write_json(task_json, data):
            _report_write_failure(task_json)
            return 1
        append_state_event(
            target_dir,
            "doctor_repair",
            from_status=data.get("status"),
            to_status=data.get("status"),
            reason="; ".join(changes),
            extra={"changes": changes, "events": len(read_state_events(target_dir))},
        )
        print(colored("✓ Repairs written", Colors.GREEN))
    return 0
