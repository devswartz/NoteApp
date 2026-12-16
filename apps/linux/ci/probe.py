#!/usr/bin/env python3
"""Reads the app's probe file (NOTIVELO_PROBE: one JSON object per visible element, window pixels) for the CI driver.

  probe.py find <probe> <field> <regex>      prints "x y" (centre, window pixels) of the first element whose field matches; exit 1 if none
  probe.py has  <probe> <field> <regex>      exit 0 if an element matches
  probe.py dump <probe>                      a readable table (for the logs)
"""
import json, re, sys

def load(path):
    out = []
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line:
                    try: out.append(json.loads(line))
                    except ValueError: pass
    except OSError:
        pass
    return out

def match(items, field, rx):
    r = re.compile(rx)
    return [e for e in items if e.get(field) and r.search(str(e[field])) and e.get("w", 0) > 0]

def main():
    cmd, path = sys.argv[1], sys.argv[2]
    items = load(path)
    if cmd == "dump":
        for e in items:
            print(f'{e.get("type",""):28} id={e.get("id") or "":32} x={e["x"]:>5} y={e["y"]:>5} w={e["w"]:>5} h={e["h"]:>5} name={(e.get("name") or "")[:40]!r} text={(e.get("text") or "")[:50]!r} status={(e.get("status") or "")[:60]!r}')
        return 0
    found = match(items, sys.argv[3], sys.argv[4])
    if cmd == "has":
        return 0 if found else 1
    if cmd == "find":
        if not found: return 1
        e = found[0]
        print(int(e["x"] + e["w"] / 2), int(e["y"] + e["h"] / 2))
        return 0
    return 2

sys.exit(main())
