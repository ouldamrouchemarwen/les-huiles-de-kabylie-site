(function () {
  "use strict";

  function showError(message) {
    var el = document.getElementById("loginError");
    if (!el) return;
    el.textContent = message;
    el.classList.add("visible");
  }

  async function redirectIfLoggedIn() {
    if (!window.sbClient) return;
    var { data } = await window.sbClient.auth.getSession();
    if (data && data.session) {
      window.location.href = "dashboard.html";
    }
  }

  function initLoginForm() {
    var form = document.getElementById("loginForm");
    if (!form) return;

    form.addEventListener("submit", async function (e) {
      e.preventDefault();

      if (!window.sbClient) {
        showError("Configuration Supabase manquante (voir SETUP.md).");
        return;
      }

      var email = document.getElementById("email").value.trim();
      var password = document.getElementById("password").value;
      var btn = document.getElementById("loginBtn");

      btn.disabled = true;
      btn.textContent = "Connexion...";
      document.getElementById("loginError").classList.remove("visible");

      var { error } = await window.sbClient.auth.signInWithPassword({ email: email, password: password });

      if (error) {
        showError("Identifiants incorrects ou compte inexistant.");
        btn.disabled = false;
        btn.textContent = "Se connecter";
        return;
      }

      window.location.href = "dashboard.html";
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    redirectIfLoggedIn();
    initLoginForm();
  });
})();
