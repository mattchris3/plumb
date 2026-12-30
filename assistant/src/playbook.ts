// The parts of Plumb that may be adjusted for every shop: how it talks, and which next questions it offers. They are plain
// lines in assistant/playbook, sent to the AI as they stand. A change is one line added, replaced or taken out. It waits in
// assistant/playbook/changes, is tried on every test question with and without it (evals/compare.py), and goes into the
// file only when a person says yes on the Accuracy page. Everything else in Plumb is closed to this.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const PLAYBOOK = join(HERE, "..", "playbook");
const REPORTS = join(HERE, "..", "..", "evals", "reports");
/** The adjustable parts. This list is not adjustable. */
export const PARTS = { talking: "talking.md", nextQuestions: "next-questions.md" } as const;
export type Part = keyof typeof PARTS;
export type Playbook = Record<Part, string>;

/** The lines the AI gets: the file without the note at its top. */
export const linesOf = (file: string) => file.replace(/\r/g, "").replace(/^\s*<!--[^]*?-->\n?/, "").trim();
/** Read fresh for every question, so an approved change counts from the next one. PLUMB_PLAYBOOK: another folder, for trying a change out. */
export function readPlaybook(folder = process.env.PLUMB_PLAYBOOK || PLAYBOOK): Playbook {
  return Object.fromEntries(Object.entries(PARTS).map(([part, file]) => {
    const text = linesOf(readFileSync(join(folder, file), "utf8"));
    if (!text) throw new Error(`assistant/playbook/${file} is empty. Bring it back with: git checkout assistant/playbook/${file}`);
    return [part, text];
  })) as Playbook;
}

export interface Change {
  id: string; part: Part;
  was: string | null;      // the line it replaces or takes out; null adds one at the end
  line: string | null;     // the new line; null takes the old one out
  after?: string;          // a new line goes below this one; without it, at the end
  why: string;
  aim: Aim;
  decided?: "yes" | "no" | "back"; decided_at?: string;      // who decided is in the audit log, not in this public file
}
/** What the change is for, in a form code can measure: on these test questions, answers of at most so many words,
 *  or a next question that holds one of these words ("why|kenapa"). Without it, "nothing broke" would pass for "better". */
export interface Aim { questions: string[]; most_words?: number; offers?: string }
export interface Try { question: string; before: string; after: string; wrong: string[] }
export interface Result {
  id: string; shop: string; at: string; model: string | null; print: string;      // print: which change on which text was tried
  questions: number; before: number; after: number; broke: (Try & { id: string })[]; fixed: (Try & { id: string })[];
  words: { before: number; after: number };                // average length of an answer
  loose: { before: number; after: number };                // numbers no tool returned, over all answers
  aim: (Try & { id: string; met_before: boolean; met_after: boolean; words_before: number; words_after: number })[]; skipped: string[];
}

/** Why a change may not stand in the playbook, or null. names: the shop's own item names and codes, which never belong in a file for every shop. */
export function problem(change: Change, file: string, names: string[] = []): string | null {
  if (!/^[a-z0-9-]{1,60}$/.test(change.id ?? "") || !Object.hasOwn(PARTS, change.part)) return "It is not a change to an adjustable part.";
  const { was, line, after, aim } = change, words = (x: unknown) => x === null || x === undefined || typeof x === "string";
  if (![was, line, after, change.why].every(words)) return "Its file is not written the right way.";
  if (!Array.isArray(aim?.questions) || !aim.questions.length || !aim.most_words && !aim.offers) return "It does not say how to measure that it helps.";
  if (!was && !line || was === line) return "It changes nothing.";
  if (line && (!/^- \S/.test(line) || /[\r\n]/.test(line) || line.length > 500)) return "It has to be one line that starts with a dash.";
  if (line && /[<>\uFF1C\uFF1E]/.test(line)) return "It touches the forms that the code reads.";
  const flat = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim(), text = ` ${flat(line ?? "")} `;
  const theirs = names.map(flat).filter((n) => /[\s\d]/.test(n) && n.length > 3);      // one plain word, such as "Flat", names no item for sure
  if (theirs.some((n) => text.includes(` ${n} `))) return "It names something from this shop, and this file is for every shop.";
  const all = linesOf(file).split("\n");
  if (was && !was.startsWith("- ")) return "Only a line with a dash can be changed. The others are headings.";
  if (was && !line && all[0] === was) return "The first line cannot be taken out, only replaced.";
  if (was && all.filter((l) => l === was).length !== 1) return "The line it changes is no longer there.";
  if (!was && after && all.filter((l) => l === after).length !== 1) return "The line it goes below is no longer there.";
  if (line && all.includes(line)) return "That line is already there.";
  if (was && !line && all.filter((l) => l.startsWith("- ")).length < 2) return "It would leave nothing.";
  return null;
}
/** The file with the change in it. */
export function applied(change: Change, file: string): string {
  const { was, line, after } = change, lines = file.replace(/\r/g, "").trimEnd().split("\n");
  if (was) return lines.flatMap((l) => l === was ? line ? [line] : [] : [l]).join("\n") + "\n";
  return (after ? lines.flatMap((l) => l === after ? [l, line!] : [l]) : [...lines, line!]).join("\n") + "\n";
}
/** The change that undoes this one. A line that was taken out goes back below the line it stood under. */
export const undone = (change: Change): Change => ({ ...change, was: change.line, line: change.was });
/** What was tried: this change on this text, with the rest of the AI's rules and the test questions as they were.
 *  Anything edited since makes the test old. */
const AROUND = [join(HERE, "plumb.ts"), join(HERE, "..", "..", "evals", "questions.yaml")];
export const fingerprint = (change: Change, book: Playbook) =>
  createHash("sha256").update(JSON.stringify([change.part, change.was, change.line, change.after ?? null, change.aim, book.talking, book.nextQuestions, ...AROUND.map((f) => readFileSync(f, "utf8"))])).digest("hex").slice(0, 16);

const fileOf = (id: string, folder = PLAYBOOK) => join(folder, "changes", `${id}.json`);
export const partFile = (part: Part, folder = PLAYBOOK) => readFileSync(join(folder, PARTS[part]), "utf8");
export function readChanges(folder = PLAYBOOK): Change[] {
  const from = join(folder, "changes");
  if (!existsSync(from)) return [];
  return readdirSync(from).filter((n) => /^[a-z0-9-]{1,60}\.json$/.test(n)).sort().flatMap((n) => {
    try { const c = JSON.parse(readFileSync(join(from, n), "utf8")) as Change; return c && c.id === n.slice(0, -5) && Object.hasOwn(PARTS, c.part) ? [c] : []; } catch { return []; }
  });
}
export const resultFile = (id: string, shop: string) => join(REPORTS, `change-${id}-${shop.replace(/[^a-zA-Z0-9]+/g, "-")}.json`);
export function readResult(id: string, shop: string): Result | null {
  try { const r = JSON.parse(readFileSync(resultFile(id, shop), "utf8")) as Result; return r.id === id && r.shop === shop ? r : null; } catch { return null; }
}

/** May this change go in now? It needs a test of exactly this, in which no question that was right came out wrong. */
export function verdict(change: Change, result: Result | null, book: Playbook): "untested" | "old" | "broke" | "no_help" | "ready" {
  if (!result) return "untested";
  if (result.print !== fingerprint(change, book)) return "old";
  if (result.broke.length) return "broke";
  return result.aim.length && result.aim.every((a) => a.met_after) && result.aim.some((a) => !a.met_before) ? "ready" : "no_help";
}

const put = (path: string, text: string) => { writeFileSync(`${path}.new`, text); renameSync(`${path}.new`, path); };      // never half a file
/** Put the person's answer in place. Yes writes the line into the playbook, back takes it out again; the commit stays theirs. */
export function decide(change: Change, answer: "yes" | "no" | "back", folder = PLAYBOOK) {
  const file = partFile(change.part, folder), all = file.replace(/\r/g, "").split("\n");
  if (answer === "yes" && change.was && !change.line) change = { ...change, after: all[all.indexOf(change.was) - 1] || undefined };
  if (answer !== "no") put(join(folder, PARTS[change.part]), applied(answer === "yes" ? change : undone(change), file));
  put(fileOf(change.id, folder), JSON.stringify({ ...change, decided: answer, decided_at: new Date().toISOString() }, null, 2) + "\n");
}
