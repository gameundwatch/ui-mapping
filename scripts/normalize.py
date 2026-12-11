#!/usr/bin/env python3
"""Flatten a ui-map document into nodes + edges without changing its structure (D-14).

Nested `children` become ordered `contains` edges in source order. A child entry
`{ref: <id>}` reuses a node defined elsewhere (shared component). Nodes without an
id get `<parent id>/<slug of name>`.

Usage: python3 scripts/normalize.py <ui-map.yaml>   (prints JSON)
"""
import json
import re
import sys

import yaml


def _slug(name):
    s = re.sub(r"[^A-Za-z0-9_.:-]+", "-", str(name)).strip("-")
    return s or "node"


def normalize(data):
    nodes, edges, seen = [], [], set()

    def visit(entry, parent_id):
        if "ref" in entry:
            edge = {"from": parent_id, "to": entry["ref"], "type": "contains"}
            for k in ("when", "each"):
                if k in entry:
                    edge[k] = entry[k]
            edges.append(edge)
            return
        node = {k: v for k, v in entry.items() if k != "children"}
        if "id" not in node:
            base = f"{parent_id}/{_slug(node.get('name', 'node'))}" if parent_id else _slug(node.get("name", "node"))
            nid, i = base, 2
            while nid in seen:
                nid, i = f"{base}~{i}", i + 1
            node["id"] = nid
        node.setdefault("kind", "element" if parent_id else "component")
        seen.add(node["id"])
        nodes.append(node)
        if parent_id:
            edges.append({"from": parent_id, "to": node["id"], "type": "contains"})
        for child in entry.get("children") or []:
            visit(child, node["id"])

    for n in data.get("nodes") or []:
        visit(n, None)
    out = dict(data)
    out["nodes"] = nodes
    out["edges"] = edges + list(data.get("edges") or [])
    return out


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print(__doc__.strip(), file=sys.stderr)
        sys.exit(2)
    with open(sys.argv[1], encoding="utf-8") as f:
        print(json.dumps(normalize(yaml.safe_load(f)), ensure_ascii=False))
