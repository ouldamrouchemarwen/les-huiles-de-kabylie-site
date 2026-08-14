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
    renderFunnel();
    renderFinances();
  }

  function renderKPIs() {
    var counts = { en_attente: 0, confirmee: 0, en_livraison: 0, livree: 0, annulee: 0, retour: 0 };
    var ca = 0;
    allOrders.forEach(function (o) {
      if (counts.hasOwnProperty(o.status)) counts[o.status]++;
      // Recette reelle : prix produit seul. Les frais de livraison encaisses par
      // le livreur ne t'appartiennent pas et gonflaient ce chiffre.
      if (o.status === "livree") ca += (Number(o.product_price) || 0) * (Number(o.quantity) || 1);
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

  /* ---------- Entonnoir et finances ---------- */

  var costs = null;
  var adSpend = [];
  var cartsInPeriod = 0;
  var currentPeriod = "all";

  // Tant qu'aucun frais de retour reel n'est saisi sur une commande, on retient
  // une moyenne prudente : mieux vaut sous-estimer le benefice que l'inverse.
  var DEFAULT_RETURN_FEE = 350;

  var CONFIRMED_STATUSES = ["confirmee", "en_livraison", "livree", "retour"];
  var SHIPPED_STATUSES = ["en_livraison", "livree", "retour"];

  function periodStartDate() {
    if (currentPeriod === "all") return null;
    var d = new Date();
    d.setDate(d.getDate() - parseInt(currentPeriod, 10));
    d.setHours(0, 0, 0, 0);
    return d;
  }

  // Ce qui est reellement perdu quand un colis revient : l'huile est recuperee
  // et remise en stock, le conditionnement est a refaire.
  function packagingCost() {
    if (!costs) return 0;
    return (
      (Number(costs.bottle) || 0) +
      (Number(costs.bottle_label) || 0) +
      (Number(costs.packaging) || 0) +
      (Number(costs.packaging_label) || 0) +
      (Number(costs.bubble_wrap) || 0) +
      (Number(costs.shipping_box) || 0)
    );
  }

  function unitCost() {
    if (!costs) return 0;
    return ((Number(costs.oil_price_per_litre) || 0) * (Number(costs.volume_ml) || 0)) / 1000 + packagingCost();
  }

  function ordersInPeriod() {
    var since = periodStartDate();
    if (!since) return allOrders;
    return allOrders.filter(function (o) {
      return new Date(o.created_at) >= since;
    });
  }

  function countByStatus(orders, statuses) {
    return orders.filter(function (o) {
      return statuses.indexOf(o.status) !== -1;
    }).length;
  }

  function adSpendInPeriod() {
    var since = periodStartDate();
    return adSpend
      .filter(function (a) {
        return since ? new Date(a.period_end) >= since : true;
      })
      .reduce(function (sum, a) {
        return sum + (Number(a.amount_da) || 0);
      }, 0);
  }

  async function loadCosts() {
    var { data, error } = await window.sbClient.from("costs").select("*").eq("id", 1).single();
    if (error) {
      costs = null;
      return;
    }
    costs = data;
    fillCostsForm();
  }

  async function loadAdSpend() {
    var { data, error } = await window.sbClient
      .from("ad_spend")
      .select("*")
      .order("period_start", { ascending: false });
    adSpend = error ? [] : data || [];
    renderAdSpendList();
  }

  async function loadCartsCount() {
    var since = periodStartDate();
    var query = window.sbClient.from("abandoned_carts").select("id", { count: "exact", head: true });
    if (since) query = query.gte("created_at", since.toISOString());
    var { count, error } = await query;
    cartsInPeriod = error ? 0 : count || 0;
  }

  function renderFunnel() {
    var el = document.getElementById("funnel");
    if (!el) return;

    var orders = ordersInPeriod();
    var received = orders.length;

    if (!cartsInPeriod && !received) {
      el.innerHTML =
        '<p class="empty-state">Aucune donnée sur cette période. L\'entonnoir se remplira dès les premières visites du formulaire.</p>';
      return;
    }

    var steps = [
      { label: "Paniers commencés", value: cartsInPeriod, hint: "téléphone saisi" },
      { label: "Commandes reçues", value: received, hint: "formulaire envoyé" },
      { label: "Confirmées", value: countByStatus(orders, CONFIRMED_STATUSES), hint: "client joint au téléphone" },
      { label: "Expédiées", value: countByStatus(orders, SHIPPED_STATUSES), hint: "remises au livreur" },
      { label: "Livrées", value: countByStatus(orders, ["livree"]), hint: "argent encaissé" },
    ];

    var base = steps[0].value || received || 1;

    el.innerHTML = steps
      .map(function (s, i) {
        var prev = i === 0 ? null : steps[i - 1].value;
        var rate = prev ? Math.round((s.value / prev) * 100) : null;
        var lost = prev ? prev - s.value : 0;
        var width = Math.max(8, Math.round((s.value / base) * 100));
        var detail = s.hint;
        if (rate !== null) {
          detail += " · " + rate + " %";
          if (lost > 0) detail += " · " + lost + " perdue" + (lost > 1 ? "s" : "");
        }
        return (
          '<div class="funnel-step">' +
          '<div class="funnel-bar" style="width:' + width + '%"></div>' +
          '<div class="funnel-text"><strong>' + s.value + "</strong> " + s.label +
          "<small>" + detail + "</small></div>" +
          "</div>"
        );
      })
      .join("");
  }

  function renderFinances() {
    var grid = document.getElementById("finGrid");
    var verdictEl = document.getElementById("finVerdict");
    if (!grid) return;

    if (!costs) {
      grid.innerHTML =
        '<p class="empty-state">Coûts de revient introuvables. La migration <code>migration-finances.sql</code> n\'a pas encore été exécutée dans Supabase.</p>';
      if (verdictEl) verdictEl.hidden = true;
      return;
    }

    var orders = ordersInPeriod();
    var received = orders.length;
    var delivered = orders.filter(function (o) {
      return o.status === "livree";
    });
    var returned = orders.filter(function (o) {
      return o.status === "retour";
    });

    var uc = unitCost();
    var pc = packagingCost();

    // Recette reelle : le prix produit seul. Les frais de livraison encaisses
    // par le livreur ne t'appartiennent pas.
    var revenue = delivered.reduce(function (sum, o) {
      return sum + (Number(o.product_price) || 0) * (Number(o.quantity) || 1);
    }, 0);

    var productCost = delivered.length * uc;
    var returnFees = returned.reduce(function (sum, o) {
      return sum + (Number(o.return_fee) || DEFAULT_RETURN_FEE);
    }, 0);
    var returnLoss = returnFees + returned.length * pc;
    var ads = adSpendInPeriod();
    var net = revenue - productCost - returnLoss - ads;

    var cells = [
      { label: "Recette produit (livrées)", value: formatDA(revenue) },
      { label: "Coût de revient", value: "− " + formatDA(productCost) },
      { label: "Pertes sur retours", value: "− " + formatDA(returnLoss) },
      { label: "Publicité", value: "− " + formatDA(ads) },
      { label: "Bénéfice net", value: formatDA(net), strong: true, negative: net < 0 },
    ];

    grid.innerHTML = cells
      .map(function (c) {
        return (
          '<div class="fin-card' + (c.strong ? " fin-card-strong" : "") + (c.negative ? " fin-card-negative" : "") + '">' +
          '<div class="fin-value">' + c.value + "</div>" +
          '<div class="fin-label">' + c.label + "</div>" +
          "</div>"
        );
      })
      .join("");

    renderVerdict(orders, delivered, received, ads, uc, pc, verdictEl);
  }

  // Compare ce que coute reellement une commande a ce qu'elle peut rapporter.
  function renderVerdict(orders, delivered, received, ads, uc, pc, el) {
    if (!el) return;

    if (!received || !ads) {
      el.hidden = true;
      return;
    }

    var confirmed = countByStatus(orders, CONFIRMED_STATUSES);
    var shipped = countByStatus(orders, SHIPPED_STATUSES);

    // Sous 3 expeditions, les taux observes ne veulent rien dire : on retient
    // des hypotheses prudentes et on le dit clairement.
    var estimated = shipped < 3;
    var confRate = estimated ? 0.7 : confirmed / received;
    var delivRate = estimated ? 0.8 : delivered.length / shipped;

    var unitPrice = delivered.length ? delivered[0].product_price || 7000 : 7000;
    var grossMargin = unitPrice - uc;
    var avgReturnLoss = pc + DEFAULT_RETURN_FEE;

    var threshold = confRate * (delivRate * grossMargin - (1 - delivRate) * avgReturnLoss);
    var costPerOrder = ads / received;
    var healthy = costPerOrder <= threshold;

    el.hidden = false;
    el.className = "fin-verdict " + (healthy ? "fin-verdict-ok" : "fin-verdict-alert");
    el.innerHTML =
      "<strong>" + formatDA(costPerOrder) + "</strong> de pub par commande reçue, pour un seuil de rentabilité de <strong>" +
      formatDA(threshold) + "</strong>" +
      (estimated ? " (estimé : 70 % de confirmation, 80 % de livraison — trop peu de données réelles)" :
        " (taux réels : " + Math.round(confRate * 100) + " % de confirmation, " + Math.round(delivRate * 100) + " % de livraison)") +
      ". " + (healthy ? "Tu es rentable sur cette période." : "Au-dessus du seuil : cette période perd de l'argent.");
  }

  function renderAdSpendList() {
    var el = document.getElementById("adSpendList");
    if (!el) return;

    if (!adSpend.length) {
      el.innerHTML = '<p class="fin-note">Aucune dépense enregistrée.</p>';
      return;
    }

    el.innerHTML = adSpend
      .map(function (a) {
        return (
          '<div class="ad-row"><span>' +
          new Date(a.period_start).toLocaleDateString("fr-FR") + " → " +
          new Date(a.period_end).toLocaleDateString("fr-FR") + " · " +
          (Number(a.amount_usd) || 0) + " $ · " + formatDA(a.amount_da) +
          '</span><button type="button" class="ad-delete" data-id="' + a.id + '">Supprimer</button></div>'
        );
      })
      .join("");

    el.querySelectorAll(".ad-delete").forEach(function (btn) {
      btn.addEventListener("click", async function () {
        if (!window.confirm("Supprimer cette dépense ?")) return;
        var { error } = await window.sbClient.from("ad_spend").delete().eq("id", btn.dataset.id);
        if (error) {
          showToast("Échec de la suppression.", true);
          return;
        }
        await loadAdSpend();
        renderFinances();
        showToast("Dépense supprimée.");
      });
    });
  }

  function fillCostsForm() {
    if (!costs) return;
    var map = {
      cOil: "oil_price_per_litre",
      cVol: "volume_ml",
      cBottle: "bottle",
      cBottleLabel: "bottle_label",
      cPack: "packaging",
      cPackLabel: "packaging_label",
      cWrap: "bubble_wrap",
      cBox: "shipping_box",
    };
    Object.keys(map).forEach(function (id) {
      var input = document.getElementById(id);
      if (input) input.value = costs[map[id]];
    });
    var summary = document.getElementById("costsSummary");
    if (summary) {
      summary.textContent =
        "Coût de revient : " + formatDA(unitCost()) +
        " · conditionnement seul : " + formatDA(packagingCost()) +
        " · marge brute par vente : " + formatDA(7000 - unitCost());
    }
  }

  function initFinancePanels() {
    var select = document.getElementById("periodSelect");
    if (select) {
      currentPeriod = select.value;
      select.addEventListener("change", async function () {
        currentPeriod = select.value;
        await loadCartsCount();
        renderFunnel();
        renderFinances();
      });
    }

    var costsForm = document.getElementById("costsForm");
    if (costsForm) {
      costsForm.addEventListener("submit", async function (e) {
        e.preventDefault();
        var payload = {
          oil_price_per_litre: Number(document.getElementById("cOil").value),
          volume_ml: Number(document.getElementById("cVol").value),
          bottle: Number(document.getElementById("cBottle").value),
          bottle_label: Number(document.getElementById("cBottleLabel").value),
          packaging: Number(document.getElementById("cPack").value),
          packaging_label: Number(document.getElementById("cPackLabel").value),
          bubble_wrap: Number(document.getElementById("cWrap").value),
          shipping_box: Number(document.getElementById("cBox").value),
        };
        var { error } = await window.sbClient.from("costs").update(payload).eq("id", 1);
        if (error) {
          showToast("Échec de la mise à jour des coûts.", true);
          return;
        }
        await loadCosts();
        renderFinances();
        showToast("Coûts mis à jour. Coût de revient : " + formatDA(unitCost()));
      });
    }

    var adForm = document.getElementById("adSpendForm");
    if (adForm) {
      adForm.addEventListener("submit", async function (e) {
        e.preventDefault();
        var usd = Number(document.getElementById("adUsd").value);
        var rate = Number(document.getElementById("adRate").value);
        var payload = {
          period_start: document.getElementById("adStart").value,
          period_end: document.getElementById("adEnd").value,
          amount_usd: usd,
          rate_da_per_usd: rate,
          amount_da: usd * rate,
        };
        if (payload.period_end < payload.period_start) {
          showToast("La date de fin est antérieure à la date de début.", true);
          return;
        }
        var { error } = await window.sbClient.from("ad_spend").insert(payload);
        if (error) {
          showToast("Échec de l'enregistrement : " + error.message, true);
          return;
        }
        adForm.reset();
        document.getElementById("adRate").value = rate;
        await loadAdSpend();
        renderFinances();
        showToast("Dépense enregistrée : " + formatDA(usd * rate));
      });
    }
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
    initFinancePanels();

    await Promise.all([
      loadOrders(),
      loadStock(),
      loadAbandonedCarts(),
      loadCosts(),
      loadAdSpend(),
      loadCartsCount(),
    ]);

    renderFunnel();
    renderFinances();
  });
})();
