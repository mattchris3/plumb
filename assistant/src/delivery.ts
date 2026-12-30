// How long the shop's supplier takes, set by the owner. It changes figures (what to order, how many, what counts as
// urgent), so the owner sees what would change before saying yes. The preview is not a second copy of the rule: the new
// number is put in place inside a transaction, the same views are read, and it is taken back.
import type { Pool, PoolClient } from "pg";

export const LEAST_DAYS = 1, MOST_DAYS = 180;
export const SHOWN = 6;      // items named in the preview; the rest are counted

export interface Row { item: string; item_name: string; unit: string | null; order: number | null; at_least: boolean; listed: boolean; urgent: boolean }
export interface Change { item: string; item_name: string; unit: string | null; now: number | null; then: number | null; at_least: boolean }
export interface Side { days: number; warn: number; to_order: number; urgent: number }

/** A whole number of days in range, or null. */
export function readDays(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\s*\d{1,4}\s*$/.test(value) ? Number(value) : NaN;
  return Number.isInteger(n) && n >= LEAST_DAYS && n <= MOST_DAYS ? n : null;
}
/** The warning line keeps its distance to the delivery time: 30 and 45 become 21 and 36. */
export const warnFor = (days: number, before: { delivery_days: number; running_out_days: number }) =>
  days + Math.max(before.running_out_days - before.delivery_days, 0);

/** Which orders change, the biggest change for its size first. */
export function compare(before: Row[], after: Row[]): Change[] {
  const was = new Map(before.map((r) => [r.item, r]));
  const share = (c: Change) => Math.abs((c.then ?? 0) - (c.now ?? 0)) / Math.max(c.then ?? 0, c.now ?? 0, 1);
  return after.map((r) => ({ item: r.item, item_name: r.item_name, unit: r.unit, now: was.get(r.item)?.order ?? null, then: r.order, at_least: r.at_least || (was.get(r.item)?.at_least ?? false) }))
    .filter((c) => c.now !== c.then).sort((a, b) => share(b) - share(a) || a.item_name.localeCompare(b.item_name));
}

interface Settings { delivery_days: number; running_out_days: number; order_covers_days: number }
const settings = async (db: Pool | PoolClient, shop: string, lock = false) =>
  (await db.query<Settings>(`select delivery_days, running_out_days, order_covers_days from plumb.shops where shop = $1${lock ? " for update" : ""}`, [shop])).rows[0];
const advice = async (db: PoolClient, shop: string) => (await db.query<Row>(
  `select item, item_name, unit, suggested_order::float8 as order, at_least,
          advice = 'order' as listed, advice = 'order' and status in ('out of stock', 'order now') as urgent
   from plumb.v_order_advice where shop = $1`, [shop])).rows;
const side = (s: { days: number; warn: number }, rows: Row[]): Side => ({ ...s, to_order: rows.filter((r) => r.listed).length, urgent: rows.filter((r) => r.urgent).length });

interface Last { id: string; from: number; to: number; warn_from: number; warn_to: number; at: string }
/** The last time the owner changed it, from the audit log. before: only changes up to that moment. */
export const lastChange = async (db: Pool | PoolClient, shop: string, before: string | null = null): Promise<Last | undefined> =>
  (await db.query<Last>(
    `select id::text, (input->>'from')::int as from, (input->>'to')::int as to, (input->>'warn_from')::int as warn_from, (input->>'warn_to')::int as warn_to, at
     from plumb.audit_log where shop = $1 and tool = 'delivery_time_set' and allowed and ($2::timestamptz is null or at <= $2) order by id desc limit 1`, [shop, before])).rows[0];

/** The delivery time now, and the last time the owner changed it, from the audit log. */
export async function current(db: Pool, shop: string) {
  const s = await settings(db, shop);
  const last = await lastChange(db, shop);
  // Set by hand since then: the last change says nothing about today's number.
  return s && { days: s.delivery_days, warn: s.running_out_days, covers: s.order_covers_days, last: last && last.to === s.delivery_days && last.warn_to === s.running_out_days ? { from: last.from, at: last.at } : null };
}

/** What would change with this many days. Nothing is kept. */
export async function preview(db: Pool, shop: string, days: number) {
  const client = await db.connect();
  try {
    await client.query("begin isolation level repeatable read");      // both readings see the same stock and sales
    await client.query("set local lock_timeout = '5s'");
    const s = (await settings(client, shop))!, warn = warnFor(days, s);
    const before = await advice(client, shop);
    await client.query("update plumb.shops set delivery_days = $2, running_out_days = $3 where shop = $1", [shop, days, warn]);
    const after = await advice(client, shop);
    const changes = compare(before, after);
    return { now: side({ days: s.delivery_days, warn: s.running_out_days }, before), then: side({ days, warn }, after), changes: changes.slice(0, SHOWN), changed: changes.length };
  } finally {
    await client.query("rollback").catch(() => {});
    client.release();
  }
}

/** Put it in place and write it in the audit log, both or neither. "back" takes back the last change, warning line
 *  included, even when the old numbers were set by hand and are outside what this page offers. */
export async function change(db: Pool, shop: string, actor: string, to: number | "back"): Promise<void> {
  const client = await db.connect();
  try {
    await client.query("begin");
    await client.query("set local lock_timeout = '5s'");
    const s = (await settings(client, shop, true))!;
    const last = to === "back" ? await lastChange(client, shop) : undefined;
    const undo = last && last.to === s.delivery_days && last.warn_to === s.running_out_days ? last : null;     // pressed twice, or changed since: nothing to take back
    const days = to === "back" ? undo?.from ?? s.delivery_days : to;
    if (s.delivery_days !== days) {
      const warn = undo ? undo.warn_from : warnFor(days, s);
      await client.query("update plumb.shops set delivery_days = $2, running_out_days = $3 where shop = $1", [shop, days, warn]);
      await client.query("select plumb.log_call($1, $2, 'owner', 'delivery_time_set', $3::jsonb, true, 1)",
        [shop, actor, JSON.stringify({ from: s.delivery_days, to: days, warn_from: s.running_out_days, warn_to: warn })]);
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
