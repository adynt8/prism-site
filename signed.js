// Checks Pillar's signatures in the browser, the same way the apps do:
//
//   .sig = { "v": 1, "platform": "<ios|desktop|store>", "seq": <n>, "sha256": "<hex>", "sig": "<base64 DER>" }
//   signed text = "prism-update-v1\n<platform>\n<seq>\n<sha256>\n"
//
// Used by the gallery and the releases page.
(function () {
  "use strict";

  // Pillar's public signing key (the same one the apps and loaders hold).
  var KEY = "049abd303d23163c0d91c14dfe6494897b6bba29fb27ce5eb8a8eaedf59b3b22808314da7bccc03de7fa91a022e653e4ec4237b07485923352fa1c640b312f1d18";

  function bytes(hex) {
    var out = new Uint8Array(hex.length / 2);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }
  function hex(buf) {
    return Array.prototype.map.call(new Uint8Array(buf), function (b) { return (b < 16 ? "0" : "") + b.toString(16); }).join("");
  }

  /** A DER ECDSA signature as the 64 raw bytes WebCrypto wants. */
  function derToRaw(der) {
    var i = 2;
    if (der[1] & 0x80) i += der[1] & 0x7f;
    var out = new Uint8Array(64);
    for (var part = 0; part < 2; part++) {
      if (der[i] !== 0x02) throw new Error("bad signature");
      var len = der[i + 1];
      var v = der.subarray(i + 2, i + 2 + len);
      while (v.length > 32 && v[0] === 0) v = v.subarray(1);
      if (v.length > 32) throw new Error("bad signature");
      out.set(v, part * 32 + (32 - v.length));
      i += 2 + len;
    }
    return out;
  }

  var keyPromise = null;
  function key() {
    if (!keyPromise) keyPromise = crypto.subtle.importKey("raw", bytes(KEY), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    return keyPromise;
  }

  /** True if sig is Pillar's signature for platform. Says nothing about the file yet. */
  async function signatureOk(sig, platform) {
    if (!sig || sig.v !== 1 || sig.platform !== platform || !/^[0-9a-f]{64}$/.test(sig.sha256) || typeof sig.seq !== "number") return false;
    var statement = new TextEncoder().encode("prism-update-v1\n" + platform + "\n" + sig.seq + "\n" + sig.sha256 + "\n");
    var der = Uint8Array.from(atob(sig.sig), function (c) { return c.charCodeAt(0); });
    return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, await key(), derToRaw(der), statement);
  }

  async function sha256(data) {
    return hex(await crypto.subtle.digest("SHA-256", data));
  }

  window.PillarSigned = { KEY: KEY, signatureOk: signatureOk, sha256: sha256 };
})();
