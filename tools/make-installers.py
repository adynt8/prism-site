#!/usr/bin/env python3
"""Writes mac.sh and win.ps1: the one-line installers for Pillar on desktop.

    python3 tools/make-installers.py <prism-loader commit>

Each downloads the desktop loader's files from that exact commit of
adynt8/prism-loader and checks each file's SHA-256 against the value written
in here, before running anything. So what they install is fixed by this
site: a change to the loader repository alone can't change it. Run this
again (and commit both files) to move to a newer loader.
"""
import hashlib, os, re, sys, urllib.request

COMMON = ["desktop/main.js", "desktop/preload.js", "desktop/verify.js", "signing-keys.txt"]
INSTALLERS = {
    "mac.sh": ("mac.sh.in", ["desktop/install.sh"] + COMMON),
    "win.ps1": ("win.ps1.in", ["desktop/install.ps1"] + COMMON),
}

def main():
    if len(sys.argv) != 2 or not re.fullmatch(r"[0-9a-f]{40}", sys.argv[1]):
        sys.exit("usage: make-installers.py <full 40-character prism-loader commit>")
    commit = sys.argv[1]
    here = os.path.dirname(os.path.abspath(__file__))
    sums = {}
    for f in sorted({f for _, (_, files) in INSTALLERS.items() for f in files}):
        url = f"https://raw.githubusercontent.com/adynt8/prism-loader/{commit}/{f}"
        data = urllib.request.urlopen(url, timeout=30).read()
        sums[f] = hashlib.sha256(data).hexdigest()
        print(f"{f}: {len(data)} bytes")
    for out, (template, files) in INSTALLERS.items():
        lines = "\n".join(f'    "{f} {sums[f]}"' for f in files)
        text = open(os.path.join(here, template)).read().replace("@COMMIT@", commit).replace("@FILES@", lines)
        if out.endswith(".ps1"):
            # PowerShell lists need commas between items.
            text = text.replace(lines, ",\n".join(f'    "{f} {sums[f]}"' for f in files))
        open(os.path.join(here, "..", out), "w", newline="\n").write(text)
        print("wrote", out, "for", commit[:7])

main()
