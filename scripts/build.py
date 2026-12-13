#!/usr/bin/env python3
"""Build a self-contained ui-map HTML (P-5) from a ui-map YAML/JSON file.

Usage: python3 scripts/build.py <ui-map.yaml> [-c capture.cache.json] [-o out.html]
Default capture: <input stem>.capture.cache.json next to the input, when it exists (P-7).
Default output: the input path with its extension replaced by .html.
"""
import argparse
import html
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from normalize import normalize  # noqa: E402
from validate import load, validate  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
TEMPLATE = ROOT / "template" / "ui-map.template.html"


def capture_errors(data, capture):
    """Minimal checks that the capture belongs to this map."""
    out = []
    if capture.get("version") != data.get("version"):
        out.append(f"capture version {capture.get('version')} != map version {data.get('version')}")
    ids = {n["id"]: n for n in data.get("nodes") or []}
    for nid, states in (capture.get("nodes") or {}).items():
        if nid not in ids:
            out.append(f"capture node '{nid}' is not in the map (re-run capture)")
            continue
        known = {s["id"] for s in ids[nid].get("states") or []} | {"default"}
        for sid in states:
            owner, _, sub = sid.partition("#")  # R-19: states propagated from a descendant
            if sid not in known and not (sub and any(s["id"] == sub for s in (ids.get(owner) or {}).get("states") or [])):
                out.append(f"capture state '{nid}#{sid}' is not in the map (re-run capture)")
    return out


def render(data, template):
    payload = json.dumps(data, ensure_ascii=False).replace("<", "\\u003c")
    title = f"{data.get('name') or 'ui-map'} UI map"
    page = template.replace("__UI_MAP_TITLE__", html.escape(title))
    return page.replace("__UI_MAP_DATA__", payload)


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("src")
    ap.add_argument("-c", "--capture")
    ap.add_argument("-o", "--out")
    args = ap.parse_args()

    data = load(args.src)
    errors, warnings = validate(data)
    for w in warnings:
        print(f"warning: {w}", file=sys.stderr)
    if errors:
        for e in errors:
            print(f"error: {e}", file=sys.stderr)
        return 1
    data = normalize(data)  # D-14: nested children -> ordered contains edges

    cap_path = Path(args.capture) if args.capture else Path(re.sub(r"\.(ya?ml|json)$", "", args.src) + ".capture.cache.json")
    if cap_path.exists():
        capture = json.loads(cap_path.read_text(encoding="utf-8"))
        problems = capture_errors(data, capture)
        if problems:
            for p in problems:
                print(f"error: {p}", file=sys.stderr)
            return 1
        data = dict(data, capture=capture)
        print(f"capture: {cap_path}")
    elif args.capture:
        print(f"error: capture not found: {cap_path}", file=sys.stderr)
        return 1
    else:
        print("warning: no capture file; nodes are drawn as not captured (R-9)", file=sys.stderr)

    out = Path(args.out) if args.out else Path(args.src).with_suffix(".html")
    out.write_text(render(data, TEMPLATE.read_text(encoding="utf-8")), encoding="utf-8")
    print(f"built: {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
