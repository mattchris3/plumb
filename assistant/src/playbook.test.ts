import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { wordChange, wordOf, applied, decide, fingerprint, linesOf, partFile, PLAYBOOK, problem, readChanges, readPlaybook, undone, verdict, type Change, type Result } from "./playbook.js";

const FILE = "<!-- note\n two lines -->\nTop:\n- one\n- two\n\nEnd:\n- three\n";
const change = (c: Partial<Change>): Change => ({ id: "x", part: "talking", was: null, line: "- new", why: "", aim: { questions: ["q"], most_words: 30 }, ...c });

test("the note at the top never reaches the AI", () => { assert.equal(linesOf(FILE), "Top:\n- one\n- two\n\nEnd:\n- three"); });

test("a change is one line, in its place, and comes out again exactly", () => {
  for (const c of [change({}), change({ after: "- one" }), change({ was: "- two", line: "- 2" })]) {
    const made = applied(c, FILE);
    assert.notEqual(made, FILE);
    assert.equal(applied(undone(c), made), FILE);
  }
  assert.equal(applied(change({ after: "- one" }), FILE), FILE.replace("- one\n", "- one\n- new\n"));
});

test("what may not stand in the playbook is refused", () => {
  const no = (c: Partial<Change>, names: string[] = []) => assert.ok(problem(change(c), FILE, names), JSON.stringify(c));
  no({ line: null }); no({ line: "new" }); no({ line: "- a\n- b" }); no({ line: "- a >> tool | b" }); no({ line: "- <!-- x" }); no({ line: "- one" });
  no({ was: "- gone" }); no({ after: "- gone" }); no({ line: "- x".padEnd(600, "x") }); no({ part: "tests" as never }); no({ id: "../x" }); no({ aim: { questions: [] } });
  no({ line: "- Say Oak panel 12 first" }, ["Oak Panel 12"]); no({ line: "- Say oak-panel  12 first" }, ["Oak Panel 12"]);
  no({ was: "Top:", line: null }); no({ line: ["- x"] as never });
  assert.equal(problem(change({ line: "- Keep it flat" }), FILE, ["Toko A", "Flat"]), null);
  assert.equal(problem(change({ was: "- two", line: null }), FILE), null);
});

test("only a good test of exactly this change makes it ready", () => {
  const book = { talking: "a", nextQuestions: "b" }, c = change({});
  const aim = { id: "q", question: "", before: "", after: "", wrong: [], met_before: false, met_after: true, words_before: 60, words_after: 20 };
  const good = { print: fingerprint(c, book), broke: [], questions: 70, aim: [aim] } as unknown as Result;
  assert.equal(verdict(c, null, book), "untested");
  assert.equal(verdict(c, good, book), "ready");
  assert.equal(verdict(change({ line: "- other" }), good, book), "old");
  assert.equal(verdict(c, good, { ...book, talking: "edited" }), "old");
  assert.equal(verdict(c, { ...good, broke: [{ id: "q", question: "", before: "", after: "", wrong: ["x"] }] }, book), "broke");
  assert.equal(verdict(c, { ...good, aim: [{ ...aim, met_after: false }] }, book), "no_help");
  assert.equal(verdict(c, { ...good, aim: [{ ...aim, met_before: true }] }, book), "no_help");
});

test("yes writes the line, back takes it out, and the file is as before", () => {
  const folder = mkdtempSync(join(tmpdir(), "playbook-"));
  cpSync(PLAYBOOK, folder, { recursive: true });
  const before = readFileSync(join(folder, "talking.md"), "utf8"), lines = linesOf(before).split("\n");
  for (const c of [change({ after: lines[2] }), change({ was: lines[2], line: null }), change({ was: lines[3], line: "- shorter" })]) {
    decide(c, "yes", folder);
    assert.notEqual(readPlaybook(folder).talking, linesOf(before));
    const kept = readChanges(null, folder).find((x) => x.id === "x")!;
    assert.equal(kept.decided, "yes");
    decide(kept, "back", folder);
    assert.equal(readFileSync(join(folder, "talking.md"), "utf8"), before);
  }
});

test("every change that waits in the repository can stand in the playbook", () => {
  for (const c of readChanges()) if (!c.decided) assert.equal(problem(c, partFile(c.part)), null, c.id);
});

test("a word for a column is one plain word and one meaning, and never names the shop or an item", () => {
  const file = "<!-- note -->\n- Bandrol = price\n", word = (line: string | null, more: Partial<Change> = {}, names: string[] = []) => problem(change({ part: "columnWords", line, aim: { questions: [] }, ...more }), file, names);
  assert.equal(word("- Eceran = price"), null);
  assert.equal(word("- Ukuran Kem. = unit"), null);
  for (const line of ["- Klp = nonsense", "- Klp", "- Klp = price = cost", "- 0812 = price", "- Klp 12 = price", "- a b c d e = price", "- Klp = constructor", "- <b> = price", "- bandrol = cost", "- BANDROL = price", "- x = price", "- Bandrol. = category", "- CV Sinar = category", "- Gudang Depok = category", "- Klp = stock_day", "- Klp = cost", "- Relasi = supplier", "- Byk = quantity"]) assert.ok(word(line), line);
  assert.ok(word("- Oakline = price", {}, ["Toko A", "Oakline"]));
  assert.ok(word("- Toko A = category", {}, ["Toko A"]));
  assert.ok(word("- Harga ABC = price", {}, ["Toko A", "PT ABC"]));
  assert.ok(word("- Maju Mundur = category", {}, ["Toko Maju Mundur"]));
  assert.ok(word("- Oakline = category", {}, ["Toko A", "Oakline Premium"]));
  assert.equal(word("- Bandrol = category", { was: "- Bandrol = price" }), null);
  const added = applied(change({ part: "columnWords", line: "- Klp = category" }), file);
  assert.equal(added, file + "- Klp = category\n");
  assert.equal(applied(undone(change({ part: "columnWords", line: "- Klp = category" })), added), file);
});

test("a word already waiting, turned down or in use is not suggested again", () => {
  const made = wordChange("Klp.", "category", "Toko A", [])!;
  assert.deepEqual(wordOf(made.line), { word: "Klp.", means: "category" });
  assert.equal(wordChange("klp", "category", "Toko A", [{ ...made, decided: "no" }]), null);
  assert.equal(wordChange("Klp", "category", "Toko A", [made]), null);
  const mended = wordChange("Klp", "unit", "Toko A", [made])!;
  assert.equal(mended.id, made.id); assert.equal(mended.line, "- Klp = unit");
  assert.notEqual(wordChange("Klp", "unit", "Toko A", [{ ...made, decided: "no" }])!.id, "");
  assert.equal(wordChange("Klp", "opening", "Toko A", []), null);
  assert.match(made.id, /^word-klp-[a-z0-9]+$/);
});

test("a tried word stays tried when another word goes in, and never reaches the AI", () => {
  const c = change({ part: "columnWords", line: "- Klp = category", aim: { questions: [] } });
  assert.equal(fingerprint(c, { talking: "a", nextQuestions: "b" }), fingerprint(c, { talking: "x", nextQuestions: "y" }));
  assert.deepEqual(Object.keys(readPlaybook()).sort(), ["nextQuestions", "talking"]);
});
