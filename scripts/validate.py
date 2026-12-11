#!/usr/bin/env python3
"""Validate a ui-map YAML/JSON file against schema/ui-map.schema.json.

Usage: python3 scripts/validate.py <ui-map.yaml>
Requires PyYAML. Uses jsonschema when installed; otherwise runs built-in checks.
See REQUIREMENTS.md section 3 (D-1 .. D-6).
"""
import json
import sys
from pathlib import Path

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from normalize import normalize  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
SCHEMA = ROOT / "schema" / "ui-map.schema.json"

NODE_KINDS = {"page", "component", "element"}
EDGE_TYPES = {"navigate", "contains", "extends", "triggers"}


def load(path):
    with open(path, encoding="utf-8") as f:
        return yaml.safe_load(f)


def _schema_errors(data):
    try:
        from jsonschema import Draft202012Validator
    except ImportError:
        return None
    schema = json.loads(SCHEMA.read_text(encoding="utf-8"))
    out = []
    for err in sorted(Draft202012Validator(schema).iter_errors(data), key=lambda e: list(e.path)):
        where = "/".join(str(p) for p in err.path) or "<root>"
        out.append(f"{where}: {err.message}")
    return out


def _builtin_errors(data):
    out = []
    if not isinstance(data, dict):
        return ["<root>: must be a mapping"]
    for key in ("version", "nodes", "edges"):
        if key not in data:
            out.append(f"<root>: missing '{key}'")
    for i, n in enumerate(data.get("nodes") or []):
        for key in ("id", "kind"):
            if key not in n:
                out.append(f"nodes/{i}: missing '{key}'")
        if n.get("kind") not in NODE_KINDS:
            out.append(f"nodes/{i}: kind '{n.get('kind')}' not in {sorted(NODE_KINDS)}")
        if n.get("kind") == "page" and ("selector" in n or "capture_on" in n):
            out.append(f"nodes/{i}: selector/capture_on are not allowed on page")
        if n.get("kind") == "component" and "url" in n:
            out.append(f"nodes/{i}: url is allowed on page only")
        if n.get("kind") in ("component", "element") and "name" not in n:
            out.append(f"nodes/{i}: {n.get('kind')} needs 'name' (D-12)")
        if n.get("kind") == "page" and "name" in n:
            out.append(f"nodes/{i}: name is allowed on component only")
    for i, e in enumerate(data.get("edges") or []):
        for key in ("from", "to", "type"):
            if key not in e:
                out.append(f"edges/{i}: missing '{key}'")
        if e.get("type") not in EDGE_TYPES:
            out.append(f"edges/{i}: type '{e.get('type')}' not in {sorted(EDGE_TYPES)}")
        if "via" in e and e.get("type") in ("contains", "extends"):
            out.append(f"edges/{i}: via is allowed on navigate/triggers only")
        if "to_state" in e and e.get("type") != "triggers":
            out.append(f"edges/{i}: to_state is allowed on triggers only")
    return out


def _reference_errors(data):
    out = []
    seen, states, kinds = set(), {}, {}
    for i, n in enumerate(data.get("nodes") or []):
        nid = n.get("id")
        if nid in seen:
            out.append(f"nodes/{i}: duplicate id '{nid}'")
        seen.add(nid)
        kinds[nid] = n.get("kind")
        sids = [s.get("id") for s in n.get("states") or []]
        if len(sids) != len(set(sids)):
            out.append(f"nodes/{i}: duplicate state id")
        states[nid] = set(sids)
    var_names = {v.get("name") for v in data.get("state_vars") or []}
    for i, n in enumerate(data.get("nodes") or []):
        for s in n.get("states") or []:
            for k in (s.get("set") or {}):
                if k not in var_names:
                    out.append(f"nodes/{i}: state '{s.get('id')}' sets '{k}', which is not in state_vars (D-20)")
    for i, n in enumerate(data.get("nodes") or []):
        if "capture_on" in n and kinds.get(n["capture_on"]) != "page":
            out.append(f"nodes/{i}: capture_on '{n['capture_on']}' is not a page id (D-6)")
    for i, e in enumerate(data.get("edges") or []):
        for key in ("from", "to"):
            if key in e and e[key] not in seen:
                out.append(f"edges/{i}: {key} '{e[key]}' is not a node id (D-6)")
        if "to_state" in e and e["to_state"] not in states.get(e.get("to"), set()):
            out.append(f"edges/{i}: to_state '{e['to_state']}' is not a state of '{e.get('to')}' (D-10)")
    return out


def validate(data):
    """Validate the authored (nested) document. Return (errors, warnings)."""
    warnings = []
    errors = _schema_errors(data)
    flat = normalize(data) if isinstance(data, dict) else data
    if errors is None:
        warnings.append("jsonschema not installed: ran built-in checks only")
        errors = _builtin_errors(flat)
    if isinstance(flat, dict):
        errors += _reference_errors(flat)
    return errors, warnings


def main(argv):
    if len(argv) != 2:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    errors, warnings = validate(load(argv[1]))
    for w in warnings:
        print(f"warning: {w}", file=sys.stderr)
    for e in errors:
        print(f"error: {e}", file=sys.stderr)
    if errors:
        return 1
    print(f"OK: {argv[1]}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
