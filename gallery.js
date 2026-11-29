// The gallery: every theme and plugin in Pillar's store, read from the same
// signed store list the apps use. The list is checked against Pillar's
// signing key here in the browser before anything from it is shown.
(function () {
  "use strict";

  var STORE = "https://raw.githubusercontent.com/adynt8/prism-builds/main/store/store.json";
  var HEX = /^#[0-9a-fA-F]{6}$/;

  var $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  /** The list, if Pillar signed it. Throws otherwise. */
  async function signedList() {
    var t = "?t=" + Date.now();
    var got = await Promise.all([fetch(STORE + t, { cache: "no-store" }), fetch(STORE + ".sig" + t, { cache: "no-store" })]);
    if (!got[0].ok || !got[1].ok) throw new Error("the store didn't answer");
    var data = new Uint8Array(await got[0].arrayBuffer());
    var sig = JSON.parse(await got[1].text());
    var sha = await PillarSigned.sha256(data);
    if (!sig || sig.sha256 !== sha) throw new Error("the list doesn't match its signature");
    if (!(await PillarSigned.signatureOk(sig, "store"))) throw new Error("the signature isn't Pillar's");
    return { list: JSON.parse(new TextDecoder().decode(data)), seq: sig.seq };
  }

  function blocked(list, id, version) {
    return (list || []).some(function (b) { return b && b.id === id && (!b.versions || !b.versions.length || b.versions.indexOf(version) !== -1); });
  }

  // ---------------------------------------------------------------- themes

  /** A small Discord, drawn in the theme's colours. */
  function preview(p) {
    var box = el("div", "mock");
    box.setAttribute("aria-hidden", "true");
    box.style.background = p.bg;
    var rail = el("div", "rail");
    rail.style.background = p.tertiary;
    for (var i = 0; i < 4; i++) {
      var dot = el("i");
      dot.style.background = i === 0 ? p.accent : p.raised;
      rail.appendChild(dot);
    }
    var side = el("div", "side");
    side.style.background = p.secondary;
    [0.7, 0.5, 0.6, 0.45].forEach(function (w, n) {
      var line = el("i");
      line.style.width = w * 100 + "%";
      line.style.background = n === 0 ? p.text : p.muted;
      line.style.opacity = n === 0 ? "0.9" : "0.6";
      side.appendChild(line);
    });
    var chat = el("div", "chat");
    [[0.55, p.text], [0.8, p.muted], [0.4, p.text], [0.65, p.muted]].forEach(function (l) {
      var line = el("i");
      line.style.width = l[0] * 100 + "%";
      line.style.background = l[1];
      line.style.opacity = "0.8";
      chat.appendChild(line);
    });
    var input = el("b");
    input.style.background = p.raised;
    input.style.borderColor = p.border;
    var send = el("u");
    send.style.background = p.accent;
    input.appendChild(send);
    chat.appendChild(input);
    box.appendChild(rail);
    box.appendChild(side);
    box.appendChild(chat);
    return box;
  }

  function themeCard(t) {
    var keys = ["bg", "secondary", "tertiary", "raised", "text", "muted", "accent", "border"];
    var p = t.palette || {};
    if (!keys.every(function (k) { return HEX.test(p[k] || ""); })) return null;
    var card = el("figure", "theme");
    card.appendChild(preview(p));
    var cap = el("figcaption");
    cap.appendChild(el("b", "", String(t.name || t.id).slice(0, 60)));
    var by = (Array.isArray(t.authors) ? t.authors : []).filter(function (a) { return typeof a === "string"; }).slice(0, 3).join(", ");
    var bits = [by ? "by " + by.slice(0, 60) : "", t.background ? "with a picture" : ""].filter(Boolean).join(" · ");
    if (bits) cap.appendChild(el("span", "", bits));
    card.appendChild(cap);
    return card;
  }

  // ---------------------------------------------------------------- plugins

  function platforms(m) {
    var out = [];
    var ios = !Array.isArray(m.platforms) || !m.platforms.length || m.platforms.indexOf("ios") !== -1;
    if (ios) out.push("iPhone");
    var listed = Array.isArray(m.platforms) && m.platforms.length;
    var desktop = m.desktop || (!m.main && (!listed || m.platforms.indexOf("desktop") !== -1));
    if (desktop) out.push("Mac", "Windows");
    return out;
  }

  function pluginItem(m) {
    var li = el("li", "plugin");
    var head = el("div", "head");
    head.appendChild(el("b", "", String(m.name || m.id).slice(0, 60)));
    head.appendChild(el("span", "tags", platforms(m).join(" · ") + " · " + (m.main ? "runs code" : "no code")));
    li.appendChild(head);
    if (m.description) li.appendChild(el("p", "", String(m.description).slice(0, 300)));
    var labels = Array.isArray(m.privacy) ? m.privacy.filter(function (l) { return l && typeof l.title === "string"; }).slice(0, 10) : [];
    if (labels.length) {
      var more = el("details");
      more.appendChild(el("summary", "", "What it does and can see"));
      var list = el("ul", "privacy");
      labels.forEach(function (l) {
        var item = el("li", "", l.title.slice(0, 160));
        if (typeof l.detail === "string" && l.detail) item.appendChild(el("span", "", l.detail.slice(0, 240)));
        list.appendChild(item);
      });
      more.appendChild(list);
      li.appendChild(more);
    }
    return li;
  }

  // ---------------------------------------------------------------- page

  // ---------------------------------------------------------------- your devices
  //
  // Signed in, the gallery can put a theme or plugin on all your devices: it
  // changes the account's synced settings, which every device with sync on
  // takes in. Nothing is installed from here; each device installs from the
  // same signed list, pinned to the reviewed code.

  var A = window.PrismAccount;
  var signedIn = !!(A && A.readSession());
  var doc = null;
  var buttons = [];

  function mineChanged() {
    buttons.forEach(function (b) { b.refresh(); });
  }

  function change(work, button) {
    button.disabled = true;
    A.loadDoc()
      .then(function (d) {
        work(d);
        return A.saveDoc(d).then(function () { doc = d; });
      })
      .then(
        function () {
          $("you").textContent = "Saved. Your devices pick it up within a minute or two, or when you next open Discord.";
          mineChanged();
        },
        function (e) {
          $("you").textContent = "Couldn't save: " + ((e && e.message) || e);
          button.disabled = false;
        },
      );
  }

  function themeButton(t) {
    var b = el("button", "add");
    b.type = "button";
    b.refresh = function () {
      var using = !!doc && doc.prefs && doc.prefs.theme === t.id;
      b.textContent = using ? "In use" : "Use";
      b.disabled = using;
      b.setAttribute("aria-label", (using ? "In use: " : "Use ") + t.name);
    };
    b.addEventListener("click", function () {
      change(function (d) {
        d.prefs = d.prefs || {};
        d.prefs.theme = t.id;
        d.prefs.themeData = t;
      }, b);
    });
    buttons.push(b);
    b.refresh();
    return b;
  }

  function pluginButton(m) {
    var b = el("button", "add");
    b.type = "button";
    var has = function () {
      return !!doc && (doc.plugins || []).some(function (p) { return p && p.id === m.id; });
    };
    b.refresh = function () {
      b.textContent = has() ? "Remove" : "Add";
      b.disabled = false;
      b.setAttribute("aria-label", (has() ? "Remove " : "Add ") + m.name);
    };
    b.addEventListener("click", function () {
      var adding = !has();
      change(function (d) {
        d.plugins = (d.plugins || []).filter(function (p) { return p && p.id !== m.id; });
        if (adding) d.plugins.push({ id: m.id, enabled: true, settings: {} });
      }, b);
    });
    buttons.push(b);
    b.refresh();
    return b;
  }

  function show(store) {
    var list = store.list || {};
    var gone = list.blocked || {};
    var themes = (Array.isArray(list.themes) ? list.themes : []).filter(function (t) { return t && !blocked(gone.themes, t.id, t.version); });
    var plugins = (Array.isArray(list.plugins) ? list.plugins : []).filter(function (m) { return m && !blocked(gone.plugins, m.id, m.version); });
    themes.sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
    plugins.sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
    themes.forEach(function (t) {
      var card = themeCard(t);
      if (!card) return;
      if (signedIn) card.querySelector("figcaption").appendChild(themeButton(t));
      $("themes").appendChild(card);
    });
    plugins.forEach(function (m) {
      var item = pluginItem(m);
      if (signedIn) item.querySelector(".head").appendChild(pluginButton(m));
      $("plugins").appendChild(item);
    });
    var when = new Date(store.seq * 1000);
    $("signed").textContent = themes.length + " themes and " + plugins.length + " plugins. Signed by Pillar " + when.toLocaleDateString(undefined, { day: "numeric", month: "long" }) + ".";
  }

  function load(tries) {
    signedList().then(show, function (e) {
      // The list and its signature can be a moment apart just after an update.
      if (tries < 2) return setTimeout(function () { load(tries + 1); }, 2500);
      $("signed").textContent = "Couldn't load the store: " + ((e && e.message) || e) + ". Nothing unchecked is shown.";
      $("signed").className = "aside problem";
    });
  }
  if (signedIn) {
    $("you").textContent = "Signed in as " + A.readSession().name + ". Use and Add put things on all your devices.";
    A.loadDoc().then(function (d) { doc = d; mineChanged(); }, function (e) { $("you").textContent = "Couldn't read your account: " + ((e && e.message) || e); });
  } else {
    $("you").textContent = "";
    var link = el("a", "", "Sign in");
    link.href = "account.html";
    $("you").appendChild(link);
    $("you").appendChild(document.createTextNode(" to add themes and plugins to all your devices from here."));
  }
  load(0);
})();
