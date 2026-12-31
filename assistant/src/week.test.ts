// What the weekly page counts and what it puts first (week.ts). Run with: npm test. No AI, no database.
import assert from "node:assert/strict";
import { test } from "node:test";
import { countWeek, whyRead, type Asked } from "./week.js";

let id = 0;
const row = (more: Partial<Asked> = {}): Asked => ({ id: ++id, day: "2026-12-28", role: "owner", need: "sales", result: "answered", reason: null, how: "typed", again: false, told: null, verdict: null, did: null, ...more });

test("a question kept from staff or saved without a note does not lower the full answers", () => {
  const c = countWeek([row(), row({ result: "not_answered", reason: "not_allowed" }), row({ need: null, result: null, how: null }), row({ result: "partly", how: "next" })]);
  assert.deepEqual([c.questions, c.typed, c.tapped, c.counted, c.full, c.kept, c.unlabelled], [4, 2, 1, 2, 1, 1, 1]);
  assert.deepEqual(c.needs, [{ need: "sales", asked: 3, counted: 2, full: 1 }]);
});
test("an answer marked wrong is no full answer", () => assert.equal(countWeek([row({ verdict: "wrong" })]).full, 0));
test("decisions and corrections are counted apart from questions", () => {
  const c = countWeek([row({ told: "decision" }), row({ told: "correction", day: "2026-12-29" }), row()]);
  assert.deepEqual([c.questions, c.decisions, c.corrections, c.days], [1, 1, 1, 2]);
});
test("what the owner did after advice is counted, a skip is not", () => {
  const c = countWeek([row({ did: "ordered" }), row({ did: "changed" }), row({ did: "changed" }), row({ did: "skipped" }), row()]);
  assert.deepEqual([c.ordered, c.changed, c.not_ordered], [1, 2, 0]);
});
test("a day on which only staff asked is no day the owner came back", () => {
  const c = countWeek([row(), row({ role: "staff", day: "2026-12-29" })]);
  assert.deepEqual([c.days, c.owner_days], [2, 1]);
});
test("what to improve is what goes badly most often, not what is asked most", () => {
  const bad = { result: "not_answered", reason: "not_built" };
  assert.equal(countWeek([row(), row(), row(), row({ need: "money", ...bad }), row({ need: "money", ...bad })]).first, "money");
  assert.equal(countWeek([row(), row(bad)]).first, null);      // once is no pattern
  const item = Array.from({ length: 40 }, (_, i) => row({ need: "item", ...(i < 5 ? bad : {}) })), money = Array.from({ length: 4 }, () => row({ need: "money", ...bad }));
  assert.equal(countWeek([...item, ...money]).first, "money");      // 4 of 4 before 5 of 40
});
test("each answer to read stands once, under what says most", () => {
  assert.equal(whyRead(row({ told: "correction", result: "not_answered" })), "correction");
  assert.equal(whyRead(row({ told: "correction", verdict: "wrong" })), "wrong");
  assert.equal(whyRead(row({ told: "correction", verdict: "right" })), "correction");
  assert.equal(whyRead(row({ result: "not_answered", again: true })), "not_answered");
  assert.equal(whyRead(row({ again: true })), "again");
  assert.equal(whyRead(row({ result: "not_answered", verdict: "right" })), null);
  assert.equal(whyRead(row({ result: "not_answered", reason: "not_allowed" })), null);
  assert.equal(whyRead(row({ told: "decision" })), null);
  assert.equal(whyRead(row()), null);
});
