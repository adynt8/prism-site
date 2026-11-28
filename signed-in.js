  (function () {
    var query = new URLSearchParams(location.search);
    var code = query.get("code") || "";
    var error = query.get("error_description") || query.get("error") || "";
    // Take the code out of the address bar and history once it's on the page.
    try { history.replaceState(null, "", location.pathname); } catch (e) {}
    var showCode = function () {
      document.getElementById("code").textContent = code;
      document.getElementById("ok").hidden = false;
    };
    if (/^[A-Za-z0-9-]{8,200}$/.test(code)) {
      // A sign-in started on this site finishes here; one started in the app shows its code.
      window.PrismAccount.finishWebSignIn(code).then(
        function (done) {
          if (done) location.replace("account.html");
          else showCode();
        },
        function () {
          // Not this browser's sign-in after all: it belongs to the app.
          showCode();
        }
      );
      document.getElementById("copy").addEventListener("click", function () {
        var said = document.getElementById("copied");
        var done = function () { said.textContent = "Copied."; };
        var manual = function () { said.textContent = "Press and hold the code to copy it."; };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(code).then(done, manual);
        else manual();
      });
    } else {
      if (error) document.getElementById("why").textContent = "Sign-in was cancelled or refused: " + error.slice(0, 200);
      document.getElementById("bad").hidden = false;
    }
  })();
