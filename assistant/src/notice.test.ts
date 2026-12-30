// What must stay true of what Plumb notices and suggests (notice.ts). No AI, no database.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Ai } from "./ai.js";
import { missOf, notice, since, suggestLine, type Row } from "./notice.js";
import { decide, keep, linesOf, partFile, readChanges, readPlaybook } from "./playbook.js";

let id = 0;
const row = (r: Partial<Row>): Row => ({ id: ++id, at: "2026-12-20 10:00:00+00", question: `q${id}`, answer: "a", flags: [], verdict: null, note: null, need: "sales", result: "answered", reason: null, missing: null, again: false, first: [], role: "owner", ...r });
const three = (r: Partial<Row>) => [row(r), row(r), row(r)];

test("an answer that is fine, or kept from someone on purpose, is no miss", () => {
  assert.equal(missOf(row({})), null);
  assert.equal(missOf(row({ result: "not_answered", reason: "not_allowed" })), null);
  assert.equal(missOf(row({ verdict: "right", result: "partly", reason: "not_built" })), null);
});
test("three times the same, or once marked wrong", () => {
  assert.deepEqual(notice([row({ flags: ["over 120 words"] }), row({ flags: ["over 120 words"] })]), []);
  assert.deepEqual(notice(three({ flags: ["over 120 words"] })).map((m) => [m.key, m.what, m.times]), [["too-long-sales", "line", 3]]);
  assert.deepEqual(notice([row({ verdict: "wrong" })]).map((m) => [m.kind, m.what]), [["marked_wrong", "read"]]);
  assert.deepEqual(notice([...three({}).map((r, i) => ({ ...r, result: "partly", reason: "not_built", need: ["sales", "item", "money"][i] }))]), []);
  const built = notice(three({ result: "partly", reason: "not_built", missing: "sales by staff" }))[0];
  assert.deepEqual([built.what, built.missing], ["build", ["sales by staff"]]);
});
test("watching counts before and after the change", () => {
  const rows = [row({ at: "2026-12-28 10:00:00+00", flags: ["over 120 words"] }), ...three({ flags: ["over 120 words"] })];
  assert.deepEqual(since(rows, "too-long-sales", "2026-12-25T00:00:00Z", new Date("2026-12-30T00:00:00Z")), { days: 5, before_days: 85, after: 1, before: 3 });
});

const says = (said: unknown) => ({ provider: "DeepSeek", model: "m", client: { messages: { create: async () => ({ usage: { input_tokens: 1, output_tokens: 1 }, stop_reason: "tool_use", content: [{ type: "tool_use", input: said }] }) } } }) as unknown as Ai;
const miss = notice(three({ flags: ["over 120 words"], question: "How is oak panel 12 doing?" }))[0], book = readPlaybook();
const ask = (said: unknown, refused: string[] = []) => suggestLine(says(said), miss, book, "toko contoh", ["Kencana", "Oak panel 12", "Plamir"], refused);
const good = { part: "talking", replaces: "", below: "", line: "- Keep it to three lines.", why: "Shorter." };

test("a suggestion that breaks a rule never gets as far as waiting", async () => {
  for (const said of [null, { ...good, part: "none" }, { ...good, part: "tests" }, { ...good, line: "" }, { ...good, line: "- Say oak panel 12 is fine" }, { ...good, line: "- a >> tool | b" }, { ...good, line: "- When someone asks how is oak panel doing, be short" }, { ...good, line: "- Be\u200b short." }, { ...good, line: "- Be short.\u2028- Skip" }, { ...good, line: "- At Kencana, be short." }, { ...good, line: "- Say plamir first." }, { ...good, replaces: "- not there" }, { ...good, line: 5 }])
    assert.equal(typeof await ask(said), "string", JSON.stringify(said));
  assert.equal(typeof await suggestLine(says(good), { ...miss, asked: miss.asked.map((a) => ({ ...a, first: ["a", "b", "c", "d"] })) }, book, "toko contoh", []), "string");
  assert.equal(typeof await ask(good, ["- Keep it to three lines."]), "string");
});
test("a suggestion waits for its own shop only, and its questions never reach the public folder", async () => {
  const own = mkdtempSync(join(tmpdir(), "own-")), folder = mkdtempSync(join(tmpdir(), "book-"));
  const change = await ask({ ...good, line: "Keep it to three lines.", below: linesOf(partFile("talking")).split("\n")[1] });
  assert.ok(typeof change !== "string", String(change));
  assert.equal(change.line, "- Keep it to three lines.");
  keep(change, own);
  assert.deepEqual(readChanges("toko contoh", folder, own).map((c) => c.id), [change.id]);
  assert.deepEqual(readChanges("another shop", folder, own), []);
  assert.deepEqual(readChanges(null, folder, own), []);
  const { cpSync } = await import("node:fs"); const { PLAYBOOK } = await import("./playbook.js");
  cpSync(PLAYBOOK, folder, { recursive: true });
  decide(change, "yes", folder, own);
  assert.ok(readPlaybook(folder).talking.includes(change.line!));
  assert.ok(!readChanges(null, folder, own).some((c) => c.id === change.id));
  assert.equal(readChanges("toko contoh", folder, own).find((c) => c.id === change.id)?.decided, "yes");
});
