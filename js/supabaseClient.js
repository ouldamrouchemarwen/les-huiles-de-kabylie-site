// Configuration Supabase partagée (Landing Page + Dashboard admin).
// Cette clé "publishable" est publique par nature : la sécurité réelle est
// assurée par les politiques Row Level Security définies dans supabase/schema.sql.
(function (global) {
  "use strict";

  var SUPABASE_URL = "https://mweilabklophvflqylmg.supabase.co";
  var SUPABASE_ANON_KEY = "sb_publishable_gsoWW9QkLODZ2HWDncWE_Q_j4BBYibT";

  if (typeof global.supabase === "undefined" || !global.supabase.createClient) {
    console.error("[Supabase] Librairie supabase-js introuvable — vérifiez que le script CDN est chargé avant ce fichier.");
    return;
  }

  global.sbClient = global.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
})(window);
