// Prism accounts on the web: sign in with Discord, then view and change the
// settings saved to your account. The phone picks changes up with
// "Load from account". No libraries; talks to the Prism backend directly.
//
// As in the app: the reply to a sign-in also carries the Discord
// authorisation the backend obtained. It is ignored here and never stored.
(function () {
  "use strict";

  var BACKEND = "https://uixhvwzeouzxmeftwmdd.supabase.co";
  var KEY = "sb_publishable_NZWpk7JviUASobn9Q1ORVQ_BHFhaKDi";
  var STORE = "https://raw.githubusercontent.com/adynt8/prism-store/main/";
  var SESSION = "prism.session";
  var PENDING = "prism.web.signin";

  // ------------------------------------------------------------ session

  function readSession() {
    try {
      var s = JSON.parse(localStorage.getItem(SESSION) || "null");
      return s && typeof s.refreshToken === "string" && typeof s.userId === "string" ? s : null;
    } catch (e) {
      return null;
    }
  }
  function writeSession(s) {
    if (s) localStorage.setItem(SESSION, JSON.stringify(s));
    else localStorage.removeItem(SESSION);
  }

  function call(path, init) {
    init = init || {};
    var headers = { apikey: KEY, "Content-Type": "application/json" };
    if (init.token) headers.Authorization = "Bearer " + init.token;
    if (init.prefer) headers.Prefer = init.prefer;
    return fetch(BACKEND + path, {
      method: init.method || "GET",
      headers: headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }).then(function (res) {
      return res.text().then(function (text) {
        var json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch (e) {}
        if (!res.ok) {
          var err = new Error(String((json && (json.msg || json.error_description || json.message || json.error)) || "HTTP " + res.status));
          err.status = res.status;
          throw err;
        }
        return json;
      });
    });
  }

  /** Keeps Prism's own session from a sign-in reply; everything else is dropped. */
  function adopt(reply, previous) {
    if (!reply || typeof reply.access_token !== "string" || typeof reply.refresh_token !== "string" || !reply.user || typeof reply.user.id !== "string") {
      throw new Error("The sign-in reply wasn't what Prism expected");
    }
    var meta = reply.user.user_metadata || {};
    var claims = meta.custom_claims || {};
    return {
      userId: reply.user.id,
      name: String(claims.global_name || meta.full_name || meta.name || (previous && previous.name) || "your account").slice(0, 60),
      accessToken: reply.access_token,
      refreshToken: reply.refresh_token,
      expiresAt: Date.now() + (typeof reply.expires_in === "number" ? reply.expires_in : 3600) * 1000,
    };
  }

  function token() {
    var s = readSession();
    if (!s) return Promise.reject(new Error("Not signed in"));
    if (s.accessToken && s.expiresAt - Date.now() > 60000) return Promise.resolve(s);
    // One renewal at a time: a refresh token can only be used once, so
    // requests that start together share the same renewal.
    if (!renewing) {
      renewing = call("/auth/v1/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: s.refreshToken } }).then(
        function (reply) {
          renewing = null;
          var next = adopt(reply, s);
          writeSession(next);
          return next;
        },
        function (e) {
          renewing = null;
          if (e.status === 400 || e.status === 401 || e.status === 403) {
            writeSession(null);
            throw new Error("You've been signed out. Sign in again.");
          }
          throw e;
        },
      );
    }
    return renewing;
  }
  var renewing = null;

  // ------------------------------------------------------------ sign-in

  function base64url(bytes) {
    var s = "";
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function beginSignIn() {
    var raw = new Uint8Array(48);
    crypto.getRandomValues(raw);
    var verifier = base64url(raw);
    return crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)).then(function (hash) {
      localStorage.setItem(PENDING, JSON.stringify({ verifier: verifier, at: Date.now() }));
      location.href =
        BACKEND +
        "/auth/v1/authorize?provider=discord&redirect_to=" +
        encodeURIComponent(new URL("signed-in.html", location.href).href.split("?")[0].split("#")[0]) +
        "&code_challenge=" +
        base64url(new Uint8Array(hash)) +
        "&code_challenge_method=s256";
    });
  }

  /**
   * Called by signed-in.html. If this browser started a sign-in on the site in
   * the last ten minutes, finishes it here. Resolves true when signed in,
   * false when the code is meant for the app instead.
   */
  function finishWebSignIn(code) {
    var pending = null;
    try {
      pending = JSON.parse(localStorage.getItem(PENDING) || "null");
    } catch (e) {}
    localStorage.removeItem(PENDING);
    if (!pending || typeof pending.verifier !== "string" || Date.now() - (pending.at || 0) > 10 * 60 * 1000) return Promise.resolve(false);
    return call("/auth/v1/token?grant_type=pkce", { method: "POST", body: { auth_code: code, code_verifier: pending.verifier } }).then(function (reply) {
      writeSession(adopt(reply, null));
      return true;
    });
  }

  function rpc(name, args) {
    return token().then(function (s) {
      return call("/rest/v1/rpc/" + name, { method: "POST", token: s.accessToken, body: args || {} });
    });
  }

  window.PrismAccount = { finishWebSignIn: finishWebSignIn, beginSignIn: beginSignIn, readSession: readSession, rpc: rpc, signOutLocal: function () { writeSession(null); } };

  var root = document.getElementById("account");
  if (!root) return; // signed-in.html only needs the function above.

  // ------------------------------------------------------------ small DOM helpers

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (k === "text") node.textContent = v;
      else if (k === "class") node.className = v;
      else if (k.indexOf("on") === 0) node.addEventListener(k.slice(2), v);
      else if (v === true) node.setAttribute(k, "");
      else if (v !== false && v != null) node.setAttribute(k, v);
    });
    (children || []).forEach(function (c) {
      if (c) node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    });
    return node;
  }
  function row(label, children) {
    return el("div", { class: "row" }, [el("h2", { class: "label", text: label }), el("div", {}, children)]);
  }
  function check(label, checked, onChange, note) {
    var input = el("input", { type: "checkbox", onchange: function () { onChange(input.checked); } });
    input.checked = !!checked;
    return el("label", { class: "check" }, [input, el("span", {}, [label, note ? el("small", { text: note }) : null])]);
  }

  // ------------------------------------------------------------ state

  var PALETTE = [
    ["bg", "Background", "Chat and main screens"],
    ["secondary", "Secondary", "Sidebars and panels"],
    ["tertiary", "Deepest", "The darkest layer"],
    ["floating", "Floating", "Menus, sheets, pop-ups"],
    ["raised", "Raised", "Cards, inputs, the message box"],
    ["text", "Text", "Normal text and active icons"],
    ["muted", "Muted text", "Secondary text and idle icons"],
    ["accent", "Accent", "Buttons, switches, mentions"],
    ["link", "Links", ""],
    ["border", "Borders", "Dividers and outlines"],
  ];
  var DEFAULT_PALETTE = { bg: "#16212b", secondary: "#121b24", tertiary: "#0d141b", floating: "#1f2d3a", raised: "#1f2d3a", text: "#e3ecf2", muted: "#8fa3b3", accent: "#5fb3c9", link: "#8fc7ff", border: "#2a3b4a" };

  var session = readSession();
  var draft = null; // The settings being edited.
  var savedAt = null;
  var storeThemes = [];
  var storePlugins = [];
  var dirty = false;
  var status = "";
  var editing = null; // id of the own theme open in the editor
  var submissions = null; // what this account has sent to the store
  var publishNote = "";

  function blank() {
    return { v: 1, savedAt: "", app: "web", prefs: { theme: null, experiments: false, splash: true }, customThemes: [], plugins: [] };
  }
  function normalise(data) {
    var d = data && data.v === 1 ? data : blank();
    d.prefs = d.prefs && typeof d.prefs === "object" ? d.prefs : { theme: null, experiments: false, splash: true };
    d.customThemes = Array.isArray(d.customThemes) ? d.customThemes.filter(function (t) { return t && typeof t.id === "string" && t.palette; }) : [];
    d.plugins = Array.isArray(d.plugins) ? d.plugins.filter(function (p) { return p && typeof p.id === "string"; }) : [];
    d.plugins.forEach(function (p) { p.settings = p.settings && typeof p.settings === "object" ? p.settings : {}; });
    // Which of your own themes is which theme in the store: local id -> store id.
    d.published = d.published && typeof d.published === "object" && !Array.isArray(d.published) ? d.published : {};
    return d;
  }
  function touch() {
    dirty = true;
    status = "";
    render();
  }
  function allThemes() {
    var byId = {};
    storeThemes.forEach(function (t) { byId[t.id] = t; });
    draft.customThemes.forEach(function (t) { byId[t.id] = t; });
    return Object.keys(byId).map(function (id) { return byId[id]; });
  }
  function setTheme(id) {
    var theme = allThemes().filter(function (t) { return t.id === id; })[0];
    draft.prefs.theme = theme ? theme.id : null;
    if (theme) draft.prefs.themeData = theme;
    else delete draft.prefs.themeData;
  }

  // ------------------------------------------------------------ pages

  function swatches(p) {
    var s = el("span", { class: "sw", "aria-hidden": "true" });
    ["tertiary", "bg", "raised", "text", "accent"].forEach(function (k) {
      var i = el("i");
      i.style.background = p[k];
      s.appendChild(i);
    });
    return s;
  }

  function themeRows() {
    var current = draft.prefs.theme || "";
    var choice = function (id, name, by, palette) {
      var input = el("input", { type: "radio", name: "theme", onchange: function () { setTheme(id); touch(); } });
      input.checked = current === id;
      return el("label", { class: "check" }, [input, el("span", {}, [name, by ? el("small", { text: by }) : null]), palette ? swatches(palette) : null]);
    };
    var list = [choice("", "Discord's own colours", "", null)];
    allThemes()
      .sort(function (a, b) { return a.name.localeCompare(b.name); })
      .forEach(function (t) {
        var own = t.id.indexOf("my-") === 0;
        list.push(choice(t.id, t.name, own ? "Made by you" : (t.authors || []).join(", "), t.palette));
      });
    return list;
  }

  function preview(t) {
    var p = t.palette;
    var box = el("div", { class: "preview", "aria-hidden": "true" });
    box.style.background = p.bg;
    box.style.borderColor = p.border;
    if (t.background && /^https:\/\//.test(t.background.url || "")) {
      var dim = typeof t.background.dim === "number" ? t.background.dim : 0.5;
      var a = Math.round(dim * 255).toString(16);
      var veil = p.bg + (a.length < 2 ? "0" + a : a);
      box.style.backgroundImage = "linear-gradient(" + veil + "," + veil + '), url("' + encodeURI(t.background.url) + '")';
      box.style.backgroundSize = "cover";
      box.style.backgroundPosition = "center";
    }
    var line = function (text, colour) { var d = el("div", { text: text }); d.style.color = colour; return d; };
    box.appendChild(line("A message in " + (t.name || "your theme"), p.text));
    box.appendChild(line("Secondary text", p.muted));
    var link = line("A link", p.link);
    box.appendChild(link);
    var button = el("span", { class: "pbutton", text: "Button" });
    button.style.background = p.accent;
    box.appendChild(button);
    return box;
  }

  function editor(t) {
    var holder = el("div", { class: "editor" });
    var view = el("div");
    var redraw = function () { view.textContent = ""; view.appendChild(preview(t)); };
    redraw();
    var changed = function () { dirty = true; status = ""; redraw(); if (draft.prefs.theme === t.id) draft.prefs.themeData = t; updateSave(); };

    var name = el("input", { type: "text", value: t.name, maxlength: "60", "aria-label": "Theme name", oninput: function () { t.name = name.value; changed(); } });
    holder.appendChild(el("label", { class: "field" }, [el("span", { text: "Name" }), name]));
    holder.appendChild(view);

    var grid = el("div", { class: "colours" });
    PALETTE.forEach(function (slot) {
      var input = el("input", { type: "color", value: t.palette[slot[0]], oninput: function () { t.palette[slot[0]] = input.value; changed(); } });
      grid.appendChild(el("label", {}, [input, el("span", {}, [slot[1], slot[2] ? el("small", { text: slot[2] }) : null])]));
    });
    holder.appendChild(grid);

    var bg = t.background || { url: "", blur: 0, dim: 0.5 };
    var apply = function () {
      if (/^https:\/\/\S{4,500}$/.test(bg.url)) t.background = { url: bg.url, blur: bg.blur, dim: bg.dim };
      else delete t.background;
      changed();
    };
    var url = el("input", { type: "url", value: bg.url, placeholder: "https://… (leave empty for none)", "aria-label": "Background picture address", oninput: function () { bg.url = url.value.trim(); apply(); } });
    holder.appendChild(el("label", { class: "field" }, [el("span", { text: "Picture behind the chat" }), url]));
    var pick = function (label, options, value, set) {
      var select = el("select", { "aria-label": label, onchange: function () { set(Number(select.value)); apply(); } });
      options.forEach(function (o) {
        var option = el("option", { value: String(o[1]), text: o[0] });
        if (Math.abs(o[1] - value) < 0.001) option.selected = true;
        select.appendChild(option);
      });
      return el("label", { class: "field inline" }, [el("span", { text: label }), select]);
    };
    holder.appendChild(pick("Blur", [["Sharp", 0], ["Soft", 6], ["Blurred", 14]], bg.blur || 0, function (v) { bg.blur = v; }));
    holder.appendChild(pick("Dim", [["Light", 0.25], ["Medium", 0.5], ["Strong", 0.75]], typeof bg.dim === "number" ? bg.dim : 0.5, function (v) { bg.dim = v; }));
    holder.appendChild(el("p", { class: "note", text: "The picture is loaded from that address each time, so use one that will stay up. Pictures show on iPhone." }));
    holder.appendChild(el("button", { type: "button", class: "plain", text: "Done", onclick: function () { editing = null; render(); } }));
    return holder;
  }

  function ownThemes() {
    var out = [];
    if (!draft.customThemes.length) out.push(el("p", { class: "note", text: "None yet." }));
    draft.customThemes.forEach(function (t) {
      if (editing === t.id) return out.push(editor(t));
      out.push(
        el("div", { class: "line" }, [
          el("span", { class: "grow", text: t.name }),
          swatches(t.palette),
          el("button", { type: "button", class: "plain", text: "Edit", onclick: function () { editing = t.id; render(); } }),
          el("button", { type: "button", class: "plain", text: draft.published[t.id] ? "Send update" : "Publish", onclick: function () { publish(t); } }),
          el("button", { type: "button", class: "plain", text: "Delete", onclick: function () {
            if (!confirm('Delete "' + t.name + '"?')) return;
            draft.customThemes = draft.customThemes.filter(function (x) { return x !== t; });
            if (draft.prefs.theme === t.id) setTheme("");
            touch();
          } }),
        ]),
      );
    });
    out.push(
      el("button", { type: "button", class: "plain", text: "New theme", onclick: function () {
        var base = allThemes().filter(function (t) { return t.id === draft.prefs.theme; })[0];
        var id = "my-theme";
        for (var n = 2; allThemes().some(function (t) { return t.id === id; }); n++) id = "my-theme-" + n;
        var theme = { id: id, name: base ? "My " + base.name : "My theme", version: "1", authors: ["You"], palette: Object.assign({}, base ? base.palette : DEFAULT_PALETTE) };
        if (base && base.background) theme.background = Object.assign({}, base.background);
        draft.customThemes.push(theme);
        editing = id;
        touch();
      } }),
    );
    return out;
  }

  function pluginRows() {
    var out = [];
    var saved = {};
    draft.plugins.forEach(function (p) { saved[p.id] = p; });
    if (!storePlugins.length) out.push(el("p", { class: "note", text: "Couldn't load the plugin list. Plugins you already saved are kept as they are." }));
    storePlugins.forEach(function (m) {
      var mine = saved[m.id];
      var box = el("div", { class: "plugin" });
      box.appendChild(
        check(m.name, !!mine, function (on) {
          if (on) draft.plugins.push({ id: m.id, enabled: true, settings: {} });
          else draft.plugins = draft.plugins.filter(function (p) { return p.id !== m.id; });
          touch();
        }, m.description),
      );
      if (Array.isArray(m.privacy) && m.privacy.length) {
        var labels = el("ul", { class: "privacy", "aria-label": "What " + m.name + " does and can see" });
        m.privacy.slice(0, 12).forEach(function (l) {
          if (l && typeof l.title === "string") labels.appendChild(el("li", {}, [l.title, typeof l.detail === "string" ? el("small", { text: l.detail }) : null]));
        });
        var about = el("details", { class: "about" }, [el("summary", { text: "What it does and can see" }), labels]);
        box.appendChild(about);
      }
      if (mine) {
        var options = el("div", { class: "options" });
        options.appendChild(check("Switched on", mine.enabled !== false, function (on) { mine.enabled = on; touch(); }));
        (m.settings || []).forEach(function (s) {
          var value = Object.prototype.hasOwnProperty.call(mine.settings, s.key) ? mine.settings[s.key] : s.default;
          if (s.type === "switch") {
            options.appendChild(check(s.label, !!value, function (on) { mine.settings[s.key] = on; touch(); }, s.description));
          } else if (s.type === "select" && Array.isArray(s.options)) {
            var select = el("select", { "aria-label": s.label, onchange: function () { mine.settings[s.key] = s.options[select.selectedIndex].value; touch(); } });
            s.options.forEach(function (o) {
              var option = el("option", { text: String(o.label) });
              if (o.value === value) option.selected = true;
              select.appendChild(option);
            });
            options.appendChild(el("label", { class: "field inline" }, [el("span", { text: s.label }), select]));
          }
        });
        box.appendChild(options);
      }
      out.push(box);
    });
    draft.plugins
      .filter(function (p) { return storePlugins.length && !storePlugins.some(function (m) { return m.id === p.id; }); })
      .forEach(function (p) {
        out.push(el("div", { class: "line" }, [
          el("span", { class: "grow", text: p.id + " (no longer in the store)" }),
          el("button", { type: "button", class: "plain", text: "Remove", onclick: function () { draft.plugins = draft.plugins.filter(function (x) { return x !== p; }); touch(); } }),
        ]));
      });
    return out;
  }

  var STATUS = {
    pending: "Waiting for review",
    approved: "In the store",
    rejected: "Not accepted",
    withdrawn: "Withdrawn",
  };

  function loadSubmissions() {
    return rpc("my_themes").then(
      function (rows) { submissions = Array.isArray(rows) ? rows : []; },
      function () { submissions = null; },
    );
  }

  function publish(t) {
    var existing = draft.published[t.id] || null;
    var ask = existing
      ? 'Send this version of "' + t.name + '" for review? The one in the store stays until the new one is approved.'
      : 'Send "' + t.name + '" to the theme store? A person looks at it first. If it is accepted, anyone can use it, and it is credited to your Discord display name (' + session.name + ").";
    if (!confirm(ask)) return;
    publishNote = "Sending…";
    render();
    rpc("submit_theme", { theme: { name: t.name, palette: t.palette, background: t.background || null }, existing: existing })
      .then(function (reply) {
        draft.published[t.id] = reply.theme_id;
        dirty = true; // the link between your theme and the store's is part of your settings
        publishNote = '"' + t.name + '" was sent for review. Save changes to keep track of it.';
        return loadSubmissions();
      })
      .then(render, function (e) {
        // A theme withdrawn or removed earlier can't be updated: send it as new next time.
        if (existing && /not yours/.test(e.message)) delete draft.published[t.id];
        publishNote = "Couldn't send it: " + e.message;
        render();
      });
  }

  function submissionRows() {
    var out = [el("p", { class: "note", text: "Themes you've sent to the store. Each one is looked at by a person before it's listed, and shows your Discord display name as the author." })];
    if (publishNote) out.push(el("p", { class: "note", role: "status", text: publishNote }));
    if (submissions === null) out.push(el("p", { class: "note", text: "Couldn't load your submissions." }));
    else if (!submissions.length) out.push(el("p", { class: "note", text: "Nothing sent yet. Use Publish next to one of your themes." }));
    (submissions || []).forEach(function (s) {
      var state = STATUS[s.status] || s.status;
      if (s.status === "pending" && s.listed) state = "In the store; an update is waiting for review";
      if (s.status === "rejected" && s.listed) state = "In the store; the last update was not accepted";
      if (s.note) state += ": " + s.note;
      out.push(el("div", { class: "line" }, [
        el("span", { class: "grow" }, [s.name, el("small", { text: state })]),
        s.status !== "withdrawn" ? el("button", { type: "button", class: "plain", text: "Withdraw", onclick: function () {
          if (!confirm('Withdraw "' + s.name + '"? It is taken out of the store.')) return;
          rpc("withdraw_theme", { target: s.theme_id }).then(loadSubmissions).then(function () { publishNote = "Withdrawn."; render(); }, function (e) { publishNote = "Couldn't withdraw: " + e.message; render(); });
        } }) : null,
      ]));
    });
    return out;
  }

  var saveButton = null;
  var statusLine = null;
  function updateSave() {
    if (saveButton) saveButton.disabled = !dirty;
    if (statusLine) statusLine.textContent = status || (dirty ? "You have changes that aren't saved." : savedAt ? "Saved " + new Date(savedAt).toLocaleString() + "." : "Nothing saved to this account yet.");
  }

  function save() {
    saveButton.disabled = true;
    status = "Saving…";
    updateSave();
    token()
      .then(function (s) {
        draft.savedAt = new Date().toISOString();
        return call("/rest/v1/prism_settings?on_conflict=user_id", {
          method: "POST",
          token: s.accessToken,
          prefer: "resolution=merge-duplicates,return=minimal",
          body: { user_id: s.userId, data: draft, updated_at: draft.savedAt },
        });
      })
      .then(
        function () {
          savedAt = draft.savedAt;
          dirty = false;
          status = "Saved. On your phone, open Prism account and tap Load from account.";
          render();
        },
        function (e) {
          status = "Couldn't save: " + e.message;
          if (!readSession()) { session = null; draft = null; }
          render();
        },
      );
  }

  function render() {
    root.textContent = "";
    saveButton = statusLine = null;
    if (!session) {
      root.appendChild(el("p", { class: "intro", text: "Sign in to see and change the Prism settings saved to your account." }));
      root.appendChild(el("button", { type: "button", class: "primary", text: "Continue with Discord", onclick: function () { beginSignIn(); } }));
      root.appendChild(el("p", { class: "note", text: "This opens Discord's own authorisation page. Prism is told who you are and nothing more; it never sees your password. Signing in links your Discord account to Prism on Prism's server." }));
      if (status) root.appendChild(el("p", { class: "note", role: "status", text: status }));
      return;
    }
    if (!draft) {
      root.appendChild(el("p", { class: "note", role: "status", text: status || "Loading your settings…" }));
      return;
    }
    root.appendChild(row("Account", [
      el("p", { text: "Signed in as " + session.name + "." }),
      el("button", { type: "button", class: "plain", text: "Sign out", onclick: signOut }),
    ]));
    root.appendChild(row("Theme", themeRows()));
    root.appendChild(row("Your themes", ownThemes()));
    root.appendChild(row("Published", submissionRows()));
    root.appendChild(row("Plugins", pluginRows()));
    root.appendChild(row("Startup", [
      check("Startup screen", draft.prefs.splash !== false, function (on) { draft.prefs.splash = on; touch(); }),
      check("Discord experiments", !!draft.prefs.experiments, function (on) { draft.prefs.experiments = on; touch(); }, "Unlocks Discord's unfinished features. They can be unstable."),
    ]));
    saveButton = el("button", { type: "button", class: "primary", text: "Save changes", onclick: save });
    statusLine = el("p", { class: "note", role: "status" });
    root.appendChild(row("Save", [
      saveButton,
      statusLine,
      el("p", { class: "note", text: "Saving here replaces what your account holds. Your phone doesn't change until you tap Load from account there." }),
      el("button", { type: "button", class: "plain", text: "Delete saved settings", onclick: remove }),
    ]));
    updateSave();
  }

  function signOut() {
    if (dirty && !confirm("Sign out without saving your changes?")) return;
    var s = readSession();
    writeSession(null);
    session = null;
    draft = null;
    dirty = false;
    status = "Signed out.";
    render();
    if (s) call("/auth/v1/logout", { method: "POST", token: s.accessToken }).catch(function () {});
  }

  function remove() {
    if (!confirm("Delete the settings saved to your account? Settings on your phone stay.")) return;
    token()
      .then(function (s) { return call("/rest/v1/prism_settings?user_id=eq." + encodeURIComponent(s.userId), { method: "DELETE", token: s.accessToken }); })
      .then(
        function () { draft = blank(); savedAt = null; dirty = false; status = "Deleted."; render(); },
        function (e) { status = "Couldn't delete: " + e.message; render(); },
      );
  }

  function getJSON(url) {
    return fetch(url, { cache: "no-store" }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
  }

  function start() {
    render();
    if (!session) return;
    Promise.all([
      token().then(function (s) {
        session = s;
        return call("/rest/v1/prism_settings?select=data,updated_at&user_id=eq." + encodeURIComponent(s.userId), { token: s.accessToken });
      }),
      getJSON(STORE + "themes/index.json").catch(function () { return []; }),
      getJSON(STORE + "plugins/index.json").catch(function () { return []; }),
      loadSubmissions(),
    ]).then(
      function (results) {
        var rows = results[0];
        storeThemes = (Array.isArray(results[1]) ? results[1] : []).filter(function (t) { return t && typeof t.id === "string" && t.palette; });
        storePlugins = (Array.isArray(results[2]) ? results[2] : []).filter(function (m) { return m && typeof m.id === "string" && typeof m.name === "string"; });
        var saved = Array.isArray(rows) && rows[0] ? rows[0] : null;
        draft = normalise(saved ? saved.data : null);
        savedAt = saved ? saved.data.savedAt || saved.updated_at : null;
        render();
      },
      function (e) {
        if (!readSession()) session = null;
        status = e.message;
        render();
      },
    );
  }

  window.addEventListener("beforeunload", function (e) {
    if (dirty) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  start();
})();
