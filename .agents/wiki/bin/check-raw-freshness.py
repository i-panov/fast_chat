#!/usr/bin/env python3
"""Report raw/ snapshots that no longer match their source files.

`raw/` is immutable: every wiki citation points at a snapshot and its line
numbers. A snapshot drifts silently when the source file changes, which makes
the citations plausible but wrong. This script compares each snapshot with the
path recorded in `config/raw-sources.json` and prints a report.

Report only by default (exit 0). Pass --strict to exit 1 when a snapshot is
stale or a source is missing, for an optional CI job.

Usage:
    python3 bin/check-raw-freshness.py [--strict]
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "raw"
MANIFEST = ROOT / "config" / "raw-sources.json"
# Snapshots whose live source was retired. They stay in raw/ because pages cite
# them and line numbers must not move, but there is nothing left to compare them
# with, so they are neither fresh nor unlisted.
RETIRED = ROOT / "config" / "raw-retired.json"


def load_manifest():
    if not MANIFEST.exists():
        print(f"error: manifest not found: {MANIFEST}", file=sys.stderr)
        return None
    try:
        data = json.loads(MANIFEST.read_text(encoding="utf-8"))
    except json.JSONDecodeError as err:
        print(f"error: manifest is not valid JSON: {err}", file=sys.stderr)
        return None
    if not isinstance(data, dict):
        print("error: manifest must be a JSON object of snapshot -> source", file=sys.stderr)
        return None
    return data


def main(argv):
    manifest = load_manifest()
    if manifest is None:
        return 2

    repo = ROOT.parent.parent
    ok, stale, missing = [], [], []

    for snapshot, source in sorted(manifest.items()):
        snap_path = RAW / snapshot
        src_path = repo / source
        if not snap_path.exists():
            missing.append(f"{snapshot}  (snapshot missing)")
            continue
        if not src_path.exists():
            missing.append(f"{snapshot} -> {source}  (source missing)")
            continue
        if snap_path.read_bytes() == src_path.read_bytes():
            ok.append(snapshot)
        else:
            stale.append(f"{snapshot} -> {source}")

    retired = set()
    if RETIRED.exists():
        try:
            retired = set(json.loads(RETIRED.read_text(encoding="utf-8")))
        except json.JSONDecodeError as err:
            print(f"error: retired manifest is not valid JSON: {err}", file=sys.stderr)
            return 2

    known = set(manifest) | retired
    unlisted = sorted(
        p.name for p in RAW.iterdir()
        if p.is_file() and not p.name.startswith(".") and p.name not in known
    )

    print(
        f"raw freshness: {len(ok)} ok, {len(stale)} stale, "
        f"{len(missing)} missing, {len(retired)} retired"
    )
    for line in stale:
        print(f"  STALE   {line}")
    for line in missing:
        print(f"  MISSING {line}")
    for name in unlisted:
        print(f"  UNLISTED {name}  (not in config/raw-sources.json)")

    if stale or missing:
        print("\nRe-snapshot a changed file under a new date and update the citing pages,")
        print("or re-run wiki-ingest for the file. See SCHEMA.md, Raw freshness.")

    if "--strict" in argv and (stale or missing):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
