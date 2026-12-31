// What must stay true of the note each answer carries (needs.ts). Run with: npm test. No AI, no database.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolCall } from "./checks.js";
import { askedAgain, readNeed, splitNeed, type Need } from "./needs.js";

const LINE = ">> need | money | partly | locked | profit";
const ok: ToolCall[] = [{ tool: "order_advice", input: {}, outcome: "ok" }];
const need = (name: string, result: Need["result"], reason: string | null = null): Need => ({ need: name, result, reason, missing: null, by: "plumb" });

test("the owner never sees the line, however it is dressed up", () => {
  for (const line of [LINE, `**${LINE}**`, "**>> need** | money | partly | locked | profit", `\`${LINE}\``, `- ${LINE}`, `3. ${LINE}`, `> ${LINE}`,
    "> need | money | partly | locked | profit", "need | money | partly | locked | profit", `${LINE}\r`, `\`\`\`\n${LINE}\n\`\`\``, ">> need: money | partly | locked | profit"]) {
    const got = splitNeed(`Order the first one.\n${line}`);
    assert.equal(got.text.trim(), "Order the first one.", line);
    assert.equal(readNeed(got.line, ok, null).need, "money", line);
    assert.equal(readNeed(got.line, ok, null).result, "partly", line);
  }
  assert.equal(splitNeed(`Order the first one. ${LINE}`).text, "Order the first one.");
});

test("ordinary text is left alone", () => {
  for (const text of ["You need 3 | 4 pcs", "I need | x", "| Need | Qty |\n| tiles | 4 |", "need | x", ">> prices | Do we need more?", "```\ncode\n```"]) assert.deepEqual(splitNeed(text), { text, line: null });
});

test("a result that is not a plain 'answered' is never saved as one", () => {
  for (const [said, want] of [["partial", "partly"], ["Partly.", "partly"], ["**partly**", "partly"], ["sebagian", "partly"], ["", "partly"], ["hm", "partly"],
    ["unanswered", "not_answered"], ["no", "not_answered"], ["not answered (locked)", "not_answered"], ["Answered.", "answered"]])
    assert.equal(readNeed(`money | ${said} | locked | profit`, ok, null).result, want, said);
  assert.equal(readNeed("money | partly | (locked). | profit", ok, null).reason, "locked");
});

test("a whole answer needs figures, from this question or an earlier one", () => {
  const line = "what_to_buy | answered | - | -";
  assert.equal(readNeed(line, [], null).result, "not_answered");
  assert.equal(readNeed(line, [], null, true).result, "answered");
  assert.equal(readNeed("other | answered | - | -", [], null).result, "answered");
  assert.equal(readNeed(line, ok, "cut off").result, "not_answered");
  assert.equal(readNeed(line, [{ tool: "suppliers", input: {}, outcome: "refused" }], null, true).reason, "not_allowed");
});

test("without the line, the tools say what the need was", () => {
  assert.deepEqual(readNeed(null, ok, null), { need: "what_to_buy", result: "answered", reason: null, missing: null, by: "code" });
  assert.equal(readNeed(null, [{ tool: "show_list", input: { list: "not_selling" }, outcome: "ok" }], null).need, "slow_stock");
});

test("the word need left out is still the line, and a question to tap is not", () => {
  assert.deepEqual(splitNeed("No.\n>> customers | what_to_buy | not_answered | not_imported | customer debts"), { text: "No.", line: "customers|not_answered | not_imported | customer debts" });
  assert.equal(splitNeed("No.\n>> customers | not_answered | not_imported | debts").line, "customers|not_answered | not_imported | debts");
  for (const text of [">> suppliers | Who do I buy from most?", ">> suppliers | Which questions were answered?"]) assert.deepEqual(splitNeed(text), { text, line: null });
});

test("a question no tool was called for, with no line, is told by its words", () => {
  const of = (question: string, line: string | null = null) => readNeed(line, [], null, false, question);
  assert.equal(of("What is already on its way from my suppliers?").need, "what_to_buy");
  assert.equal(of("Siapa yang belum bayar?").need, "customers");
  assert.equal(of("profit this month?", "other | not_answered | - | -").need, "money");
  assert.equal(of("Can I have a day off?").need, "other");
  assert.equal(of("What did I pay?", "suppliers | not_answered | - | -").need, "suppliers");
  assert.equal(of("profit?").by, "code");
});

test("some tools settle the need", () => {
  const call = (tool: string): ToolCall => ({ tool, input: {}, outcome: "ok" });
  assert.equal(readNeed("item | answered | - | -", [call("find_items"), call("order_advice")], null).need, "what_to_buy");
  assert.equal(readNeed("item | answered | - | -", [call("top_sellers")], null).need, "sales");
  assert.equal(readNeed("item | answered | - | -", [call("running_out")], null).need, "what_to_buy");
  assert.equal(readNeed("item | answered | - | -", [call("find_items")], null).need, "item");
  assert.equal(readNeed("other | answered | - | -", [call("shop_overview")], null).need, "plumb");
  assert.equal(readNeed("records | answered | - | -", [call("shop_overview"), call("stock_check")], null).need, "records");
  assert.equal(readNeed("money | not_answered | locked | profit", [call("shop_overview")], null).need, "money");
});

test("people, addresses and amounts are not kept", () => {
  const kept = (missing: string) => readNeed(`customers | not_answered | not_imported | ${missing}`, ok, null).missing;
  for (const text of ["debt of Pak Budi", "Mbak Sari", "Koh Aming debt", "Ci Lani", "H. Umar", "Dr. Sari", "Pak-Budi debt", "call 0812 3456 7890", "a@b.co", "deliver to Jalan Sudirman", "five million rupiah profit"]) assert.equal(kept(text), null, text);
  for (const text of ["who still owes money", "which items staff should count", "orders on their way"]) assert.equal(kept(text), text);
});

test("asked again: the same need after an answer that was not whole, or nearly the same words", () => {
  const before = (question: string, n: Need) => [{ question, need: n }];
  assert.equal(askedAgain("no, the profit", need("money", "not_answered"), before("profit?", need("money", "partly"))), true);
  assert.equal(askedAgain("what is running out now", need("what_to_buy", "answered"), before("what is running out", need("what_to_buy", "answered"))), true);
  assert.equal(askedAgain("only the ones at zero", need("what_to_buy", "answered"), before("what is running out", need("what_to_buy", "answered"))), false);
  assert.equal(askedAgain("the tiles", need("item", "answered"), before("do we have it", need("item", "partly", "unclear"))), false);
});

test("profit is locked and debts are not imported, also when Plumb forgets to say so", () => {
  const profit = readNeed("money | not_answered | - | -", [], null, false, "profit this month?");
  assert.deepEqual([profit.need, profit.reason, profit.missing], ["money", "locked", "cost prices"]);
  assert.deepEqual([readNeed(null, [], null, false, "Siapa yang belum bayar?").reason], ["not_imported"]);
  assert.equal(readNeed("money | not_answered | - | -", [], null, false, "revenue in 2031?").reason, null);
  assert.equal(readNeed("sales | not_answered | old_data | -", [], null, false, "sales of our best customers today").reason, "old_data");
  const again = (q: string, line: string | null = "other | not_answered | - | -") => readNeed(line, [], null, false, q, profit);
  assert.deepEqual([again("that's not what I asked").need, again("bukan itu yang saya tanya", null).reason], ["money", "locked"]);
  assert.equal(again("that is not what I asked", "money | not_answered | - | -").reason, "locked");
  for (const q of ["thanks", "hello", "never mind", "thanks, that's all for today", "can you make a poster?", "What was revenue last month?"]) assert.equal(again(q).reason, null, q);
  for (const q of ["Untung ada kamu, stok cermin berapa?", "a customer needs 10 mirrors"]) assert.equal(readNeed("other | not_answered | - | -", [], null, false, q, profit).reason, null, q);
  assert.equal(readNeed("other | not_answered | - | -", [], null, false, "hm?", { ...profit, result: "answered", reason: null }).need, "other");
});
