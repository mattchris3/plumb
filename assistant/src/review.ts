// Read what people really asked Ask Plumb, decide which answers were wrong, and turn those into tests.
//
//   npm run review -- --shop "toko contoh"                    answers waiting for a look, and the totals
//   npm run review -- --shop "toko contoh" --all              every saved answer
//   npm run review -- --shop "toko contoh" wrong 12 "it listed a plinth as a wall panel"
//   npm run review -- --shop "toko contoh" right 12 13
//   npm run review -- --shop "toko contoh" test 12            add the question to evals/private/<shop>.yaml
//
// An answer waits for a look when an automatic check flagged it or someone marked it wrong, until a
// person marks it right or turns it into a test. Nothing here changes how Plumb answers. A person reads,
// decides, and changes the prompt, a tool or a view; the tests then show whether the change helped.
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { commandLine, ownerPool } from "./ownerdb.js";

interface AnswerRow {
  id: string; at: Date; actor: string; role: string; turn: number; question: string; answer: string;
  tool_calls: { tool: string; input: unknown; outcome: string }[]; flags: string[]; untraced: string[];
  verdict: string | null; note: string | null; eval_id: string | null;
  audit: { verdict: string; problems: { sentence: string; why: string }[] } | null;
}

const PRIVATE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "evals", "private");
const WAITING = "eval_id is null and verdict is distinct from 'right' and (verdict = 'wrong' or cardinality(flags) > 0) and forgotten_at is null";

async function show(pool: pg.Pool, shop: string, all: boolean) {
  const { rows: [t] } = await pool.query(
    `select count(*)::int as answers, count(*) filter (where cardinality(flags) > 0)::int as flagged,
            count(*) filter (where verdict = 'wrong')::int as wrong, count(*) filter (where verdict = 'right')::int as "right",
            count(*) filter (where eval_id is not null)::int as tests, count(*) filter (where ${WAITING})::int as waiting
     from plumb.answers where shop = $1`, [shop]);
  const { rows: flags } = await pool.query<{ flag: string; n: number }>(
    `select flag, count(*)::int as n from plumb.answers, unnest(flags) as flag where shop = $1 group by 1 order by 2 desc`, [shop]);
  const { rows } = await pool.query<AnswerRow>(
    `select id, at, actor, role, turn, question, answer, tool_calls, flags, untraced, verdict, note, eval_id, audit
     from plumb.answers where shop = $1 and forgotten_at is null ${all ? "" : `and ${WAITING}`} order by id`, [shop]);

  console.log(`${shop}: ${t.answers} answers saved. The checks flagged ${t.flagged}, people marked ${t.wrong} wrong and ${t.right} right, ` +
              `${t.tests} became tests. ${t.waiting} waiting for a look.`);
  // The auditor's own test: on answers a person has judged, did it reach the same verdict?
  const { rows: [a] } = await pool.query(
    `select count(*)::int as judged,
            count(*) filter (where (verdict = 'right') = (audit->>'verdict' = 'supported'))::int as agreed,
            count(*) filter (where verdict = 'wrong' and audit->>'verdict' = 'supported')::int as missed,
            count(*) filter (where verdict = 'right' and audit->>'verdict' <> 'supported')::int as false_alarms
     from plumb.answers where shop = $1 and verdict is not null and audit is not null`, [shop]);
  if (a.judged) console.log(`The auditor agreed with people on ${a.agreed} of the ${a.judged} answers both have judged. ` +
                            `It passed ${a.missed} that a person marked wrong and objected to ${a.false_alarms} that a person marked right.`);
  if (flags.length) console.log("What the checks flagged: " + flags.map((f) => `${f.flag} (${f.n})`).join(", ") + ".");
  for (const r of rows) {
    const state = r.eval_id ? `test ${r.eval_id}` : r.verdict ? `marked ${r.verdict}` : "not looked at";
    console.log(`\n#${r.id}  ${r.at.toISOString().slice(0, 10)}  ${r.actor} (${r.role})${r.turn > 1 ? `, follow-up ${r.turn} in a conversation` : ""}  [${state}]`);
    console.log(`   Asked: ${r.question}`);
    console.log(`   Tools: ${r.tool_calls.map((c) => `${c.tool} ${JSON.stringify(c.input)}${c.outcome === "ok" ? "" : ` (${c.outcome})`}`).join("; ") || "none"}`);
    if (r.flags.length) console.log(`   Checks: ${r.flags.join("; ")}${r.untraced.length ? ` (${r.untraced.join(", ")})` : ""}`);
    for (const p of r.audit?.problems ?? []) console.log(`   Auditor: "${p.sentence}" ${p.why}`);
    if (r.note) console.log(`   Note: ${r.note}`);
    console.log("   Answer: " + r.answer.split("\n").join("\n           "));
  }
}

/** Add each question to the shop's private test file, with the correct answer left for a person to write. */
async function makeTests(pool: pg.Pool, shop: string, ids: number[]) {
  const { rows } = await pool.query<AnswerRow>(
    `select id, at, actor, role, turn, question, answer, tool_calls, flags, untraced, verdict, note, eval_id, audit
     from plumb.answers where shop = $1 and id = any($2::bigint[]) and forgotten_at is null order by id`, [shop, ids]);
  const file = join(PRIVATE, `${shop.replace(/\s+/g, "-")}.yaml`);
  mkdirSync(PRIVATE, { recursive: true });
  if (!existsSync(file)) {
    appendFileSync(file, `# Real questions asked at ${shop}, turned into tests. Git ignores this folder.\n` +
      "# Same fields as evals/questions.yaml. A question with an empty sql is skipped until someone writes the\n" +
      "# query that returns its correct answer.\n");
  }
  for (const r of rows) {
    if (r.eval_id) { console.log(`#${r.id} is already test ${r.eval_id}.`); continue; }
    const evalId = `real-${r.id}`;
    const comment = (label: string, text: string) => text.split("\n").map((l, i) => `  # ${i ? "   " : label}${l}`).join("\n");
    appendFileSync(file, [
      "",
      `- id: ${evalId}`,
      `  question: ${JSON.stringify(r.question)}`,
      `  role: ${r.role}`,
      comment("Asked ", `${r.at.toISOString().slice(0, 10)} by ${r.actor}.${r.verdict ? ` Marked ${r.verdict}.` : ""}${r.note ? ` ${r.note}` : ""}`),
      ...(r.turn > 1 ? ["  # This was a follow-up in a conversation. Rewrite the question so it makes sense on its own."] : []),
      comment("Plumb called: ", r.tool_calls.map((c) => `${c.tool} ${JSON.stringify(c.input)}`).join("; ") || "no tool"),
      ...(r.flags.length ? [comment("Checks: ", r.flags.join("; ") + (r.untraced.length ? ` (${r.untraced.join(", ")})` : ""))] : []),
      ...(r.audit?.problems ?? []).map((p) => comment("Auditor: ", `"${p.sentence}" ${p.why}`)),
      "  # Write the query that returns the correct answer, one value per row, then choose the check.",
      "  sql:",
      "  check: all",
      "",
    ].join("\n"));
    await pool.query("update plumb.answers set eval_id = $3 where shop = $1 and id = $2", [shop, r.id, evalId]);
    console.log(`#${r.id} added as ${evalId}.`);
  }
  const missing = ids.filter((n) => !rows.some((r) => Number(r.id) === n));
  if (missing.length) console.log(`No answer numbered ${missing.join(", ")} for ${shop}.`);
  console.log(`Now open ${file} and write the correct answer for each new question.`);
}

async function main() {
  const { options, words, has } = commandLine(["--shop", "--as"]);
  const shop = options["--shop"] ?? process.env.PLUMB_SHOP ?? "toko contoh";
  const actor = options["--as"] ?? process.env.USER ?? "someone";
  const [action, ...rest] = words;
  const pool = ownerPool();
  try {
    if (!action) return await show(pool, shop, has("--all"));
    const ids = rest.filter((w) => /^\d+$/.test(w)).map(Number);
    const note = rest.filter((w) => !/^\d+$/.test(w)).join(" ") || null;
    if (!["right", "wrong", "test"].includes(action) || ids.length === 0) {
      throw new Error('Say right, wrong or test, and which answers, for example: npm run review -- wrong 12 "why"');
    }
    if (action === "test") return await makeTests(pool, shop, ids);
    for (const id of ids) {
      const { rows } = await pool.query<{ ok: boolean }>("select plumb.judge_answer($1, $2, $3, 'owner', $4, $5) as ok", [id, shop, actor, action, note]);
      console.log(rows[0]?.ok ? `#${id} marked ${action}.` : `No answer numbered ${id} for ${shop}.`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((error) => { console.error((error as Error).message); process.exitCode = 1; });
