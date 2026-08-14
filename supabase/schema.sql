-- ============================================================================
-- Les Huiles de Kabylie — Schéma Supabase (Dashboard admin + Landing Page)
-- À exécuter une seule fois dans Supabase : SQL Editor > New query > Run
-- ============================================================================

create extension if not exists "pgcrypto";

-- ----------------------------------------------------------------------------
-- 1. Commandes
-- ----------------------------------------------------------------------------
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  full_name text not null,
  phone text not null,
  wilaya text not null,
  commune text not null,
  delivery_type text not null check (delivery_type in ('domicile', 'bureau')),

  quantity integer not null default 1,
  product_price numeric not null default 7000,
  shipping_price numeric not null default 0,
  total numeric not null default 0,

  status text not null default 'en_attente'
    check (status in ('en_attente', 'confirmee', 'en_livraison', 'livree', 'annulee', 'retour')),
  status_updated_at timestamptz not null default now(),

  notes text,
  stock_deducted boolean not null default false,

  -- Meta Conversions API
  lead_event_id text,
  lead_event_sent boolean not null default false,
  purchase_event_id text,
  purchase_event_sent boolean not null default false,
  fbp text,
  fbc text,
  event_source_url text,
  client_user_agent text,

  abandoned_cart_id uuid
);

create index if not exists orders_status_idx on public.orders (status);
create index if not exists orders_created_at_idx on public.orders (created_at desc);
create index if not exists orders_phone_idx on public.orders (phone);

-- Intégrité des commandes : le navigateur envoie lui-même prix et total, donc
-- la base doit refuser toute valeur incohérente (commande à 0 DA injectée par
-- un script, quantité absurde, total qui ne colle pas aux lignes).
alter table public.orders drop constraint if exists orders_price_check;
alter table public.orders drop constraint if exists orders_qty_check;
alter table public.orders drop constraint if exists orders_total_check;

alter table public.orders
  add constraint orders_price_check check (product_price = 7000),
  add constraint orders_qty_check check (quantity between 1 and 10),
  add constraint orders_total_check check (total = product_price * quantity + shipping_price);

-- ----------------------------------------------------------------------------
-- 2. Paniers abandonnés (capturés dès la saisie du téléphone)
-- ----------------------------------------------------------------------------
create table if not exists public.abandoned_carts (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  full_name text,
  phone text,
  wilaya text,
  commune text,

  converted boolean not null default false,
  order_id uuid references public.orders (id) on delete set null,

  lead_event_id text,
  lead_event_sent boolean not null default false
);

create index if not exists abandoned_carts_converted_idx on public.abandoned_carts (converted);
create index if not exists abandoned_carts_created_at_idx on public.abandoned_carts (created_at desc);

-- ----------------------------------------------------------------------------
-- 3. Stock produit (mono-produit : huile de figue de Barbarie 30ML)
-- ----------------------------------------------------------------------------
create table if not exists public.product_stock (
  id smallint primary key default 1,
  product_name text not null default 'Huile de pépins de figue de Barbarie — 30ML',
  stock_quantity integer not null default 0,
  updated_at timestamptz not null default now(),
  constraint single_row check (id = 1)
);

insert into public.product_stock (id, stock_quantity)
values (1, 0)
on conflict (id) do nothing;

-- ----------------------------------------------------------------------------
-- 4. Triggers : updated_at automatique
-- ----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists set_updated_at_orders on public.orders;
create trigger set_updated_at_orders
  before update on public.orders
  for each row execute function public.set_updated_at();

drop trigger if exists set_updated_at_carts on public.abandoned_carts;
create trigger set_updated_at_carts
  before update on public.abandoned_carts
  for each row execute function public.set_updated_at();

-- Met à jour status_updated_at uniquement quand le statut change réellement
create or replace function public.set_status_updated_at()
returns trigger as $$
begin
  if new.status is distinct from old.status then
    new.status_updated_at = now();
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists set_status_updated_at_orders on public.orders;
create trigger set_status_updated_at_orders
  before update on public.orders
  for each row execute function public.set_status_updated_at();

-- ============================================================================
-- 5. Row Level Security
--    - anon (landing page publique) : peut seulement INSERT une commande /
--      un panier abandonné, et UPDATE un panier abandonné existant. Aucune
--      lecture, aucune modification de commande, aucun accès au stock.
--    - authenticated (compte admin du Dashboard) : accès complet.
-- ============================================================================

alter table public.orders enable row level security;
alter table public.abandoned_carts enable row level security;
alter table public.product_stock enable row level security;

-- Orders : anon peut créer une commande (formulaire) mais rien lire/modifier
drop policy if exists "anon insert orders" on public.orders;
create policy "anon insert orders"
  on public.orders for insert
  to anon
  with check (true);

drop policy if exists "authenticated full access orders" on public.orders;
create policy "authenticated full access orders"
  on public.orders for all
  to authenticated
  using (true)
  with check (true);

-- Abandoned carts : AUCUNE écriture publique. Tout passe par la fonction
-- serverless netlify/functions/cart-event.js, qui utilise la clé service_role
-- (celle-ci contourne RLS et ne quitte jamais le serveur).
-- Historique : les policies "anon insert carts" et "anon update carts" ont été
-- supprimées — la seconde permettait à quiconque d'écraser TOUS les paniers
-- non convertis, la clé anon étant publique par conception.
drop policy if exists "anon insert carts" on public.abandoned_carts;
drop policy if exists "anon update carts" on public.abandoned_carts;

drop policy if exists "authenticated full access carts" on public.abandoned_carts;
create policy "authenticated full access carts"
  on public.abandoned_carts for all
  to authenticated
  using (true)
  with check (true);

-- Stock : réservé à l'admin, jamais exposé publiquement
drop policy if exists "authenticated full access stock" on public.product_stock;
create policy "authenticated full access stock"
  on public.product_stock for all
  to authenticated
  using (true)
  with check (true);

-- ============================================================================
-- Fin du script.
--
-- IMPORTANT : les tables du suivi financier (costs, ad_spend) et la colonne
-- orders.return_fee vivent dans migration-finances.sql, à exécuter également.
-- Elles ne sont pas dupliquées ici pour éviter que les deux fichiers divergent.
--
-- Prochaine étape : Authentication > Users > Add user, pour créer le compte
-- admin qui se connectera sur /admin (voir SETUP.md).
-- ============================================================================
