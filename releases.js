// The release log: every signed build and store list, from the public history
// of adynt8/prism-builds. Each signature is checked here in the browser, and
// each must be newer than the one before it, as the apps require.
(function () {
  "use strict";

  var REPO = "adynt8/prism-builds";
  var KINDS = [
    { file: "prism.js", platform: "ios", name: "iPhone" },
    { file: "prism-desktop.js", platform: "desktop", name: "Mac and Windows" },
    { file: "store/store.json", platform: "store", name: "Store list" },
  ];
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function raw(sha, path) {
    return "https://raw.githubusercontent.com/" + REPO + "/" + sha + "/" + path;
  }
  function when(iso) {
    var d = new Date(iso);
    return d.toLocaleDateString(undefined, { day: "numeric", month: "short" }) + ", " + d.toTimeString().slice(0, 5);
  }

  async function history(kind) {
    var res = await fetch("https://api.github.com/repos/" + REPO + "/commits?per_page=10&path=" + encodeURIComponent(kind.file + ".sig"), { cache: "no-store" });
    if (!res.ok) throw new Error(res.status === 403 ? "GitHub is limiting requests from here, try again in a while" : "GitHub answered " + res.status);
    var commits = await res.json();
    return Promise.all(commits.map(async function (c) {
      var row = { sha: c.sha, date: c.commit.committer.date, title: String(c.commit.message).split("\n")[0].replace(/ \(signed\)$/, "") };
      try {
        var got = await fetch(raw(c.sha, kind.file + ".sig"));
        row.sig = JSON.parse(await got.text());
        row.ok = await PillarSigned.signatureOk(row.sig, kind.platform);
      } catch (e) {
        row.ok = false;
      }
      return row;
    }));
  }

  /** Downloads the file itself and checks it is the one that was signed. */
  async function checkFile(kind, row, button) {
    button.disabled = true;
    button.textContent = "Checking…";
    try {
      var got = await fetch(raw(row.sha, kind.file));
      var sha = await PillarSigned.sha256(await got.arrayBuffer());
      button.replaceWith(el("span", sha === row.sig.sha256 ? "good" : "bad", sha === row.sig.sha256 ? "File matches" : "File doesn't match"));
    } catch (e) {
      button.disabled = false;
      button.textContent = "Couldn't download, try again";
    }
  }

  function show(kind, rows, box) {
    var table = el("table", "log");
    var head = el("tr");
    ["Published", "Release", "Number", "SHA-256", ""].forEach(function (t) { head.appendChild(el("th", "", t)); });
    table.appendChild(head);
    rows.forEach(function (row, i) {
      // Newest first: each must be newer than the one below it.
      var older = rows[i + 1];
      var inOrder = !older || !older.sig || !row.sig || row.sig.seq > older.sig.seq;
      var tr = el("tr");
      tr.appendChild(el("td", "", when(row.date)));
      tr.appendChild(el("td", "", row.title));
      tr.appendChild(el("td", "mono", row.sig ? String(row.sig.seq) : "?"));
      var hash = el("td", "mono hash", row.sig ? row.sig.sha256.slice(0, 16) + "…" : "?");
      if (row.sig) hash.title = row.sig.sha256;
      tr.appendChild(hash);
      var state = el("td");
      if (!row.ok) state.appendChild(el("span", "bad", "Not Pillar's signature"));
      else if (!inOrder) state.appendChild(el("span", "bad", "Out of order"));
      else if (i === 0) {
        var b = el("button", "check", "Check the file");
        b.type = "button";
        b.addEventListener("click", function () { checkFile(kind, row, b); });
        state.appendChild(el("span", "good", "Signed "));
        state.appendChild(b);
      } else state.appendChild(el("span", "good", "Signed"));
      tr.appendChild(state);
      table.appendChild(tr);
    });
    box.textContent = "";
    box.appendChild(table);
    var all = el("p", "aside gap", "");
    var link = el("a", "", "Every earlier release");
    link.href = "https://github.com/" + REPO + "/commits/main/" + kind.file + ".sig";
    all.appendChild(link);
    box.appendChild(all);
    var bad = rows.filter(function (r) { return !r.ok; }).length;
    return bad;
  }

  var problems = 0;
  var unloaded = 0;
  var left = KINDS.length;
  KINDS.forEach(function (kind) {
    var box = $(kind.platform);
    history(kind).then(
      function (rows) {
        problems += show(kind, rows, box);
      },
      function (e) {
        box.textContent = "Couldn't load: " + ((e && e.message) || e) + ".";
        unloaded++;
      },
    ).then(function () {
      if (--left) return;
      $("status").textContent = problems
        ? "Something didn't check out. Please tell us at security@getpillar.dev."
        : unloaded
          ? "Part of the list couldn't be loaded. What is shown was signed with Pillar's key and checked in this browser."
          : "Every release below was signed with Pillar's key and checked in this browser just now.";
    });
  });
})();
