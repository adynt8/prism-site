(function () {
  "use strict";
  var DIST = "https://raw.githubusercontent.com/adynt8/prism-loader/dist/";
  var $ = function (id) { return document.getElementById(id); };
  var file = null;
  var busy = false;
  var url = null;

  function say(line, problem) {
    var row = document.createElement("div");
    row.textContent = line;
    if (problem) row.className = "problem";
    $("log").appendChild(row);
  }
  function update() {
    $("go").disabled = busy || !file;
    $("go").textContent = busy ? "Working…" : "Add Pillar";
  }
  function choose(f) {
    file = f || null;
    $("log").textContent = "";
    $("result").hidden = true;
    if (file) say("Chosen: " + file.name + " (" + (file.size / 1048576).toFixed(1) + " MB)");
    update();
  }
  $("file").addEventListener("change", function () { choose($("file").files[0]); });
  var drop = $("drop");
  ["dragenter", "dragover"].forEach(function (t) { drop.addEventListener(t, function (e) { e.preventDefault(); drop.classList.add("over"); }); });
  ["dragleave", "drop"].forEach(function (t) { drop.addEventListener(t, function (e) { e.preventDefault(); drop.classList.remove("over"); }); });
  drop.addEventListener("drop", function (e) { if (e.dataTransfer && e.dataTransfer.files[0]) choose(e.dataTransfer.files[0]); });

  function hex(buffer) {
    return Array.prototype.map.call(new Uint8Array(buffer), function (b) { return (b < 16 ? "0" : "") + b.toString(16); }).join("");
  }

  // The loader this page hands out, pinned by its fingerprint. The file is
  // built and published by the prism-loader repository; pinning it here
  // means a change there alone can't change what this page puts in an app.
  var LOADER = { version: "0.3.1", sha256: "e9984d5180776f4ab729938980c7ea02ce4155c80447da2ca7654384010e8d88" };

  /** Downloads Prism.dylib and checks it is exactly the pinned build. */
  async function getDylib() {
    var res = await fetch(DIST + "Prism.dylib?t=" + Date.now(), { cache: "no-store" });
    if (!res.ok) throw new Error("Couldn't download Pillar (HTTP " + res.status + ")");
    var bytes = new Uint8Array(await res.arrayBuffer());
    if (hex(await crypto.subtle.digest("SHA-256", bytes)) !== LOADER.sha256) {
      throw new Error("The Pillar download isn't the build this page expects, so it wasn't used. Try again later.");
    }
    return { bytes: bytes, info: LOADER };
  }

  $("go").addEventListener("click", async function () {
    if (busy || !file) return;
    busy = true;
    update();
    $("log").textContent = "";
    $("result").hidden = true;
    $("bar").hidden = false;
    $("fill").style.width = "0";
    if (url) URL.revokeObjectURL(url);
    try {
      say("Getting Pillar");
      var dylib = await getDylib();
      say("Pillar loader " + dylib.info.version);
      var result = await PrismPatcher.patch(file, dylib.bytes, {
        stripExtensions: $("strip").checked,
        log: say,
        progress: function (f) { $("fill").style.width = Math.round(f * 100) + "%"; },
      });
      $("fill").style.width = "100%";
      var name = file.name.replace(/\.ipa$/i, "").replace(/-Pillar$/i, "") + "-Pillar.ipa";
      url = URL.createObjectURL(result.blob);
      $("save").href = url;
      $("save").download = name;
      $("save").textContent = "Save " + name + " (" + (result.blob.size / 1048576).toFixed(1) + " MB)";
      $("result").hidden = false;
      say("Done. Removed " + result.removed.length + " file" + (result.removed.length === 1 ? "" : "s") + " that are no longer needed.");
      if (result.bundleId !== "com.hammerandchisel.discord") say("This didn't look like Discord (" + result.bundleId + "). Pillar may not work in it.", true);
    } catch (e) {
      say((e && e.message) || String(e), true);
      if (!e || e.name !== "PatchError") say("If this keeps happening, the patch script on a computer does the same job.", true);
    }
    $("bar").hidden = true;
    busy = false;
    update();
  });

  $("loader").textContent = "Pillar loader " + LOADER.version;
  update();
})();
