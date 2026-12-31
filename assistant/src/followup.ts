// One tap about what the owner did with order advice: "You asked what to order. What did you do?" It is the only way to
// learn whether the advice was any good. Decided 27 December 2026: at most once a day, and only after advice. So it comes
// on a later day than the advice, about the newest advice only, and an answer or a "skip" ends it. No AI, and no figure
// changes because of it.
import type { Pool } from "pg";

export const DID = ["ordered", "changed", "not_ordered", "skipped"] as const;
export const UP_TO_DAYS = 7;      // older advice is not asked about: nobody remembers
const DAY = (at: string) => `(${at} at time zone 'Asia/Jakarta')::date`;

// They have not told what they did already, in the message that got the advice or in a later one.
const UNSAID = `not exists (select 1 from plumb.answers b join plumb.needs n on n.answer_id = b.id
  where b.shop = a.shop and b.actor = a.actor and b.id >= a.id and n.told = 'decision')`;

export interface Followup { id: number; question: string; day: string }

/** What to ask this owner today, or null. Asking it is written down at once, so a second one never comes the same day. */
export async function followupFor(db: Pool, shop: string, actor: string): Promise<Followup | null> {
  await db.query(
    `insert into plumb.followups (answer_id, shop, actor, asked_on)
     select a.id, a.shop, a.actor, ${DAY("now()")}
     from (select * from plumb.answers where shop = $1 and actor = $2 and role = 'owner' and at > now() - make_interval(days => $3)
             and tool_calls @> '[{"tool": "order_advice", "outcome": "ok"}]' order by id desc limit 1) a
     where ${DAY("a.at")} < ${DAY("now()")} and a.verdict is distinct from 'wrong' and a.forgotten_at is null
       and ${UNSAID}
     on conflict do nothing`, [shop, actor, UP_TO_DAYS]);
  return (await db.query<Followup>(
    `select a.id::int as id, a.question, ${DAY("a.at")}::text as day from plumb.followups f join plumb.answers a on a.id = f.answer_id
     where f.shop = $1 and f.actor = $2 and f.asked_on = ${DAY("now()")} and f.did is null and a.forgotten_at is null and ${UNSAID}`, [shop, actor])).rows[0] ?? null;
}

/** Save the tap, once. False when there was nothing to answer. */
export async function saveFollowup(db: Pool, shop: string, actor: string, id: number, did: string): Promise<boolean> {
  const { rowCount } = await db.query("update plumb.followups set did = $4, at = now() where answer_id = $3 and shop = $1 and actor = $2 and did is null", [shop, actor, id, did]);
  return rowCount === 1;
}
