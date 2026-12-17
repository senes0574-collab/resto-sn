'use strict';
/** Migrations idempotentes : appliquées à chaque démarrage à froid, sans effet si déjà faites. */
module.exports = `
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
`;
