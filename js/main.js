(function () {
  "use strict";

  var PRODUCT_PRICE = 7000;
  var currentLang = "fr";
  var CAPI_ENDPOINT = "/.netlify/functions/capi-event";
  var CART_ENDPOINT = "/.netlify/functions/cart-event";
  var CART_SESSION_KEY = "lhk_cart_id";
  var abandonedCartCaptured = false;

  function formatDA(n, lang) {
    var num = n.toLocaleString("fr-FR");
    return lang === "ar" ? num + " دج" : num + " DA";
  }

  function updateStaticPrices() {
    var heroPrice = document.getElementById("heroCtaPrice");
    var specsPrice = document.getElementById("specsPrice");
    if (heroPrice) heroPrice.textContent = formatDA(PRODUCT_PRICE, currentLang);
    if (specsPrice) specsPrice.textContent = formatDA(PRODUCT_PRICE, currentLang);
  }

  /* ---------- Wilaya select ---------- */

  function populateWilayaSelect() {
    var select = document.getElementById("wilaya");
    if (!select || typeof DELIVERY_RATES === "undefined") return;

    var previousValue = select.value;

    while (select.options.length > 1) {
      select.remove(1);
    }

    DELIVERY_RATES.forEach(function (entry) {
      var opt = document.createElement("option");
      opt.value = entry.fr;
      opt.dataset.domicile = entry.domicile;
      opt.dataset.bureau = entry.bureau === null ? "" : entry.bureau;
      opt.textContent = currentLang === "ar" ? entry.ar : entry.fr;
      select.appendChild(opt);
    });

    if (previousValue) select.value = previousValue;
  }

  function getSelectedDeliveryType() {
    var checked = document.querySelector('input[name="deliveryType"]:checked');
    return checked ? checked.value : "domicile";
  }

  function updateRecap() {
    var select = document.getElementById("wilaya");
    var shippingEl = document.getElementById("recapShipping");
    var totalEl = document.getElementById("recapTotal");
    var productEl = document.getElementById("recapProduct");
    var note = document.getElementById("bureauUnavailableNote");
    if (!select || !shippingEl || !totalEl) return;

    if (productEl) productEl.textContent = formatDA(PRODUCT_PRICE, currentLang);

    var opt = select.options[select.selectedIndex];
    var deliveryType = getSelectedDeliveryType();
    var dash = currentLang === "ar" ? "— دج" : "— DA";

    if (!opt || !opt.value) {
      shippingEl.textContent = dash;
      totalEl.textContent = dash;
      if (note) note.hidden = true;
      return;
    }

    var domicilePrice = parseInt(opt.dataset.domicile, 10);
    var bureauPrice = opt.dataset.bureau ? parseInt(opt.dataset.bureau, 10) : null;

    if (deliveryType === "bureau") {
      if (bureauPrice === null) {
        if (note) note.hidden = false;
        shippingEl.textContent = dash;
        totalEl.textContent = dash;
        return;
      }
      if (note) note.hidden = true;
      shippingEl.textContent = formatDA(bureauPrice, currentLang);
      totalEl.textContent = formatDA(PRODUCT_PRICE + bureauPrice, currentLang);
    } else {
      if (note) note.hidden = true;
      shippingEl.textContent = formatDA(domicilePrice, currentLang);
      totalEl.textContent = formatDA(PRODUCT_PRICE + domicilePrice, currentLang);
    }
  }

  function initOrderCalculator() {
    var select = document.getElementById("wilaya");
    if (select) select.addEventListener("change", updateRecap);

    var radios = document.querySelectorAll('input[name="deliveryType"]');
    radios.forEach(function (radio) {
      radio.addEventListener("change", updateRecap);
    });
  }

  /* ---------- Helpers : UUID, cookies, Meta CAPI ---------- */

  function generateUUID() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      var v = c === "x" ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function getCookie(name) {
    var match = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
    return match ? decodeURIComponent(match[1]) : null;
  }

  function getOrCreateCartSessionId() {
    var id = sessionStorage.getItem(CART_SESSION_KEY);
    if (!id) {
      id = generateUUID();
      sessionStorage.setItem(CART_SESSION_KEY, id);
    }
    return id;
  }

  function sendCapiEvent(eventName, eventId, extra) {
    if (!window.fetch) return;
    var body = {
      eventName: eventName,
      eventId: eventId,
      eventSourceUrl: window.location.href,
      clientUserAgent: navigator.userAgent,
      fbp: getCookie("_fbp"),
      fbc: getCookie("_fbc"),
      currency: "DZD",
    };
    for (var key in extra) {
      if (Object.prototype.hasOwnProperty.call(extra, key)) body[key] = extra[key];
    }
    fetch(CAPI_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
      .then(function (res) {
        // fetch ne rejette pas sur un statut 4xx/5xx : on lit la réponse
        // pour que les refus de Meta soient visibles dans la console.
        return res.json().then(function (data) {
          if (!res.ok) {
            console.warn("[Meta CAPI] " + eventName + " refusé (" + res.status + ") :", data);
          } else {
            console.log("[Meta CAPI] " + eventName + " accepté :", data);
          }
        });
      })
      .catch(function (err) {
        console.warn("[Meta CAPI] envoi échoué :", err);
      });
  }

  /* ---------- Panier abandonné (capturé dès la saisie du téléphone) ---------- */

  var abandonedCartRowCreated = false;

  function captureAbandonedCart() {
    var phoneEl = document.getElementById("phone");
    var phone = phoneEl ? phoneEl.value.trim() : "";
    var digits = phone.replace(/\D/g, "");
    if (digits.length < 8) return;

    var fullNameEl = document.getElementById("fullName");
    var wilayaEl = document.getElementById("wilaya");
    var communeEl = document.getElementById("commune");

    var cartId = getOrCreateCartSessionId();

    // L'écriture passe par la fonction serverless (clé service_role côté serveur).
    // Le rôle public n'a plus aucun droit d'écriture sur `abandoned_carts`.
    fetch(CART_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cartId: cartId,
        phone: phone,
        fullName: fullNameEl && fullNameEl.value.trim() ? fullNameEl.value.trim() : null,
        wilaya: wilayaEl && wilayaEl.value ? wilayaEl.value : null,
        commune: communeEl && communeEl.value.trim() ? communeEl.value.trim() : null,
      }),
    })
      .then(function (res) {
        if (!res.ok) {
          console.warn("[Panier abandonné] échec de l'enregistrement :", res.status);
          return;
        }
        abandonedCartRowCreated = true;
        abandonedCartCaptured = true;
      })
      .catch(function (err) {
        console.warn("[Panier abandonné] envoi échoué :", err);
      });
  }

  function initAbandonedCartCapture() {
    var phoneEl = document.getElementById("phone");
    var fullNameEl = document.getElementById("fullName");
    var wilayaEl = document.getElementById("wilaya");
    var communeEl = document.getElementById("commune");

    if (phoneEl) phoneEl.addEventListener("blur", captureAbandonedCart);
    if (fullNameEl) fullNameEl.addEventListener("blur", captureAbandonedCart);
    if (wilayaEl) wilayaEl.addEventListener("change", captureAbandonedCart);
    if (communeEl) communeEl.addEventListener("blur", captureAbandonedCart);
  }

  /* ---------- FAQ accordion ---------- */

  function initFaq() {
    var questions = document.querySelectorAll(".faq-question");
    questions.forEach(function (btn) {
      btn.addEventListener("click", function () {
        var answer = btn.nextElementSibling;
        var isOpen = btn.getAttribute("aria-expanded") === "true";

        questions.forEach(function (other) {
          other.setAttribute("aria-expanded", "false");
          other.nextElementSibling.style.maxHeight = null;
        });

        if (!isOpen) {
          btn.setAttribute("aria-expanded", "true");
          answer.style.maxHeight = answer.scrollHeight + "px";
        }
      });
    });
  }

  /* ---------- Order form submit ---------- */

  function initOrderForm() {
    var form = document.getElementById("orderForm");
    if (!form) return;

    form.addEventListener("submit", function (e) {
      e.preventDefault();

      var wilayaSelect = document.getElementById("wilaya");
      var wilaya = wilayaSelect.value;
      var commune = document.getElementById("commune").value.trim();
      var name = document.getElementById("fullName").value.trim();
      var phone = document.getElementById("phone").value.trim();
      var deliveryType = getSelectedDeliveryType();

      if (!wilaya) {
        alert(currentLang === "ar" ? "يرجى اختيار ولايتك لحساب سعر التوصيل." : "Merci de sélectionner votre wilaya pour calculer les frais de livraison.");
        return;
      }

      var opt = wilayaSelect.options[wilayaSelect.selectedIndex];
      var domicilePrice = parseInt(opt.dataset.domicile, 10) || 0;
      var bureauPrice = opt.dataset.bureau ? parseInt(opt.dataset.bureau, 10) : null;

      if (deliveryType === "bureau" && bureauPrice === null) {
        alert(currentLang === "ar" ? "التوصيل للمكتب غير متوفر لهذه الولاية." : "Le retrait en bureau n'est pas disponible pour cette wilaya.");
        return;
      }

      var shippingPrice = deliveryType === "bureau" ? bureauPrice : domicilePrice;
      var total = PRODUCT_PRICE + shippingPrice;

      var submitBtn = form.querySelector('button[type="submit"]');
      if (submitBtn) submitBtn.disabled = true;

      var orderId = generateUUID();
      var cartId = sessionStorage.getItem(CART_SESSION_KEY);

      var finalize = function () {
        // L'événement Lead (Pixel + CAPI) est déclenché sur merci.html, une fois la
        // page stable — le déclencher juste avant une redirection risque de faire
        // annuler la requête par le navigateur avant qu'elle ne parte.
        sessionStorage.setItem(
          "lhk_pending_lead",
          JSON.stringify({
            orderId: orderId,
            fullName: name,
            phone: phone,
            wilaya: wilaya,
            commune: commune,
            productPrice: PRODUCT_PRICE,
            shippingPrice: shippingPrice,
            total: total,
            lang: currentLang,
          })
        );
        sessionStorage.removeItem(CART_SESSION_KEY);
        window.location.href = "merci.html" + (currentLang === "ar" ? "?lang=ar" : "");
      };

      if (!window.sbClient) {
        finalize();
        return;
      }

      window.sbClient
        .from("orders")
        .insert({
          id: orderId,
          full_name: name,
          phone: phone,
          wilaya: wilaya,
          commune: commune,
          delivery_type: deliveryType,
          product_price: PRODUCT_PRICE,
          shipping_price: shippingPrice,
          total: total,
          lead_event_id: "lead_" + orderId,
          fbp: getCookie("_fbp"),
          fbc: getCookie("_fbc"),
          event_source_url: window.location.href,
          client_user_agent: navigator.userAgent,
          abandoned_cart_id: abandonedCartCaptured && cartId ? cartId : null,
        })
        .then(function (res) {
          if (res.error) {
            console.warn("[Commande] échec de l'enregistrement :", res.error.message);
          } else if (abandonedCartCaptured && cartId) {
            fetch(CART_ENDPOINT, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ cartId: cartId, orderId: orderId }),
            }).catch(function (err) {
              console.warn("[Panier abandonné] conversion non enregistrée :", err);
            });
          }
          finalize();
        });
    });
  }

  /* ---------- Header hide on scroll ---------- */

  function initHeaderScroll() {
    var header = document.getElementById("siteHeader");
    if (!header) return;

    var lastScrollY = window.scrollY;
    var threshold = 80;

    window.addEventListener("scroll", function () {
      var currentScrollY = window.scrollY;

      if (currentScrollY <= threshold) {
        header.classList.remove("header-hidden");
      } else if (currentScrollY > lastScrollY) {
        header.classList.add("header-hidden");
      } else if (currentScrollY < lastScrollY) {
        header.classList.remove("header-hidden");
      }

      lastScrollY = currentScrollY;
    }, { passive: true });
  }

  /* ---------- Language toggle ---------- */

  function applyLanguage(lang) {
    currentLang = lang;
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
    document.body.classList.toggle("lang-ar", lang === "ar");

    document.querySelectorAll("[data-i18n]").forEach(function (el) {
      var key = el.getAttribute("data-i18n");
      var entry = TRANSLATIONS[key];
      if (entry) el.textContent = entry[lang];
    });

    var langToggle = document.getElementById("langToggle");
    if (langToggle) langToggle.textContent = lang === "ar" ? "FR" : "عربي";

    populateWilayaSelect();
    updateRecap();
    updateStaticPrices();

    var whatsappLinks = document.querySelectorAll('a[href*="wa.me/213562787649"]');
    var encodedMessage = encodeURIComponent(WHATSAPP_MESSAGE[lang]);
    whatsappLinks.forEach(function (link) {
      var base = link.href.split("?")[0];
      link.href = base + "?text=" + encodedMessage;
    });
  }

  function initLangToggle() {
    var btn = document.getElementById("langToggle");
    if (!btn) return;
    btn.addEventListener("click", function () {
      applyLanguage(currentLang === "fr" ? "ar" : "fr");
    });
  }

  /* ---------- Page de remerciement ---------- */

  function initMerciConfirmation() {
    var recapEl = document.getElementById("merciRecap");
    if (!recapEl) return; // pas sur merci.html

    var params = new URLSearchParams(window.location.search);
    if (params.get("lang") === "ar") applyLanguage("ar");

    var raw = sessionStorage.getItem("lhk_pending_lead");
    var data = null;
    if (raw) {
      try {
        data = JSON.parse(raw);
      } catch (e) {
        data = null;
      }
      sessionStorage.removeItem("lhk_pending_lead"); // évite un doublon au rechargement
    }

    if (!data) {
      var h1 = document.getElementById("merciH1");
      var p = document.getElementById("merciP");
      if (h1) {
        h1.setAttribute("data-i18n", "merci.genericH1");
        h1.textContent = TRANSLATIONS["merci.genericH1"][currentLang];
      }
      if (p) {
        p.setAttribute("data-i18n", "merci.genericP");
        p.textContent = TRANSLATIONS["merci.genericP"][currentLang];
      }
      return;
    }

    var nameEl = document.getElementById("merciName");
    var addressEl = document.getElementById("merciAddress");
    var productEl = document.getElementById("merciProduct");
    var shippingEl = document.getElementById("merciShipping");
    var totalEl = document.getElementById("merciTotal");

    if (nameEl) nameEl.textContent = data.fullName || "";
    if (addressEl) addressEl.textContent = [data.commune, data.wilaya].filter(Boolean).join(", ");
    if (productEl) productEl.textContent = formatDA(data.productPrice, data.lang);
    if (shippingEl) shippingEl.textContent = formatDA(data.shippingPrice, data.lang);
    if (totalEl) totalEl.textContent = formatDA(data.total, data.lang);
    recapEl.hidden = false;

    if (typeof fbq === "function") {
      fbq("track", "Lead", {}, { eventID: "lead_" + data.orderId });
    }
    sendCapiEvent("Lead", "lead_" + data.orderId, {
      fullName: data.fullName,
      phone: data.phone,
      wilaya: data.wilaya,
      // Valeur produit seule, hors frais de livraison : voir dashboard.js
      value: data.productPrice,
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    populateWilayaSelect();
    initOrderCalculator();
    initAbandonedCartCapture();
    initFaq();
    initOrderForm();
    initHeaderScroll();
    initLangToggle();
    updateRecap();
    updateStaticPrices();
    initMerciConfirmation();
  });
})();
