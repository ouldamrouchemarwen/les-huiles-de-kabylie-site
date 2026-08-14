-- ============================================================================
-- Les Huiles de Kabylie — Migration : entonnoir et suivi financier
-- À exécuter UNE SEULE FOIS dans Supabase : SQL Editor > New query > Run
--
-- Ajoute ce qu'il manque pour calculer le bénéfice net :
--   1. les coûts de revient, modifiables sans toucher au code
--   2. les dépenses publicitaires
--   3. les frais de retour réellement payés, commande par commande
--
-- Le script est rejouable sans danger : il ne détruit aucune donnée.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Coûts de revient (ligne unique, mono-produit)
--    Les valeurs par défaut sont celles relevées le 14/08/2026.
--    Elles se modifient ensuite depuis le dashboard, sans redéploiement.
-- ----------------------------------------------------------------------------
create table if not exists public.costs (
  id smallint primary key default 1,

  oil_price_per_litre numeric not null default 60000,  -- DA le litre d'huile
  volume_ml           numeric not null default 30,     -- contenance du flacon

  bottle              numeric not null default 150,    -- flacon vide
  bottle_label        numeric not null default 50,     -- étiquette du flacon
  packaging           numeric not null default 250,    -- étui / emballage
  packaging_label     numeric not null default 30,     -- étiquette de l'étui
  bubble_wrap         numeric not null default 5,      -- papier bulle
  shipping_box        numeric not null default 10,     -- emballage de livraison

  updated_at timestamptz not null default now(),
  constraint costs_single_row check (id = 1)
);

insert into public.costs (id) values (1) on conflict (id) do nothing;

-- Coût du conditionnement seul : c'est ce qui est réellement perdu quand un
-- colis revient (l'huile, elle, est récupérée et remise en stock).
create or replace function public.packaging_cost()
returns numeric as $$
  select bottle + bottle_label + packaging + packaging_label + bubble_wrap + shipping_box
  from public.costs where id = 1;
$$ language sql stable;

-- Coût de revient complet d'un flacon prêt à expédier.
create or replace function public.unit_cost()
returns numeric as $$
  select (oil_price_per_litre * volume_ml / 1000) + public.packaging_cost()
  from public.costs where id = 1;
$$ language sql stable;

-- ----------------------------------------------------------------------------
-- 2. Dépenses publicitaires
--    Le taux du dollar est stocké AVEC la dépense : il change dans le temps,
--    et un historique recalculé au taux du jour serait faux.
-- ----------------------------------------------------------------------------
create table if not exists public.ad_spend (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),

  period_start date not null,
  period_end   date not null,

  amount_usd      numeric not null default 0,
  rate_da_per_usd numeric not null default 360,
  amount_da       numeric not null default 0,

  platform text not null default 'meta',
  note text,

  constraint ad_spend_period check (period_end >= period_start),
  constraint ad_spend_amounts check (amount_usd >= 0 and amount_da >= 0)
);

create index if not exists ad_spend_period_idx on public.ad_spend (period_start desc);

-- ----------------------------------------------------------------------------
-- 3. Frais de retour réels, commande par commande (200 à 500 DA selon wilaya)
-- ----------------------------------------------------------------------------
alter table public.orders
  add column if not exists return_fee numeric not null default 0;

-- ----------------------------------------------------------------------------
-- 4. updated_at automatique sur les coûts
-- ----------------------------------------------------------------------------
drop trigger if exists set_updated_at_costs on public.costs;
create trigger set_updated_at_costs
  before update on public.costs
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 5. Row Level Security
--    Données strictement internes : aucun accès public, même en lecture.
--    Le coût de revient et le budget publicitaire ne doivent jamais fuiter.
-- ----------------------------------------------------------------------------
alter table public.costs     enable row level security;
alter table public.ad_spend  enable row level security;

drop policy if exists "authenticated full access costs" on public.costs;
create policy "authenticated full access costs"
  on public.costs for all
  to authenticated
  using (true)
  with check (true);

drop policy if exists "authenticated full access ad_spend" on public.ad_spend;
create policy "authenticated full access ad_spend"
  on public.ad_spend for all
  to authenticated
  using (true)
  with check (true);

-- ============================================================================
-- Fin de la migration.
-- Vérification rapide, à exécuter juste après :
--   select public.unit_cost();       -- doit renvoyer 2295
--   select public.packaging_cost();  -- doit renvoyer 495
-- ============================================================================
