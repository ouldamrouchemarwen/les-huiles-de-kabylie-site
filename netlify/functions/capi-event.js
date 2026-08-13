// Fonction serverless Netlify : relaie les événements vers Meta Conversions API.
// Le hashing SHA256 des données client et le token d'accès Meta restent
// entièrement côté serveur — jamais exposés au navigateur.
//
// Variables d'environnement requises (Netlify > Site configuration > Environment variables) :
//   META_PIXEL_ID            id du pixel Meta — ici 1282222240518722
//   META_CAPI_ACCESS_TOKEN   System User Access Token généré dans Meta Events Manager
//   META_TEST_EVENT_CODE     (optionnel) code de test de l'onglet "Événements de test".
//                            Sans lui, les événements serveur partent en production
//                            et n'apparaissent PAS dans l'onglet de test.
//                            Ce code change à chaque nouvelle session de test Meta.
//   ALLOWED_ORIGIN           (optionnel) origine autorisée en CORS,
//                            ici https://les-huiles-de-kabylie.netlify.app

const crypto = require("crypto");

function sha256(value) {
  if (!value) return null;
  return crypto.createHash("sha256").update(String(value).trim().toLowerCase()).digest("hex");
}

function normalizePhone(phone) {
  var digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("213")) return digits;
  if (digits.startsWith("0")) return "213" + digits.slice(1);
  return digits;
}

exports.handler = async function (event) {
  var allowedOrigin = process.env.ALLOWED_ORIGIN || "*";
  var headers = {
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

  var PIXEL_ID = process.env.META_PIXEL_ID;
  var ACCESS_TOKEN = process.env.META_CAPI_ACCESS_TOKEN;
  var TEST_EVENT_CODE = process.env.META_TEST_EVENT_CODE;

  if (!PIXEL_ID || !ACCESS_TOKEN) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: "META_PIXEL_ID / META_CAPI_ACCESS_TOKEN non configurés" }),
    };
  }

  var payload;
  try {
    payload = JSON.parse(event.body || "{}");
  } catch (e) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "JSON invalide" }) };
  }

  var eventName = payload.eventName;
  var eventId = payload.eventId;

  if (!eventName || !eventId) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "eventName et eventId requis" }) };
  }

  var fullName = payload.fullName || "";
  var nameParts = fullName.trim().split(/\s+/).filter(Boolean);
  var firstName = nameParts[0] || "";
  var lastName = nameParts.slice(1).join(" ") || "";

  var userData = {};
  var ph = sha256(normalizePhone(payload.phone));
  var fn = sha256(firstName);
  var ln = sha256(lastName);
  var ct = sha256(payload.wilaya);
  var country = sha256("dz");

  if (ph) userData.ph = [ph];
  if (fn) userData.fn = [fn];
  if (ln) userData.ln = [ln];
  if (ct) userData.ct = [ct];
  if (country) userData.country = [country];
  // L'IP ne peut pas venir du navigateur : on la lit sur la requête entrante.
  var reqHeaders = event.headers || {};
  var clientIp =
    reqHeaders["x-nf-client-connection-ip"] ||
    String(reqHeaders["x-forwarded-for"] || "").split(",")[0].trim() ||
    reqHeaders["client-ip"] ||
    "";

  if (clientIp) userData.client_ip_address = clientIp;
  if (payload.clientUserAgent || reqHeaders["user-agent"]) {
    userData.client_user_agent = payload.clientUserAgent || reqHeaders["user-agent"];
  }
  if (payload.fbp) userData.fbp = payload.fbp;
  if (payload.fbc) userData.fbc = payload.fbc;

  var eventPayload = {
    data: [
      {
        event_name: eventName,
        event_time: Math.floor(Date.now() / 1000),
        event_id: eventId,
        event_source_url: payload.eventSourceUrl || "",
        action_source: "website",
        user_data: userData,
        custom_data: {
          currency: payload.currency || "DZD",
          value: typeof payload.value === "number" ? payload.value : 0,
        },
      },
    ],
  };

  if (TEST_EVENT_CODE) {
    eventPayload.test_event_code = TEST_EVENT_CODE;
  }

  try {
    var res = await fetch(
      "https://graph.facebook.com/v21.0/" + PIXEL_ID + "/events?access_token=" + encodeURIComponent(ACCESS_TOKEN),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(eventPayload),
      }
    );
    var data = await res.json();

    if (!res.ok) {
      return { statusCode: 502, headers, body: JSON.stringify({ error: "Meta CAPI error", details: data }) };
    }

    return { statusCode: 200, headers, body: JSON.stringify(data) };
  } catch (err) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: err.message }) };
  }
};
