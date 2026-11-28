  // The palettes Pillar ships: darkest background to accent.
  var THEMES = [
    ["Rosé Pine", ["#14121f", "#1f1d2e", "#191724", "#26233a", "#908caa", "#e0def4", "#9ccfd8", "#c4a7e7"]],
    ["Catppuccin Mocha", ["#11111b", "#181825", "#1e1e2e", "#313244", "#a6adc8", "#cdd6f4", "#89b4fa", "#cba6f7"]],
    ["Nord", ["#242933", "#2a2f3a", "#2e3440", "#3b4252", "#a3adbf", "#eceff4", "#81a1c1", "#88c0d0"]],
    ["Dracula", ["#191a21", "#21222c", "#282a36", "#44475a", "#a9abb9", "#f8f8f2", "#8be9fd", "#bd93f9"]],
    ["Midnight", ["#000000", "#060608", "#000000", "#131318", "#8e8e99", "#ececf1", "#7fa8ff", "#8b7bff"]]
  ];
  var host = document.getElementById("swatches");
  THEMES.forEach(function (t) {
    var name = document.createElement("span");
    name.textContent = t[0];
    var bar = document.createElement("div");
    bar.setAttribute("role", "img");
    bar.setAttribute("aria-label", t[0] + " colours");
    t[1].forEach(function (c) {
      var i = document.createElement("i");
      i.style.background = c;
      bar.appendChild(i);
    });
    host.appendChild(name);
    host.appendChild(bar);
  });
