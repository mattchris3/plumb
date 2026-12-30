// The parts of Plumb that may be adjusted for every shop: how it talks, and which next questions it offers. They are plain
// lines in assistant/playbook, sent to the AI as they stand. A change is one line added, replaced or taken out. It waits in
// assistant/playbook/changes, is tried on every test question with and without it (evals/compare.py), and goes into the
// file only when a person says yes on the Accuracy page. Everything else in Plumb is closed to this.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const PLAYBOOK = join(HERE, "..", "playbook");
/** Where Plumb's own suggestions wait. They hold a shop's real questions, so git ignores the folder and only that shop's page shows them. */
export const OWN = join(HERE, "..", "..", "evals", "private", "changes");
const REPORTS = join(HERE, "..", "..", "evals", "reports");
/** The adjustable parts. This list is not adjustable. */
export const TALK = { talking: "talking.md", nextQuestions: "next-questions.md" } as const;      // these go to the AI
export const PARTS = { ...TALK, columnWords: "column-words.md" } as const;                       // this one is read by layout_learner.py
export type Part = keyof typeof PARTS;
export type TalkPart = keyof typeof TALK;
export type Playbook = Record<TalkPart, string>;
/** What a word can stand for (WORD_MEANS in layout_learner.py). */
export const COLUMN_MEANINGS = ["category", "unit", "price", "stock_qty"];
const WORD = /^- (\p{L}{2,}(?:(?:\.? |[./-])\p{L}+){0,2}\.?) = ([a-z_]+)$/u;
export const wordOf = (line: string | null) => { const m = WORD.exec(line ?? ""); return m && COLUMN_MEANINGS.includes(m[2]!) ? { word: m[1]!, means: m[2]! } : null; };

/** The lines the AI gets: the file without the note at its top. */
export const linesOf = (file: string) => file.replace(/\r/g, "").replace(/^\s*<!--[^]*?-->\n?/, "").trim();
/** Read fresh for every question, so an approved change counts from the next one. PLUMB_PLAYBOOK: another folder, for trying a change out. */
export function readPlaybook(folder = process.env.PLUMB_PLAYBOOK || PLAYBOOK): Playbook {
  return Object.fromEntries(Object.entries(TALK).map(([part, file]) => {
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
  shop?: string; miss?: string; times?: number;      // suggested by Plumb (notice.ts): from which shop, for what, how often it had come up
  decided?: "yes" | "no" | "back"; decided_at?: string;      // who decided is in the audit log, not in this public file
}
/** What the change is for, in a form code can measure: on these test questions, answers of at most so many words,
 *  or a next question that holds one of these words ("why|kenapa"). Without it, "nothing broke" would pass for "better". */
export interface Aim {
  questions: string[]; most_words?: number; offers?: string;
  answered?: boolean;                                              // the owner got what they asked for, after a look-up (needs.ts)
  ask?: { id: string; question: string; first: string[]; role: string }[];       // real questions of one shop: only in a suggestion, which git ignores
}
export interface Try { question: string; before: string; after: string; wrong: string[] }
export interface Result {
  id: string; shop: string; at: string; model: string | null; print: string;      // print: which change on which text was tried
  questions: number; before: number; after: number; broke: (Try & { id: string })[]; fixed: (Try & { id: string })[];
  words: { before: number; after: number };                // average length of an answer
  loose: { before: number; after: number };                // numbers no tool returned, over all answers
  aim: (Try & { id: string; met_before: boolean; met_after: boolean; words_before: number; words_after: number })[]; skipped: string[];
}

/** Why a change may not stand in the playbook, or null. names: the shop's own name first, then its item names and codes, which never belong in a file for every shop. */
export function problem(change: Change, file: string, names: string[] = []): string | null {
  if (!/^[a-z0-9-]{1,60}$/.test(change.id ?? "") || !Object.hasOwn(PARTS, change.part)) return "It is not a change to an adjustable part.";
  const { was, line, after, aim } = change, words = (x: unknown) => x === null || x === undefined || typeof x === "string";
  if (![was, line, after, change.why].every(words)) return "Its file is not written the right way.";
  const column = change.part === "columnWords";
  if (!column && (!Array.isArray(aim?.questions) || !aim.questions.length && !aim.ask?.length || !aim.most_words && !aim.offers && !aim.answered)) return "It does not say how to measure that it helps.";
  if (!was && !line || was === line) return "It changes nothing.";
  if (line && (!/^- \S/.test(line) || /[\r\n]/.test(line) || line.length > 500)) return "It has to be one line that starts with a dash.";
  if (line && /[\p{C}\p{Zl}\p{Zp}]|[^\S ]/u.test(line)) return "It holds characters nobody can see.";
  if (line && /[<>\uFF1C\uFF1E]/.test(line)) return "It touches the forms that the code reads.";
  const flat = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim(), text = ` ${flat(line ?? "")} `;
  // A short plain word, such as "Flat", names no item for sure. The shop's own name, first in the list, always counts.
  const theirs = names.map(flat).filter((n, i) => n.length > 1 && (i === 0 || n.length > 4 || n.length > 3 && /\d/.test(n)));
  if (theirs.some((n) => text.includes(` ${n} `))) return "It names something from this shop, and this file is for every shop.";
  const said = text.trim().split(" ");
  for (const a of aim?.ask ?? []) {
    const asked = ` ${flat(a.question)} `;
    if (said.some((_, i) => i + 4 <= said.length && asked.includes(` ${said.slice(i, i + 4).join(" ")} `)) || asked.trim().includes(" ") && text.includes(asked)) return "It repeats a real question, and this file is public.";
  }
  const all = linesOf(file).split("\n");
  if (column) {
    const now = wordOf(line), same = (l: string) => !!now && bare(wordOf(l)?.word ?? "") === bare(now.word);
    if (line && !now) return "It has to be one short word or name and what it means.";
    // any word it shares with the shop, an item or a supplier: this file is public
    const parts = (s: string) => flat(s).split(" ").filter((w) => w.length > 1), mine = new Set(parts(now?.word ?? ""));
    if (FIRM.test(now?.word ?? "") || mine.size && names.some((n) => parts(n).some((w) => mine.has(w)))) return "It may name a shop, an item or a supplier, and this file is public.";
    if (was ? all.filter((l) => l === was).length !== 1 : false) return "The line it changes is no longer there.";
    return line && all.some((l) => l !== was && same(l)) ? "That word is already there." : null;
  }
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
/** The same word for layout_learner.py: capitals, spaces and a point at the end do not count. */
const bare = (word: string) => word.toLowerCase().replace(/\s+/g, " ").replace(/[^\p{L}\p{N}]+$/u, "").trim();
const FIRM = /\b(cv|pt|ud|tb|toko|gudang|cabang|warung|kios|apotek|butik|grosir|bengkel|koperasi|store|shop|branch)\b/i;
const ROOT = join(HERE, "..", "..");
const AROUND = [join(HERE, "plumb.ts"), join(ROOT, "evals", "questions.yaml")];
// A word only counts whole, so another word that went in since does not make its test old. The program that uses it does.
const AROUND_WORDS = [join(ROOT, "layout_learner.py"), join(ROOT, "plumb_engine.py"), join(ROOT, "folder_sorter.py"), join(ROOT, "evals", "columns.py"), join(ROOT, "evals", "compare.py"), join(ROOT, "demo", "make_new_shops.py")];
export const fingerprint = (change: Change, book: Playbook) =>
  createHash("sha256").update(JSON.stringify([change.part, change.was, change.line, change.after ?? null, change.aim, ...(change.part === "columnWords" ? [] : [book.talking, book.nextQuestions]), ...(change.part === "columnWords" ? AROUND_WORDS : AROUND).map((f) => readFileSync(f, "utf8"))])).digest("hex").slice(0, 16);

const fileOf = (change: Change, folder: string, own: string) => join(change.shop ? own : join(folder, "changes"), `${change.id}.json`);
export function partFile(part: Part, folder = PLAYBOOK) {
  try { return readFileSync(join(folder, PARTS[part]), "utf8"); }
  catch (error) { if (part === "columnWords" && (error as NodeJS.ErrnoException).code === "ENOENT") return ""; throw error; }      // no words yet
}
/** The changes for every shop, and with a shop those Plumb suggested from its questions. Never another shop's. */
export function readChanges(shop: string | null = null, folder = PLAYBOOK, own = OWN): Change[] {
  return [...changesIn(join(folder, "changes")).filter((c) => !c.shop), ...(shop ? changesIn(own).filter((c) => c.shop === shop) : [])];
}
function changesIn(from: string): Change[] {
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
  if (!result?.questions) return "untested";
  if (result.print !== fingerprint(change, book)) return "old";
  if (result.broke.length) return "broke";
  // It has to gain something, lose nothing it had, and work on at least two in three of the questions it is for.
  const met = result.aim.filter((a) => a.met_after).length;
  return result.aim.some((a) => a.met_after && !a.met_before) && !result.aim.some((a) => a.met_before && !a.met_after) && met * 3 >= result.aim.length * 2 ? "ready" : "no_help";
}

const put = (path: string, text: string) => { writeFileSync(`${path}.new`, text); renameSync(`${path}.new`, path); };      // never half a file
/** Put the person's answer in place. Yes writes the line into the playbook, back takes it out again; the commit stays theirs. */
export function decide(change: Change, answer: "yes" | "no" | "back", folder = PLAYBOOK, own = OWN) {
  const file = partFile(change.part, folder), all = file.replace(/\r/g, "").split("\n");
  if (answer === "yes" && change.was && !change.line) change = { ...change, after: all[all.indexOf(change.was) - 1] || undefined };
  if (answer !== "no") put(join(folder, PARTS[change.part]), applied(answer === "yes" ? change : undone(change), file));
  put(fileOf(change, folder, own), JSON.stringify({ ...change, decided: answer, decided_at: new Date().toISOString() }, null, 2) + "\n");
}
/** Keep a suggestion of Plumb's own until a person has tested and decided it. */
export function keep(change: Change, own = OWN) { mkdirSync(own, { recursive: true }); put(fileOf(change, PLAYBOOK, own), JSON.stringify(change, null, 2) + "\n"); }
/** A word for a column that a person confirmed in this shop's files, waiting to be tried and approved for every shop. Null
 *  when there is nothing new in it. A person who changes their mind while it waits changes the waiting word. */
export function wordChange(word: string, means: string, shop: string, seen: Change[]): Change | null {
  const line = `- ${word.trim()} = ${means}`, found = wordOf(line);
  const same = (l: string | null) => { const w = wordOf(l); return !!w && !!found && bare(w.word) === bare(found.word) && w; };
  if (!found || linesOf(partFile("columnWords")).split("\n").some(same)) return null;
  const before = seen.filter((c) => c.part === "columnWords" && same(c.line)), waiting = before.find((c) => !c.decided && c.shop === shop);
  if (before.some((c) => wordOf(c.line)!.means === means && (c.decided || c === waiting))) return null;
  if (waiting) return { ...waiting, line };
  const id = `word-${found.word.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "x"}-${Date.now().toString(36)}`;
  return { id, part: "columnWords", was: null, line, why: "", shop, aim: { questions: [] } };
}
