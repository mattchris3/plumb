// The questions Plumb offers next (checkNext in plumb.ts). Run with: npm test. No AI, no database.
import assert from "node:assert/strict";
import { test } from "node:test";
import { untracedNumbers } from "./checks.js";
import { checkNext, newConversation, staysOn, today, withoutDays } from "./plumb.js";

test("a question already asked is not offered again in other words", () => {
  const session = { shop: "toko contoh", role: "owner" as const, actor: "test" };
  const offer = (asked: string, question: string, language: "en" | "id" = "id") =>
    checkNext([{ tool: "not_selling", question }], session, { ...newConversation(), asked: [asked] }, language).next.length;
  assert.equal(offer("Barang apa yang tidak laku?", "Barang yang tidak laku apa saja?"), 0);
  assert.equal(offer("What is running out?", "What is running out now?", "en"), 0);
  assert.equal(offer("Barang apa yang tidak laku?", "Barang apa yang paling laku?"), 1);
  assert.equal(offer("Which items sold in October but not November?", "Which items sold in November but not October?", "en"), 1);
  assert.equal(offer("How fast does Trim oak sell?", "How fast does Trim silver sell?", "en"), 1);
});

test("today is the day in Indonesia", () => {
  process.env.PLUMB_TODAY = "2026-12-31";
  assert.equal(today(), "2026-12-31");
  delete process.env.PLUMB_TODAY;
  assert.match(today(), /^20\d\d-\d\d-\d\d$/);
});

test("'I mean the whole shop' stays on the question before it", () => {
  const stays = (q: string, need = "sales", before: string | undefined = "feels quiet lately") => staysOn(q, before, need) !== null;
  for (const q of ["I mean the whole shop.", "the whole shop", "No, the entire store", "Maksud saya seluruh toko.", "Bukan, seluruh toko", "semua toko"]) assert.ok(stays(q), q);
  for (const q of ["What needs attention in the whole shop?", "How is the whole shop doing?", "Apa yang perlu dikerjakan di seluruh toko?", "the whole list"]) assert.ok(!stays(q), q);
  assert.ok(!stays("the whole shop", "start_of_day"));
  assert.equal(staysOn("the whole shop", undefined, "sales"), null);
});

test("a day given with the question is no figure, and any other day still is", () => {
  const left = (t: string) => untracedNumbers(withoutDays(t, ["2026-12-31", "2026-12-05", "2026-11-28"]), []);
  assert.deepEqual(left("Stock of 2026-12-05, sales up to 28 November 2026, stok per 5 Desember 2026, today is December 31, 2026."), []);
  assert.deepEqual(left("The stock list is dated 2026-12-30."), ["12", "30", "2026"]);
  assert.deepEqual(left("31 pcs left"), ["31"]);
});
