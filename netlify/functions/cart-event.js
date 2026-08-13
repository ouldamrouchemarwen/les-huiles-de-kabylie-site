// Fonction serverless Netlify : enregistrement des paniers abandonnés.
//
// Pourquoi cette fonction existe :
// la clé "anon" de Supabase est publique (visible dans le code source du site).
// Lui accorder un droit UPDATE sur `abandoned_carts` permettrait à n'importe qui
// d'écraser l'ensemble des paniers non convertis. Toutes les écritures passent
// donc désormais ici, avec la clé `service_role` qui ne quitte jamais le serveur.
//
// Variables d'environnement requises (Netlify > Site configuration > Environment variables) :
//   SUPABASE_URL                URL du projet Supabase (ex: https://xxxx.supabase.co)
//   SUPABASE_SERVICE_ROLE_KEY   clé service_role — SECRÈTE, jamais côté navigateur
//   ALLOWED_ORIGIN              (optionnel) origine autorisée en CORS

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Limitation de débit en mémoire. Imparfaite (chaque instance froide repart de
// zéro) mais suffisante pour bloquer un script qui martèle le formulaire.
const RATE_WINDOW_MS = 60000;
const RATE_MAX = 12;
const hits = new Map();

function rateLimited(key) {
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < RATE_WINDOW_MS);
  list.push(now);
  hits.set(key, list);
  if (hits.size > 5000) hits.clear();
  return list.length > RATE_MAX;
}

function clean(value, maxLength) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  return text.slice(0, maxLength);
}

function supabaseHeaders(key, prefer) {
  return {
    apikey: key,
    Authorization: "Bearer " + key,
    "Content-Type": "application/json",
    Prefer: prefer,
  };
}

exports.handler = async function (event) {
  const allowedOrigin = process.env.ALLOWED_ORIGIN || "*";
  const headers = {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers, body: "" };
  }
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers, body: JSON.stringify({ error: "Method Not Allowed" }) };
  }

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!SUPABASE_URL || !SERVICE_KEY) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: "SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY non configurés" }),
    };
  }

  let payload;
  try {
    payload = JSON.parse(event.body || "{}");
  } catch (e) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "JSON invalide" }) };
  }

  const cartId = clean(payload.cartId, 36);
  if (!cartId || !UUID_RE.test(cartId)) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "cartId invalide" }) };
  }

  const clientIp =
    (event.headers && (event.headers["x-nf-client-connection-ip"] || event.headers["client-ip"])) ||
    "inconnu";
  if (rateLimited(clientIp)) {
    return { statusCode: 429, headers, body: JSON.stringify({ error: "Trop de requêtes" }) };
  }

  // --- Mode 2 : la commande a été validée, on marque le panier comme converti.
  if (payload.orderId) {
    const orderId = clean(payload.orderId, 36);
    if (!orderId || !UUID_RE.test(orderId)) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: "orderId invalide" }) };
    }

    const patch = await fetch(
      SUPABASE_URL + "/rest/v1/abandoned_carts?id=eq." + encodeURIComponent(cartId),
      {
        method: "PATCH",
        headers: supabaseHeaders(SERVICE_KEY, "return=minimal"),
        body: JSON.stringify({ converted: true, order_id: orderId }),
      }
    );

    if (!patch.ok) {
      const detail = await patch.text();
      console.error("[cart-event] PATCH échoué :", patch.status, detail);
      return { statusCode: 502, headers, body: JSON.stringify({ error: "Mise à jour refusée" }) };
    }
    return { statusCode: 200, headers, body: JSON.stringify({ ok: true, mode: "converted" }) };
  }

  // --- Mode 1 : création ou enrichissement du panier abandonné.
  const phone = clean(payload.phone, 20);
  const digits = phone ? phone.replace(/\D/g, "") : "";
  if (digits.length < 8 || digits.length > 15) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "Téléphone invalide" }) };
  }

  // On n'envoie que les champs réellement renseignés : un upsert avec des null
  // écraserait les valeurs déjà saisies lors d'un passage précédent.
  const row = { id: cartId, phone: phone };
  const fullName = clean(payload.fullName, 120);
  const wilaya = clean(payload.wilaya, 60);
  const commune = clean(payload.commune, 80);
  if (fullName) row.full_name = fullName;
  if (wilaya) row.wilaya = wilaya;
  if (commune) row.commune = commune;

  const upsert = await fetch(SUPABASE_URL + "/rest/v1/abandoned_carts?on_conflict=id", {
    method: "POST",
    headers: supabaseHeaders(SERVICE_KEY, "resolution=merge-duplicates,return=minimal"),
    body: JSON.stringify(row),
  });

  if (!upsert.ok) {
    const detail = await upsert.text();
    console.error("[cart-event] Upsert échoué :", upsert.status, detail);
    return { statusCode: 502, headers, body: JSON.stringify({ error: "Enregistrement refusé" }) };
  }

  return { statusCode: 200, headers, body: JSON.stringify({ ok: true, mode: "captured" }) };
};
