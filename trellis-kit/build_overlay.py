#!/usr/bin/env python3
"""Regenerate `overlay/` from the trellis-board source tree.

Run this after changing any managed workflow/skill/agent/script file, then
commit `trellis-kit/overlay` so the kit remains self-contained when bundled
with the desktop client.
"""

from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

KIT_ROOT = Path(__file__).resolve().parent
DEFAULT_SOURCE = KIT_ROOT.parent


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", default=str(DEFAULT_SOURCE), help="trellis-board repository root")
    args = parser.parse_args()

    source = Path(args.source).resolve()
    manifest = json.loads((KIT_ROOT / "manifest.json").read_text(encoding="utf-8"))
    overlay = KIT_ROOT / "overlay"
    copied = 0
    preserved = 0
    for component in manifest.get("components", []):
        rel_source = component.get("source")
        if not rel_source:
            continue
        src = source / rel_source
        dst = overlay / rel_source
        is_platform_dir = rel_source.startswith((".claude/", ".codex/", ".opencode/", ".agents/"))
        if component.get("directory"):
            if not src.is_dir():
                if is_platform_dir and dst.is_dir():
                    preserved += sum(1 for path in dst.rglob("*") if path.is_file())
                    continue
                raise SystemExit(f"missing source directory: {src}")
            shutil.copytree(src, dst, dirs_exist_ok=True)
            copied += sum(1 for path in src.rglob("*") if path.is_file())
            continue
        if not src.is_file():
            if is_platform_dir and dst.is_file():
                preserved += 1
                continue
            raise SystemExit(f"missing source: {src}")
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)
        copied += 1
    print(f"overlay: {copied} files synced, {preserved} preserved from {source}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
