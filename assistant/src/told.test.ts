// What must stay true of what the owner tells Plumb (told.ts). Run with: npm test. No AI, no database.
import assert from "node:assert/strict";
import { test } from "node:test";
import { splitNeed, type Need } from "./needs.js";
import { markIn, needWhenTold, readTold, saidBefore, savedNeed, splitTold, spotOrdered } from "./told.js";

const items = [{ code: "200101", name: "LED lamp 12W", category: null }, { code: "200102", name: "Trim oak", category: null }];
const seen = ['[{"item":"200101","item_name":"LED lamp 12W"}]'];
const need = (result: Need["result"], reason: string | null): Need => ({ need: "money", result, reason, missing: null, by: "plumb" });

test("the owner never sees the line, however it is dressed up", () => {
  const line = ">> told | decision | 200101";
  for (const l of [line, `**${line}**`, `- ${line}`, `\`${line}\``, "told | decision | 200101", ">> told: decision | 200101", "told: decision | 200101", "1. >> told decision | 200101", "| told | decision | 200101 |", "» told | keputusan | item 200101"]) {
    const got = splitTold(splitNeed(`Good.\n${l}\n>> need | what_to_buy | answered | - | -`).text);
    assert.equal(got.text.trim(), "Good.", l);
    assert.equal(readTold(got.line, "ordered it", items, seen)?.item, "200101", l);
  }
  const one = splitTold("Good. >> need | item | answered | - | - >> told | decision | 200101 >> prices | What does it cost?");
  assert.equal(readTold(one.line, "ordered it", items, seen)?.item, "200101");
  assert.match(one.text, /need \| item[^]*prices/);
  for (const text of ["You told | me", "As told | before", "Told: we have none", "You told me: decision made", ">> prices | What was I told?"]) assert.deepEqual(splitTold(text), { text, line: null });
});

test("a question is never taken for a decision", () => {
  assert.equal(readTold("decision | -", "Should I order 60?", items, seen), null);
  assert.equal(readTold("decision | -", "What? Why?", items, seen), null);
  assert.equal(readTold("decision | -", "Already ordered that. What is next?", items, seen)?.kind, "decision");
  assert.equal(readTold("correction | -", "no we have 11", items, seen)?.kind, "correction");
  for (const q of ["Should I order 1.500?", "Is the LED 2.4m enough?", "Apa saya pesan 1.250 pcs saja?", "Should I order 60? Thanks", "Hi! Should I order 60?", "Should I order 60", "No, should I order 60?", "If I order 60, is it enough?", "What if, say, 60"])
    assert.equal(readTold("decision | 200101", q, items, seen), null, q);
  for (const t of ["Already ordered that, what's next?", "No, we have 11, right?", "OK 60 lamps", "Itu sudah saya pesan, lalu apa?", "make it 1.500", "The rest I'll discount."]) assert.ok(readTold("decision | -", t, items, seen), t);
  assert.equal(readTold("wish | -", "I want 60", items, seen), null);
  assert.equal(readTold(null, "I ordered 60", items, seen), null);
});

test("an item counts only when a tool gave it", () => {
  assert.deepEqual(readTold("decision | 200101", "60 lamps", items, seen), { kind: "decision", item: "200101", item_name: "LED lamp 12W" });
  for (const code of ["200102", "999999", "-", ""]) assert.equal(readTold(`decision | ${code}`, "60 lamps", items, seen)?.item, null, code);
});

test("only what Plumb lacks is said to be saved", () => {
  assert.equal(savedNeed(need("not_answered", "locked")), "whole");
  assert.equal(savedNeed(need("partly", "not_built")), "part");
  for (const n of [need("answered", null), need("not_answered", null), need("not_answered", "old_data"), need("not_answered", "unclear"), need("not_answered", "not_allowed")]) assert.equal(savedNeed(n), null);
});

test("a need is said to be saved once, and another need is said too", () => {
  const of = (missing: string | null, reason = "not_imported"): Need => ({ need: "customers", result: "not_answered", reason, missing, by: "plumb" });
  const before = [{ need: of("customer debts"), how: "whole" as const }];
  assert.ok(saidBefore(of("debts of each customer"), "whole", before));
  assert.ok(!saidBefore(of("phone numbers"), "whole", before));
  assert.ok(!saidBefore(of("customer debts"), "part", before));
});

test("someone who only told Plumb something counts as answered", () => {
  assert.deepEqual(needWhenTold({ ...need("not_answered", "old_data"), missing: "current count" }), need("answered", null));
  assert.equal(needWhenTold(need("not_answered", null)).result, "answered");
  assert.equal(needWhenTold(need("partly", "locked")).result, "partly");
});

test("the mark on the need line is read, and an unmarked line has none", () => {
  const { line } = splitNeed("Good.\n>> need | what_to_buy | answered | - | - | decision 200101");
  assert.equal(readTold(markIn(line), "ordered it", items, seen)?.item, "200101");
  for (const l of [">> need | item | answered | - | - | -", ">> need | item | answered | - | -", ">> need | sales | partly | not_built | decision support"]) assert.equal(readTold(markIn(splitNeed(l).line), "I bought it", items, seen), null, l);
});

test("a plain 'already ordered' is seen when Plumb forgets to mark it", () => {
  const good = "Baik, LED lamp 12W sudah dalam perjalanan. Mari lihat barang lain.";
  for (const m of ["Itu sudah saya pesan kemarin.", "Already ordered that", "udah dipesan"]) assert.equal(spotOrdered(m, good, items, seen)?.item, "200101", m);
  for (const m of ["Sudah dipesan belum?", "Itu belum sudah saya pesan", "What is already ordered?", "ordered list please"]) assert.equal(spotOrdered(m, good, items, seen), null, m);
  assert.equal(spotOrdered("Already ordered that", "Which one: LED lamp 12W or Trim oak?", items, seen), null);
  assert.equal(spotOrdered("Already ordered that", "LED lamp 12W and Trim oak are on their way.", items, seen), null);
});

test("the delivery time is a setting, never a correction", () => {
  for (const m of ["No, deliveries take 20 days now.", "Bukan, pengiriman butuh 20 hari.", "The delivery time is 3 weeks"]) assert.equal(readTold("correction | -", m, items, seen), null, m);
  for (const m of ["No, a delivery of 40 came in", "no, we have 11", "Bukan, kiriman kemarin 40 pcs", "Not right, 5 sold in 90 days"]) assert.equal(readTold("correction | -", m, items, seen)?.kind, "correction", m);
});
