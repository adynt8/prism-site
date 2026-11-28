// The reviewer's page: themes waiting to be listed. Only reviewer accounts
// get anything from the backend here; for everyone else it says so.
(function () {
  "use strict";
  var A = window.PrismAccount;
  var root = document.getElementById("review");
  var note = "";

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "text") node.textContent = attrs[k];
      else if (k === "class") node.className = attrs[k];
      else if (k.indexOf("on") === 0) node.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] != null && attrs[k] !== false) node.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c) node.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return node;
  }

  var SLOTS = ["tertiary", "secondary", "bg", "raised", "floating", "border", "muted", "text", "link", "accent"];

  function card(item) {
    var t = item.data || {};
    var p = t.palette || {};
    var box = el("div", { class: "editor" });
    var state = item.status === "pending" ? (item.listed ? "Update waiting" : "New, waiting") : item.status === "approved" ? "Listed" : "Not accepted" + (item.listed ? " (an older version is listed)" : "");
    box.appendChild(el("p", {}, [el("b", { text: t.name || "(no name)" }), " by " + item.author + " · " + state]));
    box.appendChild(el("p", { class: "note", text: "id " + item.theme_id + " · " + new Date(item.updated_at).toLocaleString() + (item.note ? " · note: " + item.note : "") }));

    var preview = el("div", { class: "preview" });
    preview.style.background = p.bg;
    preview.style.borderColor = p.border;
    [["A message in this theme", p.text], ["Secondary text", p.muted], ["A link", p.link]].forEach(function (l) {
      var d = el("div", { text: l[0] });
      d.style.color = l[1];
      preview.appendChild(d);
    });
    var button = el("span", { class: "pbutton", text: "Button" });
    button.style.background = p.accent;
    preview.appendChild(button);
    box.appendChild(preview);

    var strip = el("span", { class: "sw" });
    SLOTS.forEach(function (k) { var i = el("i", { title: k + " " + p[k] }); i.style.background = p[k]; i.style.width = "26px"; strip.appendChild(i); });
    box.appendChild(strip);

    if (t.background && t.background.url) {
      box.appendChild(el("p", { class: "note", text: "Background picture (blur " + t.background.blur + ", dim " + t.background.dim + "). Look at it before approving:" }));
      box.appendChild(el("p", { class: "note" }, [el("code", { text: t.background.url })]));
      var show = el("button", { type: "button", class: "plain", text: "Load the picture", onclick: function () {
        var img = el("img", { src: t.background.url, alt: "", referrerpolicy: "no-referrer" });
        img.style.cssText = "display:block;max-width:100%;max-height:320px;margin-top:10px;border:1px solid #1b1a17";
        show.replaceWith(img);
      } });
      box.appendChild(show);
    }

    var why = el("input", { type: "text", placeholder: "Reason (shown to the author)", maxlength: "300", "aria-label": "Reason" });
    box.appendChild(el("label", { class: "field" }, [el("span", { text: "If not accepting" }), why]));
    var act = function (decision) {
      return function () {
        A.rpc("review_theme", { target: item.theme_id, decision: decision, reviewer_note: why.value.trim() || null, seen: item.updated_at }).then(
          function () { note = t.name + ": " + { approve: "approved", reject: "not accepted", remove: "removed from the store" }[decision] + "."; load(); },
          function (e) { note = "Couldn't do that: " + e.message; render(lastItems); },
        );
      };
    };
    var actions = el("div", { class: "line" });
    if (item.status === "pending") actions.appendChild(el("button", { type: "button", class: "primary", text: "Approve", onclick: act("approve") }));
    if (item.status === "pending") actions.appendChild(el("button", { type: "button", class: "plain", text: "Don't accept", onclick: act("reject") }));
    if (item.listed) actions.appendChild(el("button", { type: "button", class: "plain", text: "Remove from the store", onclick: function () { if (confirm("Remove " + t.name + " from the store?")) act("remove")(); } }));
    box.appendChild(actions);
    return box;
  }

  var lastItems = [];
  function render(items) {
    lastItems = items;
    root.textContent = "";
    if (note) root.appendChild(el("p", { class: "note", role: "status", text: note }));
    var waiting = items.filter(function (i) { return i.status === "pending"; });
    var rest = items.filter(function (i) { return i.status !== "pending"; });
    root.appendChild(el("p", { class: "intro", text: waiting.length ? waiting.length + " waiting." : "Nothing is waiting." }));
    root.appendChild(el("p", { class: "note", text: "Approved themes reach the store the next time it syncs, within about half an hour." }));
    waiting.forEach(function (i) { root.appendChild(card(i)); });
    if (rest.length) root.appendChild(el("h2", { class: "label", text: "Already looked at" }));
    rest.forEach(function (i) { root.appendChild(card(i)); });
  }

  function load() {
    if (!A.readSession()) {
      root.textContent = "";
      root.appendChild(el("p", { class: "intro", text: "Sign in on the account page first." }));
      root.appendChild(el("p", {}, [el("a", { href: "account.html", text: "Go to your account" })]));
      return;
    }
    A.rpc("review_queue").then(
      function (rows) { render(Array.isArray(rows) ? rows : []); },
      function (e) {
        root.textContent = "";
        root.appendChild(el("p", { class: "intro", text: /Reviewers only/.test(e.message) ? "This page is for Pillar's reviewers." : "Couldn't load the queue: " + e.message }));
      },
    );
  }
  load();
})();
