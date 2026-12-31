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

-- Every question asked through Ask Plumb, with its answer, the tools it called and what the automatic
-- checks made of it. This is what the review step reads to decide what to test next. It survives reloads.
create table if not exists plumb.answers (
  id            bigint generated always as identity primary key,
  at            timestamptz not null default now(),
  shop          text not null,
  actor         text not null,
  role          text not null,
  turn          integer not null default 1,      -- 1 is the first question of a conversation; higher is a follow-up
  question      text not null,
  answer        text not null,
  tool_calls    jsonb not null default '[]',     -- [{tool, input, outcome: ok | refused | failed}]
  flags         text[] not null default '{}',    -- what the automatic checks found; empty means nothing
  untraced      text[] not null default '{}',    -- numbers in the answer that no tool returned
  words         integer,
  tokens_in     integer,
  tokens_out    integer,
  model         text,
  verdict       text check (verdict in ('right', 'wrong')),   -- a person's call; empty until someone looks
  note          text,
  judged_by     text,
  judged_at     timestamptz,
  eval_id       text                             -- set once the question has been turned into a test
);
alter table plumb.answers add column if not exists audit jsonb;   -- the auditor's verdict: {verdict, problems: [{sentence, why}]}
-- Which conversation an answer belongs to, so follow-up questions stay together. Answers saved before this
-- column existed have none.
alter table plumb.answers add column if not exists conversation text;
create index if not exists answers_shop_conversation on plumb.answers (shop, conversation);
alter table plumb.answers add column if not exists forgotten_at timestamptz;   -- when its words were deleted, see forget_old_words
alter table plumb.answers enable row level security;

-- What each question was about and whether the owner got it, worked out in assistant/src/needs.ts. It stands apart from
-- plumb.answers so that the labels can be made again without touching what was asked and said.
create table if not exists plumb.needs (
  answer_id  bigint primary key references plumb.answers on delete cascade,
  shop       text not null,
  need       text not null check (need ~ '^[a-z_]{1,20}$'),   -- one of NEEDS in needs.ts, such as what_to_buy
  result     text not null check (result in ('answered', 'partly', 'not_answered')),
  reason     text check (reason ~ '^[a-z_]{1,20}$'),          -- why not, one of REASONS
  missing    text,                                -- a few words on what was asked for and not given
  asked_how  text not null check (asked_how in ('typed', 'suggestion', 'next')),
  again      boolean not null default false,      -- the owner seems to have had to ask again: a clue, not proof
  labelled_by text not null check (labelled_by in ('plumb', 'code', 'person'))
);
create index if not exists needs_shop on plumb.needs (shop, need);
-- What the owner said instead of asked (assistant/src/told.ts). Their words stay in plumb.answers.
alter table plumb.needs add column if not exists told text check (told in ('decision', 'correction'));
alter table plumb.needs add column if not exists told_item text;
alter table plumb.needs enable row level security;

-- What the owner did with order advice, asked with one tap at most once a day (assistant/src/followup.ts). A line is
-- written when it is asked; did stays empty until they tap.
create table if not exists plumb.followups (
  answer_id bigint primary key references plumb.answers on delete cascade,
  shop      text not null,
  actor     text not null,
  asked_on  date not null,                        -- the day in Jakarta
  did       text check (did in ('ordered', 'changed', 'not_ordered', 'skipped')),
  at        timestamptz,
  unique (shop, actor, asked_on)
);
alter table plumb.followups enable row level security;

-- What a shop taught Plumb about itself. For now its own words for items: "the oak one" is item 200103. Only the owner
-- adds one, by saying yes in the app, and only for their own shop. Taking one back ends it and keeps the line, so the
-- history stays readable. It never touches a figure.
create table if not exists plumb.shop_notes (
  id          bigint generated always as identity primary key,
  shop        text not null,
  kind        text not null check (kind in ('word', 'declined')),   -- declined: the owner said no, so it is not asked again
  said        text not null check (length(said) between 2 and 40),
  item        text not null,                      -- the item code it stands for
  item_name   text not null,                      -- its name when the owner said yes: if that changes, the owner is asked again
  learned_by  text not null,
  learned_at  timestamptz not null default now(),
  conversation text,                              -- where it was learned, in plumb.answers
  ended_at    timestamptz,                        -- taken back, or replaced by a newer meaning
  ended_by    text
);
create unique index if not exists shop_notes_one_meaning on plumb.shop_notes (shop, kind, lower(said)) where ended_at is null;
alter table plumb.shop_notes enable row level security;

-- Plumb moves a suggestion to the front for someone who keeps asking about it (assistant/src/order.ts). A line here means
-- that person put it back, so that subject keeps its usual place for them. Letting Plumb move it again removes the line;
-- both are in the audit log.
create table if not exists plumb.usual_order (
  shop   text not null,
  actor  text not null,
  need   text not null check (need ~ '^[a-z_]{1,20}$'),
  at     timestamptz not null default now(),
  primary key (shop, actor, need)
);
alter table plumb.usual_order enable row level security;

-- The conversations a person chose to keep, shown on the Sessions page. The questions and answers themselves
-- stay in plumb.answers; taking a session off the list deletes nothing there.
create table if not exists plumb.sessions (
  shop      text not null,
  id        text not null,                       -- the conversation in plumb.answers
  actor     text not null,                       -- who kept it
  title     text not null,                       -- its first question
  saved_at  timestamptz not null default now(),
  primary key (shop, id)
);
alter table plumb.sessions enable row level security;
create index if not exists answers_shop_at on plumb.answers (shop, at);

-- The assistant's login can add an answer and record a person's verdict on one, through these two
-- functions only. It cannot read the table.
drop function if exists plumb.log_answer(text, text, text, integer, text, text, jsonb, text[], text[], integer, integer, integer, text);
create or replace function plumb.log_answer(p_shop text, p_actor text, p_role text, p_turn integer, p_question text,
                                            p_answer text, p_tool_calls jsonb, p_flags text[], p_untraced text[],
                                            p_words integer, p_tokens_in integer, p_tokens_out integer, p_model text, p_audit jsonb)
returns bigint language sql security definer set search_path = plumb, pg_temp as $$
  insert into plumb.answers (shop, actor, role, turn, question, answer, tool_calls, flags, untraced, words, tokens_in, tokens_out, model, audit)
  values (p_shop, p_actor, p_role, p_turn, p_question, p_answer, p_tool_calls, p_flags, p_untraced, p_words, p_tokens_in, p_tokens_out, p_model, p_audit)
  returning id
$$;

-- p_verdict is 'right', 'wrong', or null to take a verdict back. Returns false when the shop has no such answer.
create or replace function plumb.judge_answer(p_id bigint, p_shop text, p_actor text, p_role text, p_verdict text, p_note text)
returns boolean language plpgsql security definer set search_path = plumb, pg_temp as $$
begin
  update plumb.answers
     set verdict = p_verdict, note = p_note,
         judged_by = case when p_verdict is null then null else p_actor end,
         judged_at = case when p_verdict is null then null else now() end
   where id = p_id and shop = p_shop and forgotten_at is null;      -- no new words on an answer whose words were deleted
  if not found then
    return false;
  end if;
  perform plumb.log_call(p_shop, p_actor, p_role, 'answer_' || coalesce(p_verdict, 'unjudged'),
                         jsonb_build_object('answer', p_id, 'has_note', coalesce(p_note, '') <> ''), true, 1);      -- never the note itself: the log cannot be emptied
  return true;
end $$;

-- Label an answer that was just saved. It can only label an answer of the same shop, once, and it returns nothing.
create or replace function plumb.log_need(p_answer bigint, p_shop text, p_need text, p_result text, p_reason text, p_missing text, p_how text, p_again boolean, p_by text)
returns void language sql security definer set search_path = plumb, pg_temp set lock_timeout = '2s' as $$
  insert into plumb.needs (answer_id, shop, need, result, reason, missing, asked_how, again, labelled_by)
  select id, shop, p_need, p_result, p_reason, left(p_missing, 80), p_how, p_again, p_by from plumb.answers where id = p_answer and shop = p_shop and p_by <> 'person'
  on conflict (answer_id) do nothing
$$;
revoke all on function plumb.log_need(bigint, text, text, text, text, text, text, boolean, text) from public;

-- Mark that the message behind an answer was a decision or a correction: once, and only for an answer of the same shop.
create or replace function plumb.log_told(p_answer bigint, p_shop text, p_told text, p_item text)
returns boolean language plpgsql security definer set search_path = plumb, pg_temp set lock_timeout = '2s' as $$
begin
  update plumb.needs set told = p_told, told_item = left(p_item, 60) where answer_id = p_answer and shop = p_shop and told is null;
  return found;
end $$;
revoke all on function plumb.log_told(bigint, text, text, text) from public;
-- The assistant's login exists already in a shop that was set up before this function did.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'plumb_reader') then
    grant execute on function plumb.log_need(bigint, text, text, text, text, text, text, boolean, text) to plumb_reader;
    grant execute on function plumb.log_told(bigint, text, text, text) to plumb_reader;
  end if;
end $$;

-- Words are kept for 12 months (decided 27 December 2026). After that the question, the answer and everything that quotes
-- them go for good, and only the labels stay: when, who, which need, how it went, right or wrong. A session kept under
-- Sessions goes with its words. It covers every shop and returns how many answers it emptied. The app runs it when it
-- starts and once a day, and every load runs it too.
create or replace function plumb.forget_old_words()
returns integer language plpgsql security definer set search_path = plumb, pg_temp as $$
declare
  v_shop  record;
  v_total integer := 0;
begin
  for v_shop in
    with old as (
      update plumb.answers a
         set question = '', answer = '', note = null, untraced = '{}', forgotten_at = now(),
             tool_calls = coalesce((select jsonb_agg(c - 'input') from jsonb_array_elements(case jsonb_typeof(a.tool_calls) when 'array' then a.tool_calls else '[]' end) c where jsonb_typeof(c) = 'object'), '[]'),
             audit = case when a.audit is null then null else jsonb_build_object('verdict', a.audit -> 'verdict', 'problems', '[]'::jsonb) end
       where a.at < now() - interval '12 months' and a.forgotten_at is null
      returning a.id, a.shop),
    labels as (update plumb.needs n set missing = null from old where n.answer_id = old.id)
    select shop, count(*)::int as n from old group by shop
  loop
    v_total := v_total + v_shop.n;
    perform plumb.log_call(v_shop.shop, 'plumb', 'owner', 'forget_words', jsonb_build_object('answers', v_shop.n), true, v_shop.n);
  end loop;
  -- A session's title is its first question, so it goes too, or becomes the first question that is still there.
  if v_total > 0 then
    delete from plumb.sessions s where exists (select 1 from plumb.answers a where a.shop = s.shop and a.conversation = s.id and a.forgotten_at is not null)
      and not exists (select 1 from plumb.answers a where a.shop = s.shop and a.conversation = s.id and a.forgotten_at is null);
    update plumb.sessions s set title = (select a.question from plumb.answers a where a.shop = s.shop and a.conversation = s.id and a.forgotten_at is null order by a.at, a.id limit 1)
     where exists (select 1 from plumb.answers a where a.shop = s.shop and a.conversation = s.id and a.forgotten_at is not null);
  end if;
  return v_total;
end $$;
revoke all on function plumb.forget_old_words() from public;

revoke all on function plumb.log_answer(text, text, text, integer, text, text, jsonb, text[], text[], integer, integer, integer, text, jsonb) from public;
revoke all on function plumb.judge_answer(bigint, text, text, text, text, text) from public;
