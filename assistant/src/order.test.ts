// What must stay true of the order of the suggestions (order.ts). Run with: npm test. No AI, no database.
import assert from "node:assert/strict";
import { test } from "node:test";
import { SUGGESTED } from "./lists.js";
import { NEEDS } from "./needs.js";
import { enoughDays, firstFor, SERVES } from "./order.js";

const lists = ["to_order", "check_first", "not_adding_up", "selling_less", "not_selling", "sales_behind"];
const asked = (need: string, days: number, times = days) => ({ need, days, times });

test("one suggestion moves to the front once its subject was asked about on enough days", () => {
  assert.deepEqual(firstFor(lists, [asked("slow_stock", 3)], [], 3), { list: "not_selling", need: "slow_stock", days: 3, place: 4 });
  assert.equal(firstFor(lists, [asked("slow_stock", 2, 40)], [], 3), null, "many questions on two days are not a habit");
  assert.deepEqual(firstFor(lists, [asked("sales", 4), asked("records", 5)], [], 3), { list: "not_adding_up", need: "records", days: 5, place: 2 });
  assert.equal(firstFor(lists, [asked("records", 4, 4), asked("sales", 4, 9)], [], 3)?.list, "selling_less", "as many days: the most questions");
  assert.equal(firstFor(lists, [asked("sales", 4), asked("records", 4)], [], 3)?.list, "not_adding_up", "all equal: the usual order");
});

test("the order stays as it is when there is no reason to change it", () => {
  assert.equal(firstFor(lists, [asked("what_to_buy", 9), asked("records", 4)], [], 3), null, "what they ask about most is already first");
  assert.equal(firstFor(lists, [asked("slow_stock", 9)], ["slow_stock"], 3), null, "they put it back");
  assert.equal(firstFor(lists, [asked("what_to_buy", 9), asked("records", 4)], ["what_to_buy"], 3), null, "putting back what is first anyway lets nothing past it");
  assert.equal(firstFor(["to_order"], [asked("slow_stock", 9)], [], 3), null, "nothing about it today");
  assert.equal(firstFor(lists, [asked("customers", 9), asked("item", 9), asked("plumb", 9)], [], 3), null);
  assert.equal(firstFor([], [asked("records", 9)], [], 3), null);
});

test("when the one asked about most was put back, the next one may move", () => {
  assert.equal(firstFor(lists, [asked("sales", 5), asked("slow_stock", 3)], ["sales"], 3)?.list, "not_selling");
});

test("it takes three days unless someone is trying it out", () => {
  const before = process.env.PLUMB_ORDER_AFTER;
  for (const [set, days] of [["", 3], ["abc", 3], ["0", 3], ["1", 1]] as const) { process.env.PLUMB_ORDER_AFTER = set; assert.equal(enoughDays(), days, set); }
  if (before === undefined) delete process.env.PLUMB_ORDER_AFTER; else process.env.PLUMB_ORDER_AFTER = before;
});

test("every suggestion that serves a need names a real one", () => {
  for (const list of SUGGESTED) assert.ok(SERVES[list] && NEEDS[SERVES[list]!], list);
});
