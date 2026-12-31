// Ask Plumb from the command line.
//
//   npm run ask                                   a conversation: Plumb remembers what was said
//   npm run ask -- "What is about to run out?"    one question, one answer
//   npm run ask -- --shop "toko contoh" --role staff "Does my stock add up?"
//
// The answering, checking and saving live in plumb.ts, shared with the web app.
import "./env.js";
import { createInterface } from "node:readline/promises";
import { aiError, plumbAi, type Ai } from "./ai.js";
import type { Role, Session } from "./tools.js";
import { pool } from "./db.js";
import { answer, checkAndSave, judge, newConversation, type Conversation } from "./plumb.js";

function args(): { session: Session; question: string; first: string[] } {
  const rest = process.argv.slice(2);
  const take = (flag: string, fallback: string) => {
    const at = rest.indexOf(flag);
    if (at === -1) return fallback;
    const [, value] = rest.splice(at, 2);
    return value ?? fallback;
  };
  const shop = take("--shop", process.env.PLUMB_SHOP ?? "toko contoh");
  const role = take("--role", "owner") as Role;
  const actor = take("--as", process.env.USER ?? "someone");
  // --first "an earlier question", as many times as needed: asked in the same session before the question itself.
  // The tests use it to check follow-up questions such as "and how fast does it sell?".
  const first: string[] = [];
  while (rest.includes("--first")) first.push(take("--first", ""));
  const question = rest.join(" ").trim();
  if (role !== "owner" && role !== "staff") throw new Error("--role must be owner or staff");
  return { session: { shop, role, actor }, question, first: first.filter(Boolean) };
}

/** Answer one question, print it with what happened behind it, and return the saved answer's number. */
async function reply(ai: Ai, session: Session, talk: Conversation, question: string, earlier = false): Promise<number | null> {
  const a = await answer(ai, session, talk, question);
  a.calls.forEach((call, i) => {
    console.error(`  [tool] ${call.tool} ${JSON.stringify(call.input)}${call.outcome === "ok" ? "" : ` (${call.outcome})`}`);
    if (process.env.PLUMB_SHOW_RESULTS) console.error(`  [result] ${a.results[i]}`);   // the evals use this to trace every number
  });
  if (a.dates && process.env.PLUMB_SHOW_RESULTS) console.error(`  [result] dates ${JSON.stringify(a.dates)}`);   // given with every question
  if (a.word) console.error(`  [word] ${a.word.said} | ${a.word.item} | ${a.word.item_name}`);   // the app asks the owner; here it is only shown
  if (a.wordRefused) console.error(`  [word refused] ${a.wordRefused}`);
  for (const s of a.slips) console.error(`  [slip] ${ai.provider} called ${s}, which is no tool, and was told so`);
  if (a.stopped) console.error(`  [stopped] ${a.stopped}`);   // declined or cut off: what is printed is no answer
  if (a.asWritten) console.error(`  [as written] ${a.asWritten.replace(/\s+/g, " ")}`);   // code put something right in the text
  if (earlier) console.error(`  [earlier answer] ${a.text.replace(/\s+/g, " ")}`);   // only the last answer is the output
  else console.log(a.text);
  for (const n of a.next) console.error(`  [next] ${n.tool} | ${n.question}`);
  for (const d of a.dropped) console.error(`  [next dropped] ${d.why}: ${d.question}`);
  if (process.env.PLUMB_SHOW_RESULTS) console.error(`  [need] ${a.need.need} | ${a.need.result} | ${a.need.reason ?? "-"} | ${a.need.missing ?? "-"}${a.again ? " | asked again" : ""}`);
  if (a.told) console.error(`  [told] ${a.told.kind} | ${a.told.item ?? "-"} | ${a.told.item_name ?? "-"}`);
  console.error(`  [usage] ${a.tokens.input} tokens in (${a.tokens.cached} from cache), ${a.tokens.output} out, model ${ai.model}`);

  const checked = await checkAndSave(ai, session, talk, a);
  if (checked.audit) {
    console.error(`  [audit] ${checked.audit.verdict}, ${checked.audit.tokens_in} tokens in, ${checked.audit.tokens_out} out`);
    for (const p of checked.audit.problems) console.error(`  [audit] "${p.sentence}": ${p.why}`);
  }
  if (checked.saved) console.error(`  [saved as a need] ${checked.saved === "part" ? "the part Plumb could not answer" : "the question"}`);
  if (checked.notSaved) console.error(`  [not saved] ${checked.notSaved}. Run python3 db/make_reader.py once to set this up.`);
  else if (checked.id !== null) console.error(`  [saved] answer ${checked.id}${checked.flags.length ? `, to look at: ${checked.flags.join("; ")}` : ""}`);
  return checked.id;
}

/** The owner's own call on an answer: "/wrong the plinth is not a wall panel" or "/right". */
async function mark(session: Session, id: number | null, line: string) {
  const [word = "", ...rest] = line.slice(1).split(/\s+/);
  const verdict = word.toLowerCase();
  if (verdict !== "right" && verdict !== "wrong") return console.log("Type /wrong and what was wrong, or /right.");
  if (id === null) return console.log("There is no saved answer to mark yet.");
  await judge(session, id, verdict, rest.join(" ") || null);
  console.log(verdict === "wrong" ? `Marked answer ${id} as wrong. It will be in the next review.` : `Marked answer ${id} as right.`);
}

let ai: Ai | null = null;

async function main() {
  const { session, question, first } = args();
  const using = ai = plumbAi();
  const talk = newConversation();

  // A question on the command line gets one answer. With no question, it is a conversation:
  // Plumb remembers what was said until you leave.
  if (question) {
    for (const before of first) {
      console.error(`  [earlier question] ${before}`);
      await reply(using, session, talk, before, true);
      console.error("  [next question]");
    }
    await reply(using, session, talk, question);
    return;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  console.log(`Ask Plumb about ${session.shop}. If an answer is wrong, type /wrong and why. Press Enter on an empty line to leave.`);
  let last: number | null = null;
  for (;;) {
    const line = (await rl.question("\nYou: ").catch(() => "")).trim();
    if (!line) break;
    console.log("");
    if (line.startsWith("/")) await mark(session, last, line);
    else last = await reply(using, session, talk, line);
  }
  rl.close();
}

main()
  .catch((error) => {
    console.error(aiError(ai, error));
    process.exitCode = 1;
  })
  .finally(() => pool.end());
