#!/usr/bin/env python3
"""Helpers for drive.sh: read the spike's event log, record checks, measure the IME candidate window."""
import json
import re
import subprocess
import sys


def lines(log):
    try:
        with open(log, encoding="utf-8", errors="replace") as f:
            return f.read().splitlines()
    except FileNotFoundError:
        return []


def last(log, kind):
    for line in reversed(lines(log)):
        parts = line.split(" ", 2) if not line.startswith(" ") else line.strip().split(" ", 2)
        if len(parts) >= 2 and parts[1] == kind:
            return parts[2] if len(parts) > 2 else ""
    return None


def state(log):
    s = last(log, "STATE")
    return json.loads(s) if s else {}


def layout(log):
    s = last(log, "LAYOUT")
    return json.loads(s) if s else {}


def append(res, text):
    with open(res, "a", encoding="utf-8") as f:
        f.write(text + "\n")
    print(text)


def cmd_point(log, name, fx="0.5"):
    r = layout(log)[name]
    print(int(r["x"] + r["w"] * float(fx)), int(r["y"] + r["h"] / 2))


def cmd_check(log, res, name, expected, mode="eq"):
    st = state(log)
    text = st.get("text")
    if mode == "eq":
        ok = text == expected
    elif mode == "contains":
        ok = text is not None and expected in text
    elif mode == "cjk":  # any Han / kana / hangul in the text
        ok = text is not None and re.search(r"[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]", text) is not None
    elif mode == "marked":  # a preedit is being shown
        ok = bool(st.get("marked"))
    elif mode == "unmarked":  # no preedit left
        ok = not st.get("marked") and not st.get("composing")
    elif mode == "sel":  # expected = "anchor,head"
        a, h = expected.split(",")
        ok = st.get("anchor") == int(a) and st.get("head") == int(h)
    elif mode == "focused":
        ok = str(st.get("focused")).lower() == expected
    else:
        ok = False
    append(res, f"| {'PASS' if ok else 'FAIL'} | {name} | `{mode}` `{expected}` | `{json.dumps(st, ensure_ascii=False)}` |")


def cmd_grep(log, res, name, pattern):
    hits = [l for l in lines(log) if re.search(pattern, l)]
    append(res, f"| {'PASS' if hits else 'FAIL'} | {name} | log has `{pattern}` | {len(hits)} line(s){': `' + hits[-1].strip()[:160] + '`' if hits else ''} |")


def x(cmd):
    return subprocess.run(cmd, capture_output=True, text=True).stdout


def win_abs(wid):
    out = x(["xwininfo", "-id", wid])
    gx = re.search(r"Absolute upper-left X:\s+(-?\d+)", out)
    gy = re.search(r"Absolute upper-left Y:\s+(-?\d+)", out)
    w = re.search(r"Width:\s+(\d+)", out)
    h = re.search(r"Height:\s+(\d+)", out)
    viewable = "IsViewable" in out
    return (int(gx.group(1)), int(gy.group(1)), int(w.group(1)), int(h.group(1)), viewable) if gx and gy and w and h else None


def cmd_candidate(log, res, name, app_wid, target="sink"):
    """Find mapped IME popup windows (IBus/Fcitx) and compare with the caret's screen position."""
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
    caret = last(log, "CARET") or ""
    sink = last(log, "SINK_AT") or ""
    m = re.search(r"window=\(([-\d.]+),([-\d.]+)\) h=([-\d.]+)", sink)
    if not app or not m:
        append(res, f"| FAIL | {name} | candidate window near caret | no app window ({app}) or SINK_AT ({sink}) |")
        return
    sx, sy, sh = app[0] + float(m.group(1)), app[1] + float(m.group(2)), float(m.group(3))
    if target != "sink":  # e.g. the stock TextBox: its text starts near its left edge, the popup goes under it
        t = layout(log)[target]
        sx, sy, sh = app[0] + t["x"], app[1] + t["y"], t["h"] - 6
    detail = f"app@({app[0]},{app[1]}) sink caret screen=({sx:.0f},{sy:.0f}) h={sh:.0f}; CARET {caret}; popups: " + (
        "; ".join(f"{t} {k} @({g[0]},{g[1]} {g[2]}x{g[3]})" for _, t, k, g in popups) or "none mapped")
    near = [p for p in popups if sx - 40 <= p[3][0] <= sx + 400 and sy + sh - 10 <= p[3][1] <= sy + sh + 80]
    append(res, f"| {'PASS' if near else 'FAIL'} | {name} | IME popup left edge within [-40,+400] px of the {target} caret and top just under the line | {detail} |")


if __name__ == "__main__":
    c, args = sys.argv[1], sys.argv[2:]
    {"point": cmd_point, "check": cmd_check, "grep": cmd_grep, "candidate": cmd_candidate}[c](*args)
