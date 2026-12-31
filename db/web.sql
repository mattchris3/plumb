-- What Plumb needs when it runs on the web: a count of what the AI was used for, and a note of which log lines were copied out.
-- Safe to run again.

-- One line per question and per call to the AI. what: a question counts towards the day, a call towards the month's money.
create table if not exists plumb.ai_use (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default clock_timestamp(),
  shop       text not null,
  actor      text not null,
  what       text not null check (what in ('question', 'call')),
  dollars    numeric not null default 0 check (dollars >= 0),     -- the most it can cost, until it is settled
  settled_at timestamptz
);
create index if not exists ai_use_shop_at on plumb.ai_use (shop, at);
alter table plumb.ai_use enable row level security;

-- Each takes the shop's lock first, so two at the same moment are counted one after the other.
create or replace function plumb.ai_question(p_shop text, p_actor text, p_most integer)
returns boolean language plpgsql security definer set search_path = plumb, pg_temp as $$
begin
  perform pg_advisory_xact_lock(hashtext('plumb ai ' || p_shop));
  if (select count(*) from plumb.ai_use where shop = p_shop and what = 'question'
        and at >= date_trunc('day', clock_timestamp() at time zone 'Asia/Jakarta') at time zone 'Asia/Jakarta') >= p_most then
    return false;
  end if;
  insert into plumb.ai_use (shop, actor, what, settled_at) values (p_shop, p_actor, 'question', now());
  return true;
end $$;

create or replace function plumb.ai_reserve(p_shop text, p_actor text, p_dollars numeric, p_most numeric)
returns bigint language plpgsql security definer set search_path = plumb, pg_temp as $$
declare v_id bigint;
begin
  perform pg_advisory_xact_lock(hashtext('plumb ai ' || p_shop));
  if (select coalesce(sum(dollars), 0) from plumb.ai_use where shop = p_shop and what = 'call'
        and at >= date_trunc('month', clock_timestamp() at time zone 'Asia/Jakarta') at time zone 'Asia/Jakarta') + p_dollars > p_most then
    return null;
  end if;
  insert into plumb.ai_use (shop, actor, what, dollars) values (p_shop, p_actor, 'call', p_dollars) returning id into v_id;
  return v_id;
end $$;

-- Once, so a call that is settled cannot be made cheaper afterwards.
create or replace function plumb.ai_settle(p_id bigint, p_shop text, p_dollars numeric)
returns void language sql security definer set search_path = plumb, pg_temp as $$
  update plumb.ai_use set dollars = p_dollars, settled_at = now() where id = p_id and shop = p_shop and what = 'call' and settled_at is null
$$;
revoke all on function plumb.ai_question(text, text, integer) from public;
revoke all on function plumb.ai_reserve(text, text, numeric, numeric) from public;
revoke all on function plumb.ai_settle(bigint, text, numeric) from public;

-- Which lines of the audit log were copied to the store outside (assistant/src/logcopy.ts).
create table if not exists plumb.log_copies (
  name    text primary key,
  last_id bigint not null,
  at      timestamptz not null default now()
);
alter table plumb.log_copies enable row level security;
