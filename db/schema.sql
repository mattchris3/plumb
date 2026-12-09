-- Plumb standard tables. One database serves every shop: each row says which shop it belongs to.
-- Column names follow shopping_list.yaml. Run this file again at any time: it only creates what is missing.

create schema if not exists plumb;

create table if not exists plumb.shops (
  shop                text primary key,
  -- How the figures in the views are worked out. The shop's deployer sets these.
  speed_window_days   integer not null default 90,  -- "how fast it sells" looks back this many days
  running_out_days    integer not null default 14,  -- an item is on the running-out list at or below this many days of stock
  delivery_days       integer not null default 14,  -- how long a reorder takes to arrive
  check_first_days    integer not null default 45   -- no sale for longer than this: check it still sells before reordering
);
-- Shops created before these settings existed.
alter table plumb.shops add column if not exists delivery_days    integer not null default 14;
alter table plumb.shops add column if not exists check_first_days integer not null default 45;

create table if not exists plumb.items (
  shop          text not null references plumb.shops,
  item_code     text not null,
  item_name     text not null,
  item_kind     text not null check (item_kind in ('stock', 'service')),
  category      text,
  unit          text,
  selling_price numeric,
  primary key (shop, item_code)
);

create table if not exists plumb.sales (
  shop                text not null references plumb.shops,
  date                date not null,
  document_no         text not null,
  item                text not null,
  line_type           text not null check (line_type in ('sale', 'return')),
  quantity            numeric not null,
  amount              numeric,
  amount_includes_ppn text not null check (amount_includes_ppn in ('yes', 'no', 'unknown')),
  channel             text,
  source_file         text,
  source_row          integer,
  foreign key (shop, item) references plumb.items (shop, item_code)
);
create index if not exists sales_shop_item_date on plumb.sales (shop, item, date);

create table if not exists plumb.purchases (
  shop        text not null references plumb.shops,
  date        date not null,
  document_no text not null,
  item        text not null,
  line_type   text not null check (line_type in ('purchase', 'return')),
  quantity    numeric not null,
  supplier    text,
  source_file text,
  source_row  integer,
  foreign key (shop, item) references plumb.items (shop, item_code)
);

create table if not exists plumb.stock (
  shop       text not null references plumb.shops,
  item       text not null,
  quantity   numeric not null,
  as_of      date not null,
  count_type text not null check (count_type in ('system', 'physical_count')),
  primary key (shop, item, as_of),
  foreign key (shop, item) references plumb.items (shop, item_code)
);

create table if not exists plumb.stock_rollforward (
  shop           text not null references plumb.shops,
  item           text not null,
  period_from    date not null,
  period_to      date not null,
  opening_qty    numeric not null,
  purchased_qty  numeric not null,
  sold_qty       numeric not null,
  adjustment_qty numeric not null,
  closing_qty    numeric not null,
  primary key (shop, item, period_from, period_to),
  foreign key (shop, item) references plumb.items (shop, item_code)
);

-- Things Plumb noticed in the shop's own item list that look wrong: a category spelled two ways, an item
-- filed under the wrong category, a misspelt name. Plumb never edits the shop's data. A suggestion does
-- nothing until a person accepts it, and then the views show the suggested value in place of the original,
-- which stays in plumb.items. Reloading a shop leaves this table alone, so an ignored suggestion stays ignored.
create table if not exists plumb.suggestions (
  id              bigint generated always as identity primary key,
  shop            text not null references plumb.shops,
  item            text not null,
  field           text not null check (field in ('category', 'item_name', 'unit')),
  kind            text not null,                    -- what sort of problem, in words
  current_value   text,                             -- what the shop's data said when this was found
  suggested_value text,                             -- null: nothing to change, only something to look at
  reason          text not null,
  found_by        text not null check (found_by in ('rule', 'ai')),
  status          text not null default 'open' check (status in ('open', 'accepted', 'ignored')),
  decided_by      text,
  decided_at      timestamptz,
  created_at      timestamptz not null default now(),
  unique (shop, item, field, kind)
);

-- Row level security is on for every table and no policy is defined, so nothing can be read
-- through a public API key. The loader and the assistant's tools connect as the database owner,
-- which is not subject to these rules.
alter table plumb.shops             enable row level security;
alter table plumb.items             enable row level security;
alter table plumb.sales             enable row level security;
alter table plumb.purchases         enable row level security;
alter table plumb.stock             enable row level security;
alter table plumb.stock_rollforward enable row level security;
alter table plumb.suggestions       enable row level security;

-- Second lock: the roles a hosted Postgres gives to public API keys get no rights at all in this
-- schema, now or for anything created later. Skipped on a plain Postgres that has no such roles.
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on schema plumb from %I', r);
      execute format('revoke all on all tables in schema plumb from %I', r);
      execute format('alter default privileges in schema plumb revoke all on tables from %I', r);
    end if;
  end loop;
end $$;
