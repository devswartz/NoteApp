#!/usr/bin/env python3
"""Look parity: parity-compare.py <windows dir> <linux dir> <out dir>
Windows shots (LookShots, artifact windows-look-screenshots) are the visible frame, 1180x851: the top 31 px are the title bar, so they are cropped to the
1180x820 client. Linux shots are the client already. For every <screen>-hybrid.png in both: <screen>-pair.png (Windows | Linux | difference) and a
row in parity.md with the share of pixels that differ."""
import os, sys
from PIL import Image, ImageChops, ImageDraw

win, lin, out = sys.argv[1:4]
os.makedirs(out, exist_ok=True)
rows = ["| screen | size win/linux | pixels differing |", "|---|---|---|"]
for name in sorted(os.listdir(lin)):
    if not name.endswith("-hybrid.png"): continue
    w = os.path.join(win, name)
    if not os.path.exists(w): rows.append(f"| {name[:-11]} | - | no Windows shot |"); continue
    a = Image.open(w).convert("RGB"); b = Image.open(os.path.join(lin, name)).convert("RGB")
    if a.height > b.height:   # the visible frame: a 1 px border each side and below, the title bar above
        dw = max(0, (a.width - b.width) // 2)
        y0 = a.height - b.height - dw
        a = a.crop((dw, y0, dw + b.width, y0 + b.height))
    W, H = min(a.width, b.width), min(a.height, b.height)
    a2, b2 = a.crop((0, 0, W, H)), b.crop((0, 0, W, H))
    d = ImageChops.difference(a2, b2)
    n = sum(1 for p in d.convert("L").getdata() if p > 24)
    diff = Image.eval(d, lambda v: 255 - min(255, v * 4))
    sheet = Image.new("RGB", (W * 3 + 40, H + 28), "white")
    dr = ImageDraw.Draw(sheet)
    for i, (img, label) in enumerate([(a2, "Windows"), (b2, "Linux"), (diff, "difference")]):
        sheet.paste(img, (i * (W + 20), 28)); dr.text((i * (W + 20) + 4, 8), label, fill="black")
    sheet.save(os.path.join(out, name[:-11] + "-pair.png"))
    rows.append(f"| {name[:-11]} | {a.width}x{a.height} / {b.width}x{b.height} | {100 * n / (W * H):.1f}% |")
open(os.path.join(out, "parity.md"), "w").write("\n".join(rows) + "\n")
print("\n".join(rows))
