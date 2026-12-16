#!/usr/bin/env python3
"""Reads the app's probe file (NOTIVELO_PROBE: one JSON object per visible element, window pixels) for the CI driver.

  probe.py find <probe> <field> <regex>      prints "x y" (centre, window pixels) of the first element whose field matches; exit 1 if none
  probe.py has  <probe> <field> <regex>      exit 0 if an element matches
  probe.py dump <probe>                      a readable table (for the logs)
  probe.py get  <probe> <field> <regex> <out>  prints field <out> of the first matching element (empty if null); exit 1 if none
  probe.py box  <probe> <results.md> <name> <id regex> <mode> <expected> [INFO]
                                             a results row about a box (mode: text-re = text matches the regex; marked-re = the IME's
                                             marked text matches; unmarked = no marked text; once-re = the regex's first group matches
                                             once, not doubled); INFO rows never count as failures (the row's first cell says INFO)
  probe.py candidate <events.log> <results.md> <name> <window id> [INFO]
                                             the IME candidate window (IBus/Fcitx popup) sits under the editor's caret: the last
                                             SINK_AT line (caret in window pixels) against the mapped popups' screen geometry (xwininfo)
  probe.py count <file> <regex>              prints how many lines match
The IME checks follow the IME spike's driver (apps/linux/spikes/ime/ci/spike.py).
"""
import json, re, subprocess, sys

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

def row(res, ok, name, expected, actual, info=False):
    state = ("PASS" if ok else "FAIL") if not info else ("INFO" if ok else "INFO-FAIL")
    actual = str(actual).replace("|", "\\|").replace("\n", " ")[:300]
    with open(res, "a", encoding="utf-8") as f:
        f.write(f"| {state} | {name} | {expected} `{actual}` |\n")
    print(f"{state} {name}: {expected} {actual}")
    return 0 if ok or info else 1

def box(path, res, name, idrx, mode, expected, info=False):
    found = match(load(path), "id", idrx)
    e = found[0] if found else {}
    text, marked = e.get("text") or "", e.get("marked")
    if mode == "text-re":
        ok = re.search(expected, text) is not None
    elif mode == "marked-re":
        ok = marked is not None and re.search(expected, marked) is not None
    elif mode == "unmarked":
        ok = bool(found) and not marked
    elif mode == "once-re":
        m = re.search(expected, text)
        ok = m is not None and not re.search(re.escape(m.group(1)) * 2, text)
    else:
        ok = False
    return row(res, ok, name, f"{mode} {expected!r}:", json.dumps({"text": text, "marked": marked, "focused": e.get("focused")}, ensure_ascii=False), info)

def x(cmd):
    return subprocess.run(cmd, capture_output=True, text=True).stdout

def win_abs(wid):
    out = x(["xwininfo", "-id", wid])
    gx = re.search(r"Absolute upper-left X:\s+(-?\d+)", out)
    gy = re.search(r"Absolute upper-left Y:\s+(-?\d+)", out)
    w = re.search(r"Width:\s+(\d+)", out)
    h = re.search(r"Height:\s+(\d+)", out)
    return (int(gx.group(1)), int(gy.group(1)), int(w.group(1)), int(h.group(1)), "IsViewable" in out) if gx and gy and w and h else None

def last_line(log, tag):
    try:
        with open(log, encoding="utf-8", errors="replace") as f:
            lines = f.read().splitlines()
    except OSError:
        return None
    for line in reversed(lines):
        parts = line.split(" ", 2)
        if len(parts) >= 2 and parts[1] == tag:
            return parts[2] if len(parts) > 2 else ""
    return None

def candidate(log, res, name, app_wid, info=False):
    app = win_abs(app_wid)
    tree = x(["xwininfo", "-root", "-tree"])
    popups = []
    for m in re.finditer(r"^\s+(0x[0-9a-f]+) (.*?): \((.*?)\)\s+(\d+)x(\d+)\+(-?\d+)\+(-?\d+)\s+\+(-?\d+)\+(-?\d+)", tree, re.M):
        wid, title, klass = m.group(1), m.group(2), m.group(3)
        if not re.search(r"ibus|fcitx|mozc", title + klass, re.I):
            continue
        g = win_abs(wid)
        if g and g[4] and g[2] > 2 and g[3] > 2:
            popups.append((wid, title, klass, g))
    sink = last_line(log, "SINK_AT") or ""
    m = re.search(r"window=\(([-\d.]+),([-\d.]+)\) h=([-\d.]+)", sink)
    if not app or not m:
        return row(res, False, name, "candidate window under the caret:", f"no app window ({app}) or SINK_AT ({sink})", info)
    sx, sy, sh = app[0] + float(m.group(1)), app[1] + float(m.group(2)), float(m.group(3))
    detail = f"caret screen=({sx:.0f},{sy:.0f}) h={sh:.0f}; popups: " + ("; ".join(f"{t} {k} @({g[0]},{g[1]} {g[2]}x{g[3]})" for _, t, k, g in popups) or "none mapped")
    near = [p for p in popups if sx - 40 <= p[3][0] <= sx + 400 and sy + sh - 10 <= p[3][1] <= sy + sh + 80]
    return row(res, bool(near), name, "IME popup left edge within [-40,+400] px of the caret, top just under its line:", detail, info)

def main():
    cmd, path = sys.argv[1], sys.argv[2]
    items = load(path)
    if cmd == "dump":
        for e in items:
            print(f'{e.get("type",""):28} id={e.get("id") or "":32} x={e["x"]:>5} y={e["y"]:>5} w={e["w"]:>5} h={e["h"]:>5} name={(e.get("name") or "")[:40]!r} text={(e.get("text") or "")[:50]!r} status={(e.get("status") or "")[:60]!r}')
        return 0
    if cmd == "box":
        return box(path, sys.argv[3], sys.argv[4], sys.argv[5], sys.argv[6], sys.argv[7], len(sys.argv) > 8)
    if cmd == "candidate":
        return candidate(path, sys.argv[3], sys.argv[4], sys.argv[5], len(sys.argv) > 6)
    if cmd == "count":
        try:
            with open(path, encoding="utf-8", errors="replace") as f:
                print(sum(1 for l in f if re.search(sys.argv[3], l)))
        except OSError:
            print(0)
        return 0
    found = match(items, sys.argv[3], sys.argv[4])
    if cmd == "get":
        if not found: return 1
        v = found[0].get(sys.argv[5])
        print("" if v is None else v)
        return 0
    if cmd == "has":
        return 0 if found else 1
    if cmd == "find":
        if not found: return 1
        e = found[0]
        print(int(e["x"] + e["w"] / 2), int(e["y"] + e["h"] / 2))
        return 0
    return 2

sys.exit(main())
