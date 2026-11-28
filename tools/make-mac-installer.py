#!/usr/bin/env python3
"""Writes mac.sh: the one-line installer for Pillar on a Mac.

    python3 tools/make-mac-installer.py <prism-loader commit>

mac.sh downloads the desktop loader's files from that exact commit of
adynt8/prism-loader and checks each file's SHA-256 against the value written
into mac.sh here, before running anything. So what it installs is fixed by
this site: a change to the loader repository alone can't change it. Run this
again (and commit mac.sh) to move to a newer loader.
"""
import hashlib, os, re, sys, urllib.request

FILES = ["desktop/install.sh", "desktop/main.js", "desktop/preload.js", "desktop/verify.js", "signing-keys.txt"]

def main():
    if len(sys.argv) != 2 or not re.fullmatch(r"[0-9a-f]{40}", sys.argv[1]):
        sys.exit("usage: make-mac-installer.py <full 40-character prism-loader commit>")
    commit = sys.argv[1]
    sums = []
    for f in FILES:
        url = f"https://raw.githubusercontent.com/adynt8/prism-loader/{commit}/{f}"
        data = urllib.request.urlopen(url, timeout=30).read()
        sums.append((f, hashlib.sha256(data).hexdigest()))
        print(f"{f}: {len(data)} bytes")
    lines = "\n".join(f'    "{f} {h}"' for f, h in sums)
    here = os.path.dirname(os.path.abspath(__file__))
    template = open(os.path.join(here, "mac.sh.in")).read()
    out = template.replace("@COMMIT@", commit).replace("@FILES@", lines)
    open(os.path.join(here, "..", "mac.sh"), "w").write(out)
    print("wrote mac.sh for", commit[:7])

main()
