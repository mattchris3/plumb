// What a person sees first. The suggestions stand in a fixed order, most pressing first. When someone keeps asking about
// one subject, its suggestion moves to the front for them, with the reason beside it and a tap to put it back. This is the
// one thing Plumb changes without asking (decided 27 December 2026), so it stays small: one suggestion moves, none is
// left out, and no figure changes. No AI: it counts days.
import type { Pool } from "pg";

/** Which needs (needs.ts) a suggestion answers. */
export const SERVES: Record<string, string> = {
  to_order: "what_to_buy", check_first: "what_to_buy", not_adding_up: "records", adjusted: "records",
  selling_less: "sales", selling_more: "sales", not_selling: "slow_stock",
};
export const LOOK_BACK_DAYS = 30;
/** Asked on this many different days. Days, not questions, so one long conversation does not count as a habit. PLUMB_ORDER_AFTER=1 is for trying it out. */
export const enoughDays = () => { const n = Number(process.env.PLUMB_ORDER_AFTER); return Number.isInteger(n) && n > 0 ? n : 3; };

export interface Asked { need: string; days: number; times: number }
/** place: where it usually stands, counted from 0, so the page can make room for it instead of dropping another. */
export interface First { list: string; need: string; days: number; place: number }

/** The suggestion to move to the front, or null to leave the order alone. lists: today's suggestions in the usual order. fixed: put back by this person. */
export function firstFor(lists: string[], asked: Asked[], fixed: string[], enough = enoughDays()): First | null {
  const about = lists.flatMap((list, i) => {
    const found = asked.find((a) => a.need === SERVES[list]);
    // One that was put back steps aside for the next, unless its usual place is the first anyway.
    return found && found.days >= enough && (i === 0 || !fixed.includes(found.need)) ? [{ list, i, ...found }] : [];
  }).sort((a, b) => b.days - a.days || b.times - a.times || a.i - b.i)[0];
  return about && about.i > 0 ? { list: about.list, need: about.need, days: about.days, place: about.i } : null;
}

/** What this person asked about lately. Only questions they typed: a tapped one was Plumb's own idea, and counting it would prove Plumb right. */
export async function askedLately(db: Pool, shop: string, actor: string, role: string): Promise<Asked[]> {
  return (await db.query<Asked>(
    `select n.need, count(distinct (a.at at time zone 'Asia/Jakarta')::date)::int as days, count(*)::int as times
     from plumb.needs n join plumb.answers a on a.id = n.answer_id
     where a.shop = $1 and a.actor = $2 and a.role = $3 and n.asked_how = 'typed' and a.at > now() - make_interval(days => $4)
     group by n.need order by days desc, times desc, n.need`, [shop, actor, role, LOOK_BACK_DAYS])).rows;
}
export const fixedFor = async (db: Pool, shop: string, actor: string): Promise<string[]> =>
  (await db.query<{ need: string }>("select need from plumb.usual_order where shop = $1 and actor = $2", [shop, actor])).rows.map((r) => r.need);
