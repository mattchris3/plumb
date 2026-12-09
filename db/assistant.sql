-- What the Ask Plumb assistant needs in the database: a tamper-evident log of every tool call,
-- and a login that can read the views and nothing else. Safe to run again.

create table if not exists plumb.audit_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  shop       text not null,
  actor      text not null,
  role       text not null,
  tool       text not null,
  input      jsonb not null,
  allowed    boolean not null,
  row_count  integer,
  prev_hash  text not null,
  hash       text not null
);
alter table plumb.audit_log enable row level security;

-- The text that gets hashed for one entry. Each entry includes the hash of the one before it,
-- so changing or deleting any old entry breaks every hash after it.
create or replace function plumb.audit_text(p_prev text, p_at timestamptz, p_shop text, p_actor text, p_role text,
                                            p_tool text, p_input jsonb, p_allowed boolean, p_rows integer)
returns text language sql immutable as $$
  select p_prev || '|' || to_char(p_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || '|' || p_shop || '|' || p_actor
         || '|' || p_role || '|' || p_tool || '|' || p_input::text || '|' || p_allowed::text || '|' || coalesce(p_rows::text, '')
$$;

-- The only way to write the log. Runs with the owner's rights so the assistant's login
-- can add an entry but can never read, change or delete one.
create or replace function plumb.log_call(p_shop text, p_actor text, p_role text, p_tool text,
                                          p_input jsonb, p_allowed boolean, p_rows integer)
returns bigint language plpgsql security definer set search_path = plumb, pg_temp as $$
declare
  v_prev text;
  v_at   timestamptz := clock_timestamp();
  v_id   bigint;
begin
  perform pg_advisory_xact_lock(7586201);                  -- one writer at a time keeps the chain in order
  select hash into v_prev from plumb.audit_log order by id desc limit 1;
  v_prev := coalesce(v_prev, 'start');
  insert into plumb.audit_log (at, shop, actor, role, tool, input, allowed, row_count, prev_hash, hash)
  values (v_at, p_shop, p_actor, p_role, p_tool, p_input, p_allowed, p_rows, v_prev,
          encode(sha256(convert_to(plumb.audit_text(v_prev, v_at, p_shop, p_actor, p_role, p_tool, p_input, p_allowed, p_rows), 'UTF8')), 'hex'))
  returning id into v_id;
  return v_id;
end $$;

-- Returns the id of the first entry that has been altered, or whose link to the entry before it
-- is broken. Returns nothing when the whole log is intact.
create or replace function plumb.verify_audit_log()
returns table (first_bad_id bigint) language sql stable as $$
  select id from (
    select id, hash, prev_hash,
           lag(hash, 1, 'start') over (order by id) as expected_prev,
           encode(sha256(convert_to(plumb.audit_text(prev_hash, at, shop, actor, role, tool, input, allowed, row_count), 'UTF8')), 'hex') as expected_hash
    from plumb.audit_log) t
  where hash <> expected_hash or prev_hash <> expected_prev
  order by id limit 1
$$;

revoke all on function plumb.log_call(text, text, text, text, jsonb, boolean, integer) from public;
revoke all on function plumb.verify_audit_log() from public;
