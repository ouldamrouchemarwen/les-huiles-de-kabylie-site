(function () {
  "use strict";

  var CAPI_ENDPOINT = "/.netlify/functions/capi-event";

  var STATUS_LABELS = {
    en_attente: "En attente",
    confirmee: "Confirmée",
    en_livraison: "En livraison",
    livree: "Livrée",
    annulee: "Annulée",
    retour: "Retour",
  };
  var STATUS_ORDER = ["en_attente", "confirmee", "en_livraison", "livree", "annulee", "retour"];

  var allOrders = [];
  var currentStatusFilter = "all";
  var searchQuery = "";
  var toastTimer = null;
  // Identifiants des commandes cochées. Vidé dès qu'on change de filtre ou de
  // recherche : on ne doit jamais pouvoir supprimer une ligne qu'on ne voit pas.
  var selectedIds = new Set();

  /* ---------- Utils ---------- */

  function formatDA(n) {
    return Math.round(n || 0).toLocaleString("fr-FR") + " DA";
  }

  function formatDate(iso) {
    var d = new Date(iso);
    return d.toLocaleDateString("fr-FR") + " " + d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  }

  function showToast(message, isError) {
    var el = document.getElementById("toast");
    if (!el) return;
    el.textContent = message;
    el.classList.toggle("error", !!isError);
    el.classList.add("visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.remove("visible");
    }, 3500);
  }

  function whatsappHref(phone, message) {
    var digits = String(phone || "").replace(/\D/g, "");
    if (digits.startsWith("0")) digits = "213" + digits.slice(1);
    else if (!digits.startsWith("213")) digits = "213" + digits;
    return "https://wa.me/" + digits + "?text=" + encodeURIComponent(message);
  }

  /* ---------- Auth ---------- */

  async function requireAuth() {
    if (!window.sbClient) {
      showToast("Configuration Supabase manquante (voir SETUP.md).", true);
      return false;
    }
    var { data } = await window.sbClient.auth.getSession();
    if (!data || !data.session) {
      window.location.href = "index.html";
      return false;
    }
    var emailEl = document.getElementById("userEmail");
    if (emailEl) emailEl.textContent = data.session.user.email || "";
    return true;
  }

  function initLogout() {
    var btn = document.getElementById("logoutBtn");
    if (!btn) return;
    btn.addEventListener("click", async function () {
      await window.sbClient.auth.signOut();
      window.location.href = "index.html";
    });
  }

  /* ---------- Meta CAPI (Purchase, déclenché à la confirmation) ---------- */

  function sendPurchaseCapiEvent(order) {
    if (!window.fetch) return Promise.resolve();
    var eventId = order.purchase_event_id || order.id + "-purchase";
    return fetch(CAPI_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        eventName: "Purchase",
        eventId: eventId,
        fullName: order.full_name,
        phone: order.phone,
        wilaya: order.wilaya,
        // Valeur produit seule : les frais de livraison sont reverses au
        // transporteur, les inclure gonflerait le ROAS et fausserait
        // l'apprentissage de l'algorithme Meta.
        value: (Number(order.product_price) || 0) * (Number(order.quantity) || 1),
        currency: "DZD",
        eventSourceUrl: order.event_source_url || window.location.origin,
        fbp: order.fbp,
        fbc: order.fbc,
      }),
    })
      .then(function (res) {
        // fetch ne rejette pas sur un statut 4xx/5xx. Sans cette lecture, un refus
        // de Meta (token expire, charge invalide) passait pour un succes : la
        // commande etait marquee "envoyee" et l'evenement perdu definitivement.
        return res.json().then(function (data) {
          if (!res.ok) {
            console.warn("[Meta CAPI] Purchase refuse (" + res.status + ") :", data);
            return null;
          }
          console.log("[Meta CAPI] Purchase accepte :", data);
          return eventId;
        });
      })
      .catch(function (err) {
        console.warn("[Meta CAPI] Purchase échoué :", err);
        return null;
      });
  }

  /* ---------- Stock ---------- */

  var currentStock = 0;

  async function loadStock() {
    var { data, error } = await window.sbClient.from("product_stock").select("*").eq("id", 1).single();
    if (error) {
      showToast("Impossible de charger le stock.", true);
      return;
    }
    currentStock = data.stock_quantity;
    document.getElementById("stockValue").textContent = currentStock;
    document.getElementById("stockValue").classList.toggle("stock-low", currentStock <= 5);
    document.getElementById("stockInput").value = currentStock;
  }

  async function adjustStock(delta) {
    var newValue = Math.max(0, currentStock + delta);
    var { error } = await window.sbClient.from("product_stock").update({ stock_quantity: newValue }).eq("id", 1);
    if (error) {
      console.warn("[Stock] ajustement échoué :", error.message);
      return;
    }
    currentStock = newValue;
    document.getElementById("stockValue").textContent = currentStock;
    document.getElementById("stockValue").classList.toggle("stock-low", currentStock <= 5);
    document.getElementById("stockInput").value = currentStock;
  }

  function initStockPanel() {
    document.getElementById("saveStockBtn").addEventListener("click", async function () {
      var val = parseInt(document.getElementById("stockInput").value, 10);
      if (isNaN(val) || val < 0) {
        showToast("Quantité invalide.", true);
        return;
      }
      var { error } = await window.sbClient.from("product_stock").update({ stock_quantity: val }).eq("id", 1);
      if (error) {
        showToast("Échec de la mise à jour du stock.", true);
        return;
      }
      currentStock = val;
      document.getElementById("stockValue").textContent = currentStock;
      document.getElementById("stockValue").classList.toggle("stock-low", currentStock <= 5);
      showToast("Stock mis à jour : " + currentStock + " unités.");
    });
  }

  /* ---------- Orders ---------- */

  async function loadOrders() {
    var { data, error } = await window.sbClient.from("orders").select("*").order("created_at", { ascending: false });
    if (error) {
      document.getElementById("ordersTableBody").innerHTML =
        '<tr><td colspan="7" class="empty-state">Erreur de chargement des commandes.</td></tr>';
      return;
    }
    allOrders = data || [];
    renderKPIs();
    renderOrders();
  }

  function renderKPIs() {
    var counts = { en_attente: 0, confirmee: 0, en_livraison: 0, livree: 0, annulee: 0, retour: 0 };
    var ca = 0;
    allOrders.forEach(function (o) {
      if (counts.hasOwnProperty(o.status)) counts[o.status]++;
      if (o.status === "livree") ca += Number(o.total) || 0;
    });
    document.getElementById("kpiTotal").textContent = allOrders.length;
    document.getElementById("kpiEnAttente").textContent = counts.en_attente;
    document.getElementById("kpiConfirmee").textContent = counts.confirmee;
    document.getElementById("kpiEnLivraison").textContent = counts.en_livraison;
    document.getElementById("kpiLivree").textContent = counts.livree;
    document.getElementById("kpiCA").textContent = formatDA(ca);
  }

  function getFilteredOrders() {
    var q = searchQuery.trim().toLowerCase();
    return allOrders.filter(function (o) {
      if (currentStatusFilter !== "all" && o.status !== currentStatusFilter) return false;
      if (!q) return true;
      return (
        (o.full_name || "").toLowerCase().indexOf(q) !== -1 ||
        (o.phone || "").toLowerCase().indexOf(q) !== -1 ||
        (o.wilaya || "").toLowerCase().indexOf(q) !== -1 ||
        (o.commune || "").toLowerCase().indexOf(q) !== -1
      );
    });
  }

  function renderOrders() {
    var tbody = document.getElementById("ordersTableBody");
    var filtered = getFilteredOrders();
    document.getElementById("ordersCount").textContent = filtered.length + " commande(s)";

    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="8" class="empty-state">Aucune commande.</td></tr>';
      syncSelectAll();
      updateBulkBar();
      return;
    }

    tbody.innerHTML = "";
    filtered.forEach(function (o) {
      var tr = document.createElement("tr");

      var statusOptions = STATUS_ORDER.map(function (s) {
        return '<option value="' + s + '"' + (s === o.status ? " selected" : "") + ">" + STATUS_LABELS[s] + "</option>";
      }).join("");

      tr.innerHTML =
        '<td class="col-check"><input type="checkbox" class="row-check" data-order-id="' + o.id + '"' +
          (selectedIds.has(o.id) ? " checked" : "") + ' aria-label="Sélectionner cette commande"></td>' +
        "<td>" + formatDate(o.created_at) + "</td>" +
        "<td>" + escapeHtml(o.full_name) + "</td>" +
        '<td><a href="tel:' + escapeHtml(o.phone) + '">' + escapeHtml(o.phone) + "</a></td>" +
        "<td>" + escapeHtml(o.wilaya) + " / " + escapeHtml(o.commune) + "</td>" +
        "<td>" + (o.delivery_type === "bureau" ? "Bureau" : "Domicile") + "</td>" +
        "<td>" + formatDA(o.total) + "</td>" +
        '<td><select class="status-select status-' + o.status + '" data-order-id="' + o.id + '">' + statusOptions + "</select></td>";

      tbody.appendChild(tr);
    });

    tbody.querySelectorAll(".status-select").forEach(function (select) {
      select.addEventListener("change", onStatusChange);
    });

    tbody.querySelectorAll(".row-check").forEach(function (box) {
      box.addEventListener("change", function () {
        if (box.checked) selectedIds.add(box.dataset.orderId);
        else selectedIds.delete(box.dataset.orderId);
        syncSelectAll();
        updateBulkBar();
      });
    });

    syncSelectAll();
    updateBulkBar();
  }

  /* ---------- Sélection multiple et suppression ---------- */

  function updateBulkBar() {
    var bar = document.getElementById("bulkBar");
    if (!bar) return;
    var count = selectedIds.size;
    bar.hidden = count === 0;
    document.getElementById("bulkCount").textContent =
      count + (count > 1 ? " commandes sélectionnées" : " commande sélectionnée");
  }

  // Case d'en-tête : cochée si tout est coché, indéterminée si sélection partielle.
  function syncSelectAll() {
    var master = document.getElementById("selectAll");
    if (!master) return;
    var boxes = document.querySelectorAll(".row-check");
    var checked = 0;
    boxes.forEach(function (b) {
      if (b.checked) checked++;
    });
    master.checked = boxes.length > 0 && checked === boxes.length;
    master.indeterminate = checked > 0 && checked < boxes.length;
  }

  function clearSelection() {
    selectedIds.clear();
    document.querySelectorAll(".row-check").forEach(function (b) {
      b.checked = false;
    });
    syncSelectAll();
    updateBulkBar();
  }

  // Relit le stock en base avant d'écrire : la valeur gardée en mémoire peut être
  // périmée si le dashboard est ouvert ailleurs en même temps.
  async function restoreStock(units) {
    var { data, error } = await window.sbClient
      .from("product_stock")
      .select("stock_quantity")
      .eq("id", 1)
      .single();

    if (error) {
      showToast("Commandes supprimées, mais le stock n'a pas pu être recrédité.", true);
      return;
    }

    var res = await window.sbClient
      .from("product_stock")
      .update({ stock_quantity: (data.stock_quantity || 0) + units })
      .eq("id", 1);

    if (res.error) {
      showToast("Commandes supprimées, mais le stock n'a pas pu être recrédité.", true);
      return;
    }

    await loadStock();
  }

  async function deleteSelectedOrders() {
    var ids = Array.from(selectedIds);
    if (!ids.length) return;

    var concerned = allOrders.filter(function (o) {
      return selectedIds.has(o.id);
    });

    // Une commande confirmée a déjà été déduite du stock : la supprimer sans
    // recréditer fausserait durablement l'inventaire.
    var unitsToRestore = concerned.reduce(function (sum, o) {
      return sum + (o.stock_deducted ? o.quantity || 0 : 0);
    }, 0);

    var message =
      "Supprimer définitivement " + ids.length + " commande(s) ?\n\n" +
      "Cette action est irréversible.\n" +
      (unitsToRestore > 0 ? unitsToRestore + " unité(s) seront recréditées au stock.\n" : "") +
      "Les événements déjà envoyés à Meta ne seront pas annulés.";

    if (!window.confirm(message)) return;

    var btn = document.getElementById("bulkDeleteBtn");
    if (btn) btn.disabled = true;

    var { error } = await window.sbClient.from("orders").delete().in("id", ids);

    if (error) {
      showToast("Échec de la suppression : " + error.message, true);
      if (btn) btn.disabled = false;
      return;
    }

    if (unitsToRestore > 0) await restoreStock(unitsToRestore);

    selectedIds.clear();
    if (btn) btn.disabled = false;

    await loadOrders();
    showToast(ids.length + " commande(s) supprimée(s).");
  }

  function initBulkActions() {
    var master = document.getElementById("selectAll");
    if (master) {
      master.addEventListener("change", function () {
        var check = master.checked;
        // Ne concerne que les lignes actuellement affichées.
        getFilteredOrders().forEach(function (o) {
          if (check) selectedIds.add(o.id);
          else selectedIds.delete(o.id);
        });
        document.querySelectorAll(".row-check").forEach(function (b) {
          b.checked = check;
        });
        syncSelectAll();
        updateBulkBar();
      });
    }

    var clearBtn = document.getElementById("bulkClearBtn");
    if (clearBtn) clearBtn.addEventListener("click", clearSelection);

    var deleteBtn = document.getElementById("bulkDeleteBtn");
    if (deleteBtn) deleteBtn.addEventListener("click", deleteSelectedOrders);
  }

  function escapeHtml(str) {
    var div = document.createElement("div");
    div.textContent = str == null ? "" : String(str);
    return div.innerHTML;
  }

  async function onStatusChange(e) {
    var select = e.target;
    var orderId = select.dataset.orderId;
    var newStatus = select.value;
    var order = allOrders.find(function (o) {
      return o.id === orderId;
    });
    if (!order) return;

    select.disabled = true;
    var previousStatus = order.status;
    var updatePayload = { status: newStatus };

    var stockDelta = 0;
    if (newStatus === "confirmee" && !order.stock_deducted) {
      stockDelta = -order.quantity;
      updatePayload.stock_deducted = true;
    } else if ((newStatus === "annulee" || newStatus === "retour") && order.stock_deducted) {
      stockDelta = order.quantity;
      updatePayload.stock_deducted = false;
    }

    var { error } = await window.sbClient.from("orders").update(updatePayload).eq("id", orderId);

    if (error) {
      showToast("Échec de la mise à jour du statut.", true);
      select.value = previousStatus;
      select.disabled = false;
      return;
    }

    Object.assign(order, updatePayload);
    order.status = newStatus;
    select.className = "status-select status-" + newStatus;
    select.disabled = false;

    if (stockDelta !== 0) {
      await adjustStock(stockDelta);
    }

    var capiFailed = false;

    if (newStatus === "confirmee" && !order.purchase_event_sent) {
      var eventId = await sendPurchaseCapiEvent(order);
      if (eventId) {
        await window.sbClient
          .from("orders")
          .update({ purchase_event_sent: true, purchase_event_id: eventId })
          .eq("id", orderId);
        order.purchase_event_sent = true;
        order.purchase_event_id = eventId;
      } else {
        // La commande reste marquee non envoyee : elle pourra etre reessayee.
        capiFailed = true;
      }
    }

    renderKPIs();

    if (capiFailed) {
      showToast(
        "Statut mis à jour, mais Meta a refusé l'événement Purchase. " +
          "Repassez la commande par un autre statut puis en « Confirmée » pour réessayer.",
        true
      );
    } else {
      showToast("Commande de " + order.full_name + " → " + STATUS_LABELS[newStatus]);
    }
  }

  function initFilters() {
    document.getElementById("statusTabs").addEventListener("click", function (e) {
      var btn = e.target.closest(".status-tab");
      if (!btn) return;
      document.querySelectorAll(".status-tab").forEach(function (t) {
        t.classList.remove("active");
      });
      btn.classList.add("active");
      currentStatusFilter = btn.dataset.status;
      clearSelection();
      renderOrders();
    });

    var searchInput = document.getElementById("searchInput");
    var debounceTimer = null;
    searchInput.addEventListener("input", function () {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(function () {
        searchQuery = searchInput.value;
        clearSelection();
        renderOrders();
      }, 200);
    });
  }

  /* ---------- Abandoned carts ---------- */

  async function loadAbandonedCarts() {
    var container = document.getElementById("abandonedCartsList");
    var { data, error } = await window.sbClient
      .from("abandoned_carts")
      .select("*")
      .eq("converted", false)
      .order("created_at", { ascending: false })
      .limit(50);

    if (error) {
      container.innerHTML = '<p class="empty-state">Erreur de chargement.</p>';
      return;
    }

    if (!data || !data.length) {
      container.innerHTML = '<p class="empty-state">Aucun panier abandonné pour le moment.</p>';
      return;
    }

    container.innerHTML = "";
    data.forEach(function (cart) {
      var div = document.createElement("div");
      div.className = "cart-item";
      var message =
        "Bonjour" + (cart.full_name ? " " + cart.full_name : "") +
        ", vous avez commencé une commande de l'huile de figue de Barbarie Les Huiles de Kabylie. Souhaitez-vous que je vous aide à la finaliser ?";
      div.innerHTML =
        '<div class="cart-info"><strong>' + escapeHtml(cart.full_name || "Sans nom") + "</strong>" +
        "<small>" + escapeHtml(cart.phone || "—") + (cart.wilaya ? " · " + escapeHtml(cart.wilaya) : "") + " · " + formatDate(cart.created_at) + "</small></div>" +
        (cart.phone
          ? '<a class="whatsapp-btn" target="_blank" rel="noopener" href="' + whatsappHref(cart.phone, message) + '">Relancer sur WhatsApp</a>'
          : "");
      container.appendChild(div);
    });
  }

  function initAbandonedCartsPanel() {
    document.getElementById("refreshCartsBtn").addEventListener("click", loadAbandonedCarts);
  }

  /* ---------- Init ---------- */

  document.addEventListener("DOMContentLoaded", async function () {
    var ok = await requireAuth();
    if (!ok) return;

    initLogout();
    initFilters();
    initBulkActions();
    initStockPanel();
    initAbandonedCartsPanel();

    await Promise.all([loadOrders(), loadStock(), loadAbandonedCarts()]);
  });
})();
