// One week of real questions, for the person who improves Plumb: what was asked, how much of it got a full answer, and
// what to read first. Code counts; no AI. A week starts on Monday in Indonesia, where the shops are.
//
//   npm run week -- --shop "toko contoh"      every count on the page beside the same count made by the database alone
import type { Pool } from "pg";
import { today } from "./plumb.js";

const ZONE = "Asia/Jakarta", READ = 50;      // the fullest texts one page shows of each kind
const DAY = `(a.at at time zone '${ZONE}')::date`, MONDAY = `date_trunc('week', a.at at time zone '${ZONE}')::date`;

/** What one saved message was: enough to count it, without its words. */
export interface Asked { id: number; day: string; role: string; need: string | null; result: string | null; reason: string | null; how: string | null; again: boolean; told: string | null; verdict: string | null; did: string | null }
export type Why = "correction" | "wrong" | "not_answered" | "partly" | "again";
export interface NeedCount { need: string; asked: number; counted: number; full: number }
export interface Counts { questions: number; typed: number; tapped: number; days: number; owner_days: number; counted: number; full: number; kept: number; unlabelled: number;
  decisions: number; corrections: number; ordered: number; changed: number; not_ordered: number; needs: NeedCount[]; first: string | null }

// A decision or a correction is something the owner told Plumb. It is counted apart, because there was nothing to answer.
const isQuestion = (r: Asked) => r.told === null;
/** Whether it counts towards full answers: not when the person's role may not see it, which is on purpose, nor when nothing noted how it went. */
const counts = (r: Asked) => isQuestion(r) && r.need !== null && r.reason !== "not_allowed";
/** A full answer. One a person marked wrong is none, whatever Plumb said about it. */
const isFull = (r: Asked) => counts(r) && r.result === "answered" && r.verdict !== "wrong";

export function countWeek(rows: Asked[]): Counts {
  const questions = rows.filter(isQuestion), counted = questions.filter(counts), needs = new Map<string, NeedCount>();
  for (const r of questions) {
    if (r.need === null) continue;
    const n = needs.get(r.need) ?? { need: r.need, asked: 0, counted: 0, full: 0 };
    n.asked += 1; n.counted += +counts(r); n.full += +isFull(r);
    needs.set(r.need, n);
  }
  const listed = [...needs.values()].sort((a, b) => b.asked - a.asked || a.need.localeCompare(b.need));
  // The one to improve comes up often and goes badly: how many had no full answer, weighed by how large a part that is, so
  // that 4 of 4 comes before 5 of 40. At least two, because once is no pattern.
  const bad = (n: NeedCount) => n.counted - n.full, weight = (n: NeedCount) => n.counted ? bad(n) ** 2 / n.counted : 0;
  const [worst] = listed.filter((n) => bad(n) >= 2).sort((a, b) => weight(b) - weight(a) || bad(b) - bad(a));
  return { questions: questions.length, typed: questions.filter((r) => r.how === "typed").length, tapped: questions.filter((r) => r.how === "suggestion" || r.how === "next").length,
    days: new Set(rows.map((r) => r.day)).size, owner_days: new Set(rows.filter((r) => r.role === "owner").map((r) => r.day)).size, counted: counted.length, full: counted.filter(isFull).length, kept: questions.filter((r) => r.reason === "not_allowed").length,
    unlabelled: questions.filter((r) => r.need === null).length, decisions: rows.filter((r) => r.told === "decision").length, corrections: rows.filter((r) => r.told === "correction").length,
    // What the owner did with order advice, from the one tap a day (followup.ts), in the week of the advice.
    ordered: rows.filter((r) => r.did === "ordered").length, changed: rows.filter((r) => r.did === "changed").length, not_ordered: rows.filter((r) => r.did === "not_ordered").length,
    needs: listed, first: worst?.need ?? null };
}

/** Why an answer is worth reading, or null. Each stands once, under the first that fits. An answer already marked right needs no second look. */
export function whyRead(r: Asked): Why | null {
  if (r.verdict === "wrong") return "wrong";
  if (r.told === "correction") return "correction";
  if (r.verdict === "right" || !counts(r)) return null;
  return r.result === "not_answered" ? "not_answered" : r.result === "partly" ? "partly" : r.again ? "again" : null;
}
const ORDER: Why[] = ["correction", "wrong", "not_answered", "partly", "again"];

export interface Week { week: string | null; weeks: { week: string; messages: number }[]; so_far: boolean; counts: Counts; more: number; more_decided: number;
  read: ({ id: number; why: Why; missing: string | null; reason: string | null } & Record<string, unknown>)[]; decided: Record<string, unknown>[] }

/** The Mondays with anything saved, newest first. */
const weeksOf = async (db: Pool, shop: string) =>
  (await db.query<{ week: string; messages: number }>(`select ${MONDAY}::text as week, count(*)::int as messages from plumb.answers a where a.shop = $1 group by 1 order by 1 desc`, [shop])).rows;
const rowsOf = async (db: Pool, shop: string, week: string) =>
  (await db.query<Asked>(
    `select a.id::int as id, ${DAY}::text as day, a.role, n.need, n.result, n.reason, n.asked_how as how, coalesce(n.again, false) as again, n.told, a.verdict, f.did
     from plumb.answers a left join plumb.needs n on n.answer_id = a.id left join plumb.followups f on f.answer_id = a.id where a.shop = $1 and ${MONDAY} = $2::date order by a.id`, [shop, week])).rows;

/** One week of a shop: the one asked for, or the newest that has anything. */
export async function weekOf(db: Pool, shop: string, asked?: string | null): Promise<Week> {
  const weeks = await weeksOf(db, shop), week = weeks.find((w) => w.week === asked)?.week ?? weeks[0]?.week ?? null;
  const rows = week ? await rowsOf(db, shop, week) : [];
  const why = new Map(rows.flatMap((r) => { const w = whyRead(r); return w ? [[r.id, w] as const] : []; }));
  const first = [...why].sort((a, b) => ORDER.indexOf(a[1]) - ORDER.indexOf(b[1]) || b[0] - a[0]), shown = first.slice(0, READ).map(([id]) => id);
  const told = rows.filter((r) => r.told === "decision").map((r) => r.id).reverse(), decided = told.slice(0, READ);
  const texts = new Map((await db.query(
    `select a.id::int as id, a.at, a.actor, a.role, a.turn, a.question, a.answer, a.tool_calls, a.flags, a.untraced, a.verdict, a.note, a.eval_id, a.audit, n.reason, n.missing, coalesce(i.item_name, n.told_item) as told_item
     from plumb.answers a left join plumb.needs n on n.answer_id = a.id left join plumb.v_items i on i.shop = a.shop and i.item_code = n.told_item
     where a.shop = $1 and a.id = any($2)`, [shop, [...shown, ...decided]])).rows.map((r) => [r.id as number, { ...r, audit: r.audit ? { verdict: r.audit.verdict, problems: r.audit.problems ?? [] } : null }]));
  const now = new Date(`${today()}T00:00:00Z`);
  now.setUTCDate(now.getUTCDate() - (now.getUTCDay() + 6) % 7);
  return { week, weeks, so_far: week === now.toISOString().slice(0, 10), counts: countWeek(rows), more: first.length - shown.length, more_decided: told.length - decided.length,
    read: shown.flatMap((id) => texts.has(id) ? [{ ...texts.get(id)!, id, why: why.get(id)! }] : []) as Week["read"], decided: decided.flatMap((id) => texts.has(id) ? [texts.get(id)!] : []) };
}

/** The same counts made by the database alone, in other words than the code above, to hold the page against. */
export async function countInDatabase(db: Pool, shop: string, week: string): Promise<Record<string, number>> {
  const from = `from plumb.answers a left join plumb.needs n on n.answer_id = a.id left join plumb.followups f on f.answer_id = a.id
    where a.shop = $1 and a.at >= ($2::date)::timestamp at time zone '${ZONE}' and a.at < ($2::date + 7)::timestamp at time zone '${ZONE}'`;
  const open = "n.told is null and n.answer_id is not null and n.reason is distinct from 'not_allowed'", full = `${open} and n.result = 'answered' and a.verdict is distinct from 'wrong'`;
  const { rows: [all] } = await db.query(
    `select count(*) filter (where n.told is null)::int as questions, count(*) filter (where n.told is null and n.asked_how = 'typed')::int as typed,
            count(*) filter (where n.told is null and n.asked_how <> 'typed')::int as tapped, count(distinct (a.at at time zone '${ZONE}')::date)::int as days,
            count(distinct (a.at at time zone '${ZONE}')::date) filter (where a.role = 'owner')::int as owner_days,
            count(*) filter (where ${open})::int as counted, count(*) filter (where ${full})::int as "full",
            count(*) filter (where n.told is null and n.reason = 'not_allowed')::int as kept, count(*) filter (where n.answer_id is null)::int as unlabelled,
            count(*) filter (where n.told = 'decision')::int as decisions, count(*) filter (where n.told = 'correction')::int as corrections,
            count(*) filter (where f.did = 'ordered')::int as ordered, count(*) filter (where f.did = 'changed')::int as changed, count(*) filter (where f.did = 'not_ordered')::int as not_ordered,
            count(*) filter (where a.verdict = 'wrong' or n.told = 'correction'
              or a.verdict is null and ${open} and (n.result <> 'answered' or n.again))::int as to_read ${from}`, [shop, week]);
  const { rows } = await db.query(`select n.need, count(*)::int as asked, count(*) filter (where ${open})::int as counted, count(*) filter (where ${full})::int as "full" ${from} and n.need is not null and n.told is null group by 1`, [shop, week]);
  return { ...all, ...Object.fromEntries(rows.flatMap((r) => [[`${r.need}: asked`, r.asked], [`${r.need}: counted`, r.counted], [`${r.need}: full answers`, r.full]])) };
}
/** The page's counts under the same names. */
export const flat = ({ counts: { needs, first, ...rest }, read, more }: Week): Record<string, number> =>
  ({ ...rest, to_read: read.length + more, ...Object.fromEntries(needs.flatMap((n) => [[`${n.need}: asked`, n.asked], [`${n.need}: counted`, n.counted], [`${n.need}: full answers`, n.full]])) });
