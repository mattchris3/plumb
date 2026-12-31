// What must stay true of what the owner tells Plumb (told.ts). Run with: npm test. No AI, no database.
import assert from "node:assert/strict";
import { test } from "node:test";
import { splitNeed, type Need } from "./needs.js";
import { markIn, needWhenTold, readTold, saidBefore, savedNeed, splitTold, spotOrdered, settleItem, spotRest, spotTaken, tidy } from "./told.js";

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

test("a correction without an item gets the only one it can be about", () => {
  const t = { kind: "correction" as const, item: null, item_name: null };
  assert.equal(settleItem(t, "no, we have more", ["My figure is from the stock list.", "LED lamp 12W has 9 pcs."], items).item, "200101");
  assert.equal(settleItem(t, "no, we have more", ["LED lamp 12W or Trim oak?", "LED lamp 12W has 9 pcs."], items).item, null);
  assert.equal(settleItem(t, "no, we have more", ["Which?", ""], items).item, null);
  assert.equal(settleItem({ ...t, kind: "decision" }, "make it 60", ["Good.", "LED lamp 12W has 9 pcs."], items).item, null);
});

test("a decision about the rest names no single item", () => {
  const t = { kind: "decision" as const, item: "200101", item_name: "LED lamp 12W" };
  for (const m of ["The rest I'll discount.", "Sisanya saya diskon saja."]) assert.equal(settleItem(t, m, [], items).item, null, m);
  assert.equal(settleItem(t, "60 of the LED lamp 12W, the rest later", [], items).item, "200101");
  assert.equal(settleItem(t, "make it 60", [], items).item, "200101");
});

test("Plumb never says itself that it noted something", () => {
  assert.equal(tidy("Baik, saya catat angka Anda 115 pcs."), "Baik, saya pahami angka Anda 115 pcs.");
  assert.equal(tidy("Saya sudah mencatat 5 pcs."), "Saya sudah memahami 5 pcs.");
  for (const t of ["Penjualan tercatat sampai 28 November.", "Catatan: 5 pcs.", "Anda catat 5 pcs"]) assert.equal(tidy(t), t);
});

test("turning advice down is no correction of a figure", () => {
  for (const m of ["232 is too many. I only have money for about half.", "232 terlalu banyak. Uang saya hanya cukup untuk setengahnya.", "That's too much, we have money for half"]) assert.equal(readTold("correction | 200101", m, items, seen), null, m);
  for (const m of ["108 is too many, we have 100", "Terlalu banyak, saya hitung ada 100", "Too many. I counted 9."]) assert.equal(readTold("correction | -", m, items, seen)?.kind, "correction", m);
  assert.equal(readTold("decision | 200101", "That is too many, make it 5.", items, seen)?.kind, "decision");
});

test("a decision about the rest is seen when Plumb forgets to mark it", () => {
  const none = { kind: "decision", item: null, item_name: null };
  for (const m of ["The rest I'll discount.", "Sisanya saya diskon saja.", "I'll return all of them"]) assert.deepEqual(spotRest(m, "Got it. Shall I show prices?"), none, m);
  for (const m of ["Show me the rest", "Should I discount the rest?", "I'll look at the rest later", "Tunjukkan sisanya", "I'll discount it", "Sisanya tidak saya diskon"]) assert.equal(spotRest(m, "Good."), null, m);
  assert.equal(spotRest("The rest I'll discount.", "Which ones do you mean?"), null);
});

test("a weekday beside a date, a bare 'Noted' and a list that is not there are taken out", () => {
  assert.equal(tidy("The last day is Saturday 2026-11-28."), "The last day is 2026-11-28.");
  assert.equal(tidy("Up to Saturday, 28 November 2026 (Saturday)."), "Up to 28 November 2026.");
  assert.equal(tidy("Sampai Sabtu, 28 November 2026."), "Sampai 28 November 2026.");
  assert.equal(tidy("Noted \u2014 the other four."), "Understood \u2014 the other four.");
  assert.equal(tidy("There is no figure for today yet. The last days that are in:"), "There is no figure for today yet.");
  assert.equal(tidy("Sales stop at 28 November.\nThe latest day:"), "Sales stop at 28 November.");
  for (const t of ["Here are two:\n- A, 5 pcs\n- B, 3 pcs", "As noted, 5 pcs.", "Minggu 16 November: 233 pcs", "Which one:"]) assert.equal(tidy(t), t);
});

test("a decision Plumb took in its own words is noted when it forgets the mark", () => {
  assert.equal(spotTaken("Oke, LED lamp 12W 60 saja.", "Baik, LED lamp 12W 60 pcs saya anggap sudah dipesan.", items)?.item, "200101");
  assert.equal(spotTaken("OK, 60 of the LED lamp 12W then.", "Got it, I'll take 60 pcs of LED lamp 12W as ordered.", items)?.item, "200101");
  assert.equal(spotTaken("Sisanya saya diskon", "Baik, saya anggap sisanya Anda diskon.", items)?.item, null);
  for (const [m, a] of [["How many LED lamp 12W?", "I'll take it that you mean the lamp."], ["LED lamp 12W 60 saja", "Baik, stoknya 5 pcs."], ["60 then", "I'll take that as ordered?"], ["the 12W one. customer needs 10", "I'll take that as LED lamp 12W: 5 pcs left."]]) assert.equal(spotTaken(m, a, items), null, m);
});

test("putting the wording right never takes a figure or a name out", () => {
  for (const t of ["Mirror bevel clear, Mirror round, dll. sudah habis, pesan 317 pcs, sebagai berikut", "You sold 170 pcs vs. 162 pcs last week, and these are the items",
    "1. Mirror bevel clear, 5 left\n2. Wall panel black, 9 left, by week", "Mirror bevel clear has 5 left\nWall panel black has 9 left"]) assert.equal(tidy(`${t}:`), `${t}.`);
  for (const t of ["Setiap Senin 5 pcs terjual", "Sunday 10 and Monday 12 pcs.", "Paint Monday 20 Lit: 4 left.", "Saturday Decor 12 pcs", "Sales by day (Monday) are not in.", "Two options:",
    "Stok yang kami catat 108 pcs.", "Mau saya catat sebagai pesanan?", "Baik, saya catat sebagai pesanan?", "Noted - Book A5 has 4 left.", "Noted Pad A5: 3 pcs."]) assert.equal(tidy(t), t);
  assert.equal(tidy("Sales were best on Saturday (28 November)."), "Sales were best on 28 November.");
  assert.equal(tidy("Paling banyak hari Sabtu (28 November)."), "Paling banyak tanggal 28 November.");
  assert.equal(tidy("OK, noted. Next?"), "OK, understood. Next?");
  assert.equal(tidy("Baik, dicatat."), "Baik.");
});

test("no decision is guessed from what is none", () => {
  for (const m of ["I'll come back to the rest later", "Tell me about the others, I'll wait", "Both are fine, I'll wait", "I'll go through the rest tomorrow", "Semua barang saya jual di toko ini", "Sisanya jangan saya diskon", "I won't discount the rest"])
    assert.equal(spotRest(m, "Good."), null, m);
  for (const [m, a] of [["I have not ordered it", "Then I'll take it as not ordered."], ["Belum saya pesan", "Baik, saya anggap belum dipesan."], ["LED lamp 12W terlalu mahal", "Baik, saya anggap Anda tidak jadi memesan LED lamp 12W."],
    ["feels quiet lately", "I take it you mean the whole shop, not what to order."], ["the first one", "I'll take the first one, LED lamp 12W, to order."]]) assert.equal(spotTaken(m, a, items), null, m);
  assert.equal(spotOrdered("Customer already ordered the LED lamp 12W", "LED lamp 12W has 5 left.", items, seen), null);
});

test("a real correction with 'too many' is kept, one about money is not", () => {
  for (const m of ["Terlalu banyak, di rak cuma ada 11", "Terlalu banyak, kami punya 11 saja", "Terlalu banyak itu, yang benar 11", "That's too much, it should be 11"]) assert.equal(readTold("correction | -", m, items, seen)?.kind, "correction", m);
  for (const m of ["too many, I have only 2 million", "too many, we have no space", "I can't afford that, we have rent to pay", "Terlalu banyak stok, uangnya tidak cukup", "terlalu mahal, saya cuma punya 20 juta"]) assert.equal(readTold("correction | -", m, items, seen), null, m);
});

test("the longest item name wins, and odd spaces do not matter", () => {
  const t = { kind: "correction" as const, item: null, item_name: null }, more = [{ code: "1", name: "Mirror", category: null }, { code: "2", name: "Mirror round", category: null }, { code: "3", name: "Trim profile  black ", category: null }];
  assert.equal(settleItem(t, "The Mirror round is wrong", [], more).item, "2");
  assert.equal(settleItem(t, "The Trim profile black is wrong", [], more).item, "3");
  assert.equal(settleItem({ ...t, kind: "decision", item: "2" }, "yang kedua saya pesan 60", [], more).item, "2");
});
