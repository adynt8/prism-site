#!/usr/bin/env python3
"""Checks the browser patcher (patcher.js) against the Python patch script.

Both are run on the same IPAs, built from real arm64 Mach-O files, and their
outputs must agree: same files, same permissions, byte-identical main
executable, equal Info.plist. Needs a checkout of adynt8/prism-loader:

    python3 test/crosscheck.py ../prism-loader
"""
import os
import plistlib
import subprocess
import sys
import zipfile

loader = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else "../prism-loader")
sys.path.insert(0, os.path.join(loader, "tools"))
import test_prism_patch as t  # noqa: E402

pp = t.pp
here = os.path.dirname(os.path.abspath(__file__))
t.PatchTests.setUpClass()
case = t.PatchTests("test_patches_a_signed_ipa")
failures = 0
checks = 0


def check(ok, name, detail=""):
    global failures, checks
    checks += 1
    if not ok:
        failures += 1
    print(("ok   " if ok else "FAIL ") + name + ((" :: " + detail) if detail and not ok else ""))


def contents(path):
    out = {}
    with zipfile.ZipFile(path) as zf:
        assert zf.testzip() is None, "corrupt entry in " + path
        for zi in zf.infolist():
            if zi.is_dir():
                continue
            out[zi.filename] = (zf.read(zi), (zi.external_attr >> 16) & 0o170777)
    return out


def js(ipa, *args):
    out = ipa[:-4] + "-js.ipa"
    r = subprocess.run(["node", os.path.join(here, "run-patcher.mjs"), ipa, case.dylib, out, *args], capture_output=True, text=True)
    return r.returncode, out, r.stdout + r.stderr


def same(name, ipa, *flags):
    code, py_out, log = case.patch(ipa, *flags)
    assert code == 0, log
    jcode, js_out, jlog = js(ipa, *(["--strip"] if "--strip-extensions" in flags else []))
    check(jcode == 0, name + ": the browser patcher succeeds", jlog)
    if jcode != 0:
        return
    a, b = contents(py_out), contents(js_out)
    check(set(a) == set(b), name + ": same files", "only python: %s; only js: %s" % (sorted(set(a) - set(b)), sorted(set(b) - set(a))))
    main = "Payload/Discord.app/Discord"
    check(a[main][0] == b[main][0], name + ": main executable is byte-identical")
    check(plistlib.loads(a["Payload/Discord.app/Info.plist"][0]) == plistlib.loads(b["Payload/Discord.app/Info.plist"][0]), name + ": Info.plist is equal")
    other = [n for n in a if n in b and n not in (main, "Payload/Discord.app/Info.plist")]
    check(all(a[n][0] == b[n][0] for n in other), name + ": every other file is unchanged")
    check(all((a[n][1] & 0o777) == (b[n][1] & 0o777) for n in a if n in b), name + ": permissions match",
          str([(n, oct(a[n][1]), oct(b[n][1])) for n in a if n in b and (a[n][1] & 0o777) != (b[n][1] & 0o777)]))
    # And the result is a good Mach-O by the Python script's own checks.
    dest, app = case.unpack(js_out)
    try:
        pp.verify_main_binary(os.path.join(app, "Discord"))
        pp.otool_verify(os.path.join(app, "Discord"))
        check(True, name + ": the patched executable passes the script's verification")
    except pp.PatchError as e:
        check(False, name + ": the patched executable passes the script's verification", str(e))
    check(not any("iTunesMetadata" in n or "_CodeSignature" in n or "mobileprovision" in n or "SC_Info" in n for n in b), name + ": signature files and the buyer's metadata are gone")


def refused(name, ipa, expect, *args):
    code, _, log = js(ipa, *args)
    check(code == 1 and expect in log, name, log.strip())


same("signed app, binary plist", case.make_ipa())
same("signed app, XML plist", case.make_ipa(xml_plist=True, plist_extra={"NSLocalNetworkUsageDescription": "Mine", "Odd & <key>": [1, 2.5, True, b"\x00\x01"]}))
same("unsigned app", case.make_ipa(binary=case.exe))
same("extensions stripped", case.make_ipa(), "--strip-extensions")

# Patching twice changes nothing the second time.
code, once, log = case.patch(case.make_ipa())
jcode, twice, jlog = js(once)
check(jcode == 0 and '"added":false' in jlog, "an already-patched IPA is recognised", jlog)
if jcode == 0:
    check(contents(once)["Payload/Discord.app/Discord"][0] == contents(twice)["Payload/Discord.app/Discord"][0], "re-patching leaves the executable as it was")

enc = bytearray(t.read(case.signed))
case.set_cryptid(enc, 1)
enc_path = os.path.join(case.tmp, "Encrypted")
with open(enc_path, "wb") as f:
    f.write(enc)
refused("an encrypted app is refused", case.make_ipa(binary=enc_path), "still encrypted")
refused("an encrypted extension is refused", case.make_ipa(encrypted_ext=True), "still encrypted")
code, out, log = js(case.make_ipa(encrypted_ext=True), "--strip")
check(code == 0, "an encrypted extension is fine once extensions are stripped", log)
refused("no room in the header is refused", case.make_ipa(binary=case.tight), "enough free room")
refused("an unsafe path is refused", case.make_ipa(extra={"Payload/../../evil.txt": b"x"}), "unsafe path")
not_zip = os.path.join(case.tmp, "not.ipa")
with open(not_zip, "wb") as f:
    f.write(b"hello" * 100)
refused("something that isn't an IPA is refused", not_zip, "isn't an IPA")

t.PatchTests.tearDownClass()
print("\n%d/%d checks passed" % (checks - failures, checks))
sys.exit(1 if failures else 0)
