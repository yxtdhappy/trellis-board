#!/usr/bin/env python3
"""Apply the trellis-kit overlay to a Trellis project.

This is intentionally conservative: it copies only manifest-listed files, never
creates tasks/workspace/runtime directories, and never deletes anything. Run
with --dry-run first.

The default source is the self-contained `overlay/` directory, so the kit works
when bundled with the desktop client without the board source tree.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from pathlib import Path

KIT_ROOT = Path(__file__).resolve().parent
DEFAULT_SOURCE = KIT_ROOT / "overlay"
SNIPPET_PATH = KIT_ROOT / "snippets" / "agents-workflow-rules.md"
BOARD_BLOCK_START = "<!-- TRELLIS-BOARD:START -->"
BOARD_BLOCK_END = "<!-- TRELLIS-BOARD:END -->"
WORKFLOW_RULES_HEADING = "## Trellis Workflow 优先规则"
PYTHON_CMD_PLACEHOLDER = "{{PYTHON_CMD}}"
LEGACY_ANTIGRAVITY_WORKFLOWS = ("start.md", "continue.md", "finish-work.md")
LEGACY_ANTIGRAVITY_SKILLS = (
    "trellis-before-dev",
    "trellis-brainstorm",
    "trellis-break-loop",
    "trellis-check",
    "trellis-update-spec",
    "trellis-channel",
    "trellis-meta",
    "trellis-session-insight",
    "trellis-spec-bootstrap",
    "trellis-start",
    "trellis-continue",
    "trellis-finish-work",
    "trellis-task-state",
    "trellis-api-e2e",
)


def resolve_python_command() -> str:
    """Resolve the python command written into rendered hooks.json."""
    env_python = os.environ.get("TRELLIS_PYTHON", "").strip()
    if env_python:
        if any(ch.isspace() for ch in env_python) and not (
            env_python.startswith('"') and env_python.endswith('"')
        ):
            return f'"{env_python}"'
        return env_python
    return "python" if os.name == "nt" else "python3"


def _replace_python_cmd(value: object, python_cmd: str) -> object:
    if isinstance(value, str):
        return value.replace(PYTHON_CMD_PLACEHOLDER, python_cmd)
    if isinstance(value, list):
        return [_replace_python_cmd(item, python_cmd) for item in value]
    if isinstance(value, dict):
        return {k: _replace_python_cmd(v, python_cmd) for k, v in value.items()}
    return value


def render_json_python_cmd(raw_bytes: bytes, python_cmd: str) -> bytes:
    """Render {{PYTHON_CMD}} placeholders inside JSON strings safely."""
    data = json.loads(raw_bytes.decode("utf-8"))
    rendered = _replace_python_cmd(data, python_cmd)
    return (json.dumps(rendered, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def _is_within_dir(candidate: Path, base: Path) -> bool:
    try:
        candidate.resolve().relative_to(base.resolve())
        return True
    except (OSError, ValueError):
        return False


def migrate_legacy_antigravity_skills(
    target: Path,
    *,
    dry_run: bool,
    skip_destinations: set[Path] | None = None,
) -> tuple[int, int]:
    """Copy known upstream `.agent/skills/trellis-*` files into `.agents/skills/`
    without overwriting existing files so Board overrides stay authoritative."""
    legacy_agent_dir = target / ".agent"
    if not legacy_agent_dir.is_dir() or legacy_agent_dir.is_symlink():
        return 0, 0
    if not _is_within_dir(legacy_agent_dir, target):
        return 0, 0
    legacy_skills_root = legacy_agent_dir / "skills"
    if not legacy_skills_root.is_dir() or legacy_skills_root.is_symlink():
        return 0, 0
    if not _is_within_dir(legacy_skills_root, target):
        return 0, 0
    copied = 0
    skipped = 0
    dest_root = target / ".agents" / "skills"
    for skill_name in LEGACY_ANTIGRAVITY_SKILLS:
        src_dir = legacy_skills_root / skill_name
        if not src_dir.is_dir() or src_dir.is_symlink():
            continue
        if not _is_within_dir(src_dir, target):
            continue
        for src_file in sorted(p for p in src_dir.rglob("*") if p.is_file() and not p.is_symlink()):
            if not _is_within_dir(src_file, target):
                continue
            rel = src_file.relative_to(src_dir)
            dst_file = dest_root / skill_name / rel
            if (skip_destinations and dst_file in skip_destinations) or dst_file.exists():
                skipped += 1
                continue
            print(f"{'would migrate' if dry_run else 'migrate'}: {src_file} -> {dst_file}")
            if not dry_run:
                dst_file.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src_file, dst_file)
            copied += 1
    return copied, skipped


def _remove_template_hash_entries(target: Path, removed_rel_paths: set[str], *, dry_run: bool) -> None:
    if not removed_rel_paths:
        return
    manifest_path = target / ".trellis" / ".template-hashes.json"
    if not manifest_path.is_file():
        return
    try:
        raw = manifest_path.read_text(encoding="utf-8")
        data = json.loads(raw)
    except (OSError, json.JSONDecodeError) as exc:
        print(f"warning: cannot read {manifest_path}: {exc}", file=sys.stderr)
        return
    if not isinstance(data, dict) or not isinstance(data.get("hashes"), dict):
        return
    hashes: dict = data["hashes"]
    stale_keys = [
        key
        for key in hashes
        if key.replace("\\", "/") in removed_rel_paths
    ]
    if not stale_keys:
        return
    if dry_run:
        print(f"would prune {len(stale_keys)} hash(es) from {manifest_path}")
        return
    for key in stale_keys:
        hashes.pop(key, None)
    rendered = json.dumps(data, indent=2, ensure_ascii=False)
    if raw.endswith("\n"):
        rendered += "\n"
    try:
        manifest_path.write_text(rendered, encoding="utf-8", newline="\n")
    except OSError as exc:
        print(f"warning: cannot update {manifest_path}: {exc}", file=sys.stderr)


def cleanup_legacy_antigravity_files(
    target: Path,
    *,
    dry_run: bool,
) -> None:
    """Remove only known Trellis-managed AGY 1.0 files under `.agent/` and prune empty dirs."""
    legacy_agent_dir = target / ".agent"
    if not legacy_agent_dir.is_dir() or legacy_agent_dir.is_symlink():
        return
    if not _is_within_dir(legacy_agent_dir, target):
        return

    removed_rel_paths: set[str] = set()

    workflows_root = legacy_agent_dir / "workflows"
    if (
        workflows_root.is_dir()
        and not workflows_root.is_symlink()
        and _is_within_dir(workflows_root, target)
    ):
        for filename in LEGACY_ANTIGRAVITY_WORKFLOWS:
            wf_path = workflows_root / filename
            if not wf_path.is_file() or wf_path.is_symlink():
                continue
            if not _is_within_dir(wf_path, target):
                continue
            print(f"{'would remove' if dry_run else 'remove'}: {wf_path}")
            removed_rel_paths.add(f".agent/workflows/{filename}")
            if not dry_run:
                wf_path.unlink()

    skills_root = legacy_agent_dir / "skills"
    if (
        skills_root.is_dir()
        and not skills_root.is_symlink()
        and _is_within_dir(skills_root, target)
    ):
        for skill_name in LEGACY_ANTIGRAVITY_SKILLS:
            skill_dir = skills_root / skill_name
            if not skill_dir.is_dir() or skill_dir.is_symlink():
                continue
            if not _is_within_dir(skill_dir, target):
                continue
            for file_path in skill_dir.rglob("*"):
                if file_path.is_file() and not file_path.is_symlink():
                    removed_rel_paths.add(
                        file_path.relative_to(target).as_posix()
                    )
            print(f"{'would remove' if dry_run else 'remove'}: {skill_dir}")
            if not dry_run:
                shutil.rmtree(skill_dir)

    for rel_dir in (".agent/workflows", ".agent/skills", ".agent"):
        directory = target / rel_dir
        if (
            not directory.is_dir()
            or directory.is_symlink()
            or not _is_within_dir(directory, target)
        ):
            continue
        try:
            is_empty = not any(directory.iterdir())
        except OSError:
            continue
        if is_empty:
            print(f"{'would prune' if dry_run else 'prune'}: {directory}")
            if not dry_run:
                directory.rmdir()

    _remove_template_hash_entries(target, removed_rel_paths, dry_run=dry_run)


def sync_agents_workflow_rules(
    target: Path,
    snippet_path: Path,
    *,
    agent_only: bool,
    dry_run: bool,
    force: bool,
) -> tuple[int, int, int]:
    """Ensure target/AGENTS.md carries the managed TRELLIS-BOARD workflow rules block."""
    agents_path = target / "AGENTS.md"
    if agent_only and not agents_path.exists():
        return 0, 0, 0
    if not snippet_path.is_file():
        print(f"missing snippet: {snippet_path}", file=sys.stderr)
        return 0, 0, 1

    block = snippet_path.read_text(encoding="utf-8").replace("\r\n", "\n").strip()
    if not (block.startswith(BOARD_BLOCK_START) and block.endswith(BOARD_BLOCK_END)):
        print(f"invalid snippet markers: {snippet_path}", file=sys.stderr)
        return 0, 0, 1

    if not agents_path.exists():
        print(f"{'would write' if dry_run else 'write'}: {agents_path}")
        if not dry_run:
            with agents_path.open("w", encoding="utf-8", newline="\n") as handle:
                handle.write(block + "\n")
        return 1, 0, 0

    raw = agents_path.read_text(encoding="utf-8")
    newline = "\r\n" if "\r\n" in raw else "\n"
    existing = raw.replace("\r\n", "\n")

    start_idx = existing.find(BOARD_BLOCK_START)
    end_idx = existing.find(BOARD_BLOCK_END, start_idx) if start_idx != -1 else -1
    if start_idx != -1 and end_idx != -1:
        current_block = existing[start_idx : end_idx + len(BOARD_BLOCK_END)]
        if current_block == block:
            return 0, 1, 0
        if not force:
            print(f"conflict: {agents_path} differs; re-run with --force", file=sys.stderr)
            return 0, 0, 1
        updated = existing[:start_idx] + block + existing[end_idx + len(BOARD_BLOCK_END) :]
        if not updated.endswith("\n"):
            updated += "\n"
    elif BOARD_BLOCK_START in existing or BOARD_BLOCK_END in existing:
        print(f"malformed TRELLIS-BOARD markers in {agents_path}", file=sys.stderr)
        return 0, 0, 1
    else:
        if any(line.strip() == WORKFLOW_RULES_HEADING for line in existing.splitlines()):
            return 0, 1, 0
        trimmed = existing.rstrip()
        updated = f"{trimmed}\n\n{block}\n" if trimmed else f"{block}\n"

    print(f"{'would update' if dry_run else 'update'}: {agents_path}")
    if not dry_run:
        rendered = updated.replace("\n", newline)
        with agents_path.open("w", encoding="utf-8", newline="") as handle:
            handle.write(rendered)
    return 1, 0, 0


def load_json(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise SystemExit(f"cannot read {path}: {exc}") from exc
    if not isinstance(data, dict):
        raise SystemExit(f"{path}: expected a JSON object")
    return data


def feature_components(manifest: dict) -> dict[str, dict]:
    return {
        component["id"]: component
        for component in manifest.get("components", [])
        if component.get("kind") == "feature" and isinstance(component.get("id"), str)
    }


def validate_feature_requests(requested: list[str], features: dict[str, dict]) -> int:
    if not requested:
        return 0
    missing = [feature_id for feature_id in requested if feature_id not in features]
    if missing:
        available = ", ".join(sorted(features)) or "(none)"
        print(
            f"unknown feature(s): {', '.join(missing)}; available: {available}",
            file=sys.stderr,
        )
        return 1
    for feature_id in requested:
        descriptor = features[feature_id].get("descriptor")
        if not isinstance(descriptor, str) or not descriptor:
            print(f"feature {feature_id}: missing descriptor", file=sys.stderr)
            return 1
        descriptor_path = (KIT_ROOT / descriptor).resolve()
        try:
            descriptor_path.relative_to(KIT_ROOT)
        except ValueError:
            print(f"feature {feature_id}: descriptor escapes kit root", file=sys.stderr)
            return 1
        if not descriptor_path.is_file():
            print(f"feature {feature_id}: missing descriptor {descriptor_path}", file=sys.stderr)
            return 1
        data = load_json(descriptor_path)
        if data.get("id") != feature_id:
            print(f"feature {feature_id}: descriptor id mismatch", file=sys.stderr)
            return 1
    return 0


def load_existing_features(marker: Path) -> list[str]:
    if not marker.is_file():
        return []
    try:
        data = json.loads(marker.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"warning: cannot read {marker}: {exc}", file=sys.stderr)
        return []
    if not isinstance(data, dict):
        return []
    values = data.get("features")
    if not isinstance(values, list):
        return []
    return [value for value in values if isinstance(value, str) and value]


def selected_platforms(registry: dict, requested: list[str]) -> list[str]:
    available = registry.get("platforms", {})
    if not requested:
        return []
    missing = [name for name in requested if name not in available]
    if missing:
        raise SystemExit(f"unknown platform(s): {', '.join(missing)}")
    return requested


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True, help="Target repository root")
    parser.add_argument("--source", default=str(DEFAULT_SOURCE), help="Overlay source root")
    parser.add_argument("--platform", action="append", default=[], help="Platform id (repeatable)")
    parser.add_argument("--agent-only", action="store_true", help="Install agent assets only; never create task dirs")
    parser.add_argument("--dry-run", action="store_true", help="Print actions without writing")
    parser.add_argument("--force", action="store_true", help="Overwrite existing files")
    parser.add_argument(
        "--feature",
        action="append",
        default=[],
        help="Enable an optional feature (repeatable); features are recorded, not copied",
    )
    args = parser.parse_args()

    source = Path(args.source).resolve()
    target = Path(args.target).resolve()
    manifest = load_json(KIT_ROOT / "manifest.json")
    features = feature_components(manifest)
    if args.agent_only and args.feature:
        print("--feature cannot be used with --agent-only", file=sys.stderr)
        return 1
    rc = validate_feature_requests(args.feature, features)
    if rc:
        return rc
    if args.dry_run:
        for feature_id in args.feature:
            print(f"feature: {feature_id} -> {features[feature_id]['descriptor']}")
    registry = load_json(KIT_ROOT / manifest.get("platformsFile", "platforms/registry.json"))
    platforms = selected_platforms(registry, args.platform)
    platform_configs = registry.get("platforms", {})

    forbidden = [target / rel for rel in manifest.get("agentOnly", {}).get("forbiddenPaths", [])]
    if args.agent_only:
        for path in forbidden:
            if path.exists():
                print(f"note: agent-only leaves existing {path} untouched", file=sys.stderr)

    copied = skipped = 0
    written: set[Path] = set()

    def copy_file(src: Path, dst: Path, *, render_python_cmd: bool = False) -> int:
        nonlocal copied, skipped
        if dst in written:
            return 0
        if not src.is_file():
            print(f"missing source: {src}", file=sys.stderr)
            return 1
        if render_python_cmd:
            try:
                desired = render_json_python_cmd(src.read_bytes(), resolve_python_command())
            except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
                print(f"render failed: {src}: {exc}", file=sys.stderr)
                return 1
            if dst.exists() and not args.force and dst.read_bytes() == desired:
                skipped += 1
                written.add(dst)
                return 0
            if dst.exists() and not args.force:
                print(f"conflict: {dst} differs; re-run with --force", file=sys.stderr)
                return 1
            print(f"{'would copy' if args.dry_run else 'copy'}: {src} -> {dst}")
            if not args.dry_run:
                dst.parent.mkdir(parents=True, exist_ok=True)
                try:
                    dst.write_bytes(desired)
                except OSError as exc:
                    print(f"copy failed: {src} -> {dst}: {exc}", file=sys.stderr)
                    return 1
            copied += 1
            written.add(dst)
            return 0
        if dst.exists() and not args.force and dst.read_bytes() == src.read_bytes():
            skipped += 1
            written.add(dst)
            return 0
        if dst.exists() and not args.force:
            print(f"conflict: {dst} differs; re-run with --force", file=sys.stderr)
            return 1
        print(f"{'would copy' if args.dry_run else 'copy'}: {src} -> {dst}")
        if not args.dry_run:
            dst.parent.mkdir(parents=True, exist_ok=True)
            try:
                shutil.copy2(src, dst)
            except OSError as exc:
                print(f"copy failed: {src} -> {dst}: {exc}", file=sys.stderr)
                return 1
        copied += 1
        written.add(dst)
        return 0

    def copy_tree(src_dir: Path, dst_dir: Path) -> int:
        if not src_dir.is_dir():
            print(f"missing source directory: {src_dir}", file=sys.stderr)
            return 1
        for src in sorted(p for p in src_dir.rglob("*") if p.is_file()):
            rc = copy_file(src, dst_dir / src.relative_to(src_dir))
            if rc:
                return rc
        return 0

    migrate_antigravity = "antigravity" in platforms
    shared_skills = any(
        platform_configs.get(platform_id, {}).get("sharedSkills") == ".agents/skills"
        for platform_id in platforms
    )

    for component in manifest.get("components", []):
        kind = component.get("kind", "core")
        if kind == "feature":
            continue
        required_platform = component.get("platform")
        if required_platform and required_platform not in platforms:
            continue
        if platforms and not shared_skills and component.get("target", "").startswith(".agents/skills/"):
            continue
        if args.agent_only and kind not in ("core", "agent", "platform", "skill"):
            continue
        if component.get("directory"):
            rc = copy_tree(source / component["source"], target / component["target"])
        else:
            rc = copy_file(
                source / component["source"],
                target / component["target"],
                render_python_cmd=bool(component.get("renderPythonCmd")),
            )
        if rc:
            return rc

    # Every selected platform that does not share `.agents/skills` gets its own
    # skill copies, even when another selected platform does share them.
    if platforms:
        skill_sources = [
            c for c in manifest.get("components", [])
            if c.get("source", "").endswith("/SKILL.md")
            and not c.get("platform")
        ]
        directory_skills = [
            c for c in manifest.get("components", [])
            if c.get("directory") and c.get("kind") == "skill" and not c.get("platform")
        ]
        for platform_id in platforms:
            config = platform_configs[platform_id]
            if config.get("sharedSkills") == ".agents/skills":
                continue
            skill_root = config.get("paths", {}).get("skills")
            if not skill_root:
                print(
                    f"skip platform {platform_id}: registry has no paths.skills",
                    file=sys.stderr,
                )
                continue
            for component in skill_sources:
                name = component["source"].split("/")[-2]
                rc = copy_file(source / component["source"], target / skill_root / name / "SKILL.md")
                if rc:
                    return rc
            for component in directory_skills:
                name = Path(component["source"]).name
                rc = copy_tree(source / component["source"], target / skill_root / name)
                if rc:
                    return rc

    if migrate_antigravity:
        migrated_copied, migrated_skipped = migrate_legacy_antigravity_skills(
            target,
            dry_run=args.dry_run,
            skip_destinations=written,
        )
        copied += migrated_copied
        skipped += migrated_skipped
        cleanup_legacy_antigravity_files(target, dry_run=args.dry_run)

    delta_copied, delta_skipped, rc = sync_agents_workflow_rules(
        target,
        SNIPPET_PATH,
        agent_only=args.agent_only,
        dry_run=args.dry_run,
        force=args.force,
    )
    if rc:
        return rc
    copied += delta_copied
    skipped += delta_skipped

    if not args.dry_run:
        marker = target / ".trellis" / ".kit-version"
        existing_features = load_existing_features(marker)
        enabled_features = sorted({*existing_features, *args.feature})
        marker.parent.mkdir(parents=True, exist_ok=True)
        with marker.open("w", encoding="utf-8", newline="\n") as handle:
            handle.write(
                json.dumps(
                    {
                        "version": manifest.get("version"),
                        "platforms": platforms,
                        "agentOnly": args.agent_only,
                        "features": enabled_features,
                    },
                    ensure_ascii=False,
                    indent=2,
                )
                + "\n"
            )

    print(f"done: {copied} copied, {skipped} unchanged")
    return 0


if __name__ == "__main__":
    sys.exit(main())
