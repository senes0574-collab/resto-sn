-- =====================================================================
--  Schéma Supabase pour resto-sn (plateforme multi-boutiques)
--  Copie lisible de lib/schema.js. L'application crée ces tables TOUTE SEULE
--  au premier démarrage : vous n'avez normalement rien à exécuter.
--  (Si vous préférez : Supabase → SQL Editor → New query → coller → Run.)
-- =====================================================================

create table if not exists owners (
  id         text primary key,
  email      text unique not null,
  pw_salt    text not null,
  pw_hash    text not null,
  name       text not null default '',
  created_at bigint not null
);

create table if not exists shops (
  id         text primary key,
  owner_id   text unique not null references owners(id) on delete cascade,
  slug       text unique not null,
  status     text not null default 'active',          -- active | suspended
  settings   jsonb not null,
  rev        bigint not null default 0,               -- compteur de changements (actualisation de l'admin)
  created_at bigint not null
);

create table if not exists sessions (
  token_hash text primary key,                        -- SHA-256 du jeton (le jeton lui-même n'est jamais stocké)
  role       text not null,                           -- owner | driver | platform
  subject_id text not null,
  shop_id    text,
  expires_at bigint not null
);
create index if not exists sessions_exp on sessions(expires_at);
create index if not exists sessions_subject on sessions(subject_id);

create table if not exists categories (
  id      text primary key,
  shop_id text not null references shops(id) on delete cascade,
  name    text not null,
  ord     int  not null default 0
);
create index if not exists categories_shop on categories(shop_id);

create table if not exists products (
  id          text primary key,
  shop_id     text not null references shops(id) on delete cascade,
  category_id text not null references categories(id) on delete restrict,
  name        text not null,
  description text not null default '',
  price       int  not null,
  image       text not null default '',
  available   boolean not null default true,
  pos         bigint not null default 0
);
create index if not exists products_shop on products(shop_id);

create table if not exists drivers (
  id         text primary key,
  shop_id    text not null references shops(id) on delete cascade,
  name       text not null,
  phone      text not null,
  plate      text not null default '',
  pin_salt   text not null,
  pin_hash   text not null,
  status     text not null default 'pending',         -- pending | active | blocked
  online     boolean not null default false,
  created_at bigint not null,
  unique (shop_id, phone)
);

create table if not exists orders (
  id            text primary key,
  shop_id       text not null references shops(id) on delete cascade,
  code          text unique not null,
  created_at    bigint not null,
  type          text not null,                        -- delivery | pickup
  name          text not null,
  phone         text not null,
  address       text not null default '',
  note          text not null default '',
  payment       text not null default '',
  items         jsonb not null,
  subtotal      int not null,
  fee           int not null,
  total         int not null,
  lat           double precision,
  lng           double precision,
  status        text not null default 'pending',
  driver_id     text references drivers(id) on delete set null,
  reject_reason text not null default '',
  history       jsonb not null default '[]'
);
create index if not exists orders_shop_created on orders(shop_id, created_at desc);
create index if not exists orders_shop_status on orders(shop_id, status);
create index if not exists orders_driver on orders(driver_id);

create table if not exists reviews (
  id         text primary key,
  shop_id    text not null references shops(id) on delete cascade,
  name       text not null,
  rating     int  not null,
  comment    text not null,
  status     text not null default 'pending',         -- pending | approved | rejected
  verified   boolean not null default false,
  created_at bigint not null
);
create index if not exists reviews_shop on reviews(shop_id, status);

create table if not exists driver_loc (
  driver_id text primary key references drivers(id) on delete cascade,
  lat double precision not null,
  lng double precision not null,
  ts  bigint not null
);

create table if not exists order_loc (
  order_id text primary key references orders(id) on delete cascade,
  lat double precision not null,
  lng double precision not null,
  ts  bigint not null
);

create table if not exists images (
  name       text primary key,
  shop_id    text not null references shops(id) on delete cascade,
  mime       text not null,
  data       bytea not null,
  created_at bigint not null
);
create index if not exists images_shop on images(shop_id);

create table if not exists rate_limits (
  key      text primary key,
  n        int not null,
  reset_at bigint not null
);

-- Sécurité Supabase : ces tables ne doivent JAMAIS être lisibles via l'API publique (clé anon).
-- Le serveur se connecte avec le rôle postgres, qui n'est pas soumis à la RLS.
alter table owners       enable row level security;
alter table shops        enable row level security;
alter table sessions     enable row level security;
alter table categories   enable row level security;
alter table products     enable row level security;
alter table drivers      enable row level security;
alter table orders       enable row level security;
alter table reviews      enable row level security;
alter table driver_loc   enable row level security;
alter table order_loc    enable row level security;
alter table images       enable row level security;
alter table rate_limits  enable row level security;

do $$
declare r text;
begin
  foreach r in array array['anon','authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on all tables in schema public from %I', r);
    end if;
  end loop;
end $$;

-- Abonnements (migration automatique)

alter table shops add column if not exists sub_until bigint;
alter table shops add column if not exists sub_plan  text not null default 'trial';   -- trial | monthly | yearly | custom
update shops set sub_until = created_at + 7776000000 where sub_until is null;          -- anciennes boutiques : 90 jours d'essai
create table if not exists payments (
  id         text primary key,
  shop_id    text not null references shops(id) on delete cascade,
  plan       text not null,                      -- monthly | yearly | custom
  amount     bigint not null,
  months     int not null default 0,
  method     text not null default '',
  note       text not null default '',
  new_until  bigint not null,
  created_at bigint not null
);
create index if not exists payments_shop on payments(shop_id, created_at desc);
alter table payments enable row level security;
