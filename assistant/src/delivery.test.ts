// What must stay true of the delivery time setting (delivery.ts). Run with: npm test. No AI, no database.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Pool } from "pg";
import { compare, preview, readDays, warnFor, type Row } from "./delivery.js";

test("only a whole number of days from 1 to 180 counts", () => {
  for (const [value, days] of [[21, 21], ["21", 21], [" 7 ", 7], [1, 1], [180, 180]] as const) assert.equal(readDays(value), days);
  for (const value of [0, -3, 181, 2.5, "2.5", "", " ", null, undefined, [21], "3 weeks", "1e2", true, [], {}, NaN, "0x10"]) assert.equal(readDays(value), null, String(value));
});

test("the warning line keeps its distance to the delivery time", () => {
  assert.equal(warnFor(21, { delivery_days: 30, running_out_days: 45 }), 36);
  assert.equal(warnFor(30, { delivery_days: 21, running_out_days: 36 }), 45, "and comes back when it is put back");
  assert.equal(warnFor(10, { delivery_days: 14, running_out_days: 14 }), 10);
  assert.equal(warnFor(20, { delivery_days: 30, running_out_days: 25 }), 20, "never below the delivery time itself");
});

test("the preview names what changes and leaves out what does not", () => {
  const row = (item: string, order: number | null, at_least = false): Row => ({ item, item_name: item, unit: "pcs", order, at_least, listed: order !== null, urgent: false });
  const changes = compare([row("same", 10), row("less", 100), row("gone", 8), row("new", null), row("never", null), row("out", 50)],
    [row("same", 10), row("less", 90), row("gone", null), row("new", 5), row("never", null), row("out", 40, true)]);
  assert.deepEqual(changes.map((c) => [c.item, c.now, c.then]), [["gone", 8, null], ["new", null, 5], ["out", 50, 40], ["less", 100, 90]]);
  assert.equal(changes.find((c) => c.item === "out")?.at_least, true);
});

test("a preview is always taken back, also when reading fails", async () => {
  for (const fails of [false, true]) {
    const sent: string[] = [];
    let released = false;
    const client = { release: () => { released = true; }, query: async (sql: string) => {
      sent.push(sql);
      if (fails && sent.some((q) => q.startsWith("update")) && sql.includes("v_order_advice")) throw new Error("no");
      return { rows: sql.includes("from plumb.shops") ? [{ delivery_days: 30, running_out_days: 45, order_covers_days: 30 }] : [] };
    } };
    const shown = preview({ connect: async () => client } as unknown as Pool, "x", 21);
    if (fails) await assert.rejects(shown); else assert.equal((await shown).then.warn, 36);
    assert.ok(sent.some((q) => q.startsWith("update")));
    assert.equal(sent.at(-1), "rollback");
    assert.ok(!sent.includes("commit") && released);
  }
});
