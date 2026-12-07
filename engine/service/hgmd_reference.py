"""Resolve the administrator-selected GXDB workbook without importing the engine."""
from __future__ import annotations
import os
from pathlib import Path
from typing import Mapping

RELEASES = {"2025.4": "HGMD_2025_V4_hg38.xltx", "2026.2": "HGMD_2026_V2_hg38.xltx"}

def resolve_hgmd_path(data_root: str, env: Mapping[str, str] | None = None) -> str:
    env = os.environ if env is None else env
    root = Path(data_root).expanduser()
    directory = Path(env.get("VC_HGMD_DIR", "").strip() or root / "reference" / "hgmd").expanduser()
    try:
        selected = (root / "hgmd-source").read_text(encoding="utf-8").strip()
    except FileNotFoundError:
        return str(Path(env.get("VC_HGMD_PATH", "").strip() or directory / RELEASES["2025.4"]).expanduser())
    if selected not in RELEASES:
        raise ValueError("Invalid saved GXDB version; classification paused.")
    target = directory / RELEASES[selected]
    if not target.is_file() or target.stat().st_size <= 0:
        raise FileNotFoundError(f"Selected GXDB {selected} workbook is not installed.")
    return str(target)

def hgmd_identity(file: str) -> tuple[str, int | None, int | None]:
    target = Path(file).expanduser()
    try:
        stat = target.stat()
        return str(target), stat.st_mtime_ns, stat.st_size
    except FileNotFoundError:
        return str(target), None, None
