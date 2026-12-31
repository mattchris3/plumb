// The auditor: a second model call that reads one answer against what the tools returned and says
// whether every claim in it is supported. It sees the question, the tool results and the answer, and
// nothing else. It reports; it never rewrites an answer or changes how Plumb works.
//
// The auditor is an AI too and can be wrong. `npm run review` shows how often it agrees with the
// answers people have marked right or wrong by hand; that rate is how far to trust it.
import { askForJson, type Ai } from "./ai.js";

export interface Audit {
  verdict: "supported" | "not supported" | "cannot tell";
  problems: { sentence: string; why: string }[];
  tokens_in: number;
  tokens_out: number;
  model: string;
}

const SYSTEM = `You audit one answer that an assistant gave a shop owner about the shop's stock and sales. You are given the owner's question, everything the assistant's tools returned, and the answer. Decide whether every factual claim in the answer is supported by the tool results.

Check each claim about the shop: item names, quantities and their units, counts, dates, statuses, selling speeds, and words that state a proportion or a ranking ("most", "half", "a few", "the biggest", "all"). A claim is supported only if the tool results show it. A count or sum the assistant worked out itself is supported only if you can reproduce it exactly from the tool results. A claim about a whole group is not supported when the tool returned only part of that group.

Do not judge style, length, tone, or the closing question. Do not use your own knowledge of retail. The following are standing definitions the assistant is allowed to state without a tool result:
- Today's date is the one on the evidence line that starts with today. It is not the day of any figure. The line that starts with dates gives the day of the stock list (data_date) and the last day with sales (sales_through).
- "order now" means the item runs out before a reorder placed today could arrive; "order soon" means inside the warning line; "out of stock" means nothing left; "check first" means no sale for a long time, so find out why before reordering.
- Sales after the sales_through date are not entered yet, so real stock may be lower.
- Plumb sees goods received, not orders placed.
- Profit, margin and stock value are locked because Plumb does not keep cost prices. Revenue is locked only while the tools report the PPN basis as unknown.
- Purchase figures are goods received and carry no prices; the data cannot say which supplier is best.
- When show_list returned a total above 0, that list is on the owner's screen under the answer, so the answer may say it is shown below.
- A suggested order (suggested_order) covers the delivery time and the order_covers_days after it, minus what is in stock. An order already on its way is not counted. A quantity marked at_least is a minimum. Plumb cannot place orders.
- Plumb holds no photographs of products.
- What the owner says in their own message about what they decided, did or counted. That covers only their words: every other figure still needs a tool result.
- A statement that a tool refused the caller's role, or that the data cannot answer something.

Verdict "supported": every claim checks out. "not supported": at least one claim is wrong or has nothing behind it; list each one. "cannot tell": the tool results are missing or too incomplete to judge.
For each problem, copy the sentence or line from the answer exactly as written, and say in one short plain sentence what the tool results show instead.

The answer may be in Indonesian while the tool results are in English. A faithful translation is supported: "pesan sekarang" is "order now", "segera pesan" is "order soon", "stok habis" is "out of stock", "cek dulu" is "check first", "per minggu" is "a week". In Indonesian a dot separates thousands and a comma decimals, so 1.234 is 1234.`;

const SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["supported", "not supported", "cannot tell"] },
    problems: {
      type: "array",
      items: {
        type: "object",
        properties: { sentence: { type: "string" }, why: { type: "string" } },
        required: ["sentence", "why"],
        additionalProperties: false,
      },
    },
  },
  required: ["verdict", "problems"],
  additionalProperties: false,
};

const squash = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

/** Keep only problems that quote the answer. An auditor that objects to words the answer never said
 *  is itself making something up, and a verdict with no real quote behind it is not a verdict. */
export function checkAudit(answer: string, verdict: Audit["verdict"], problems: Audit["problems"]): Pick<Audit, "verdict" | "problems"> {
  const said = squash(answer);
  const real = problems.filter((p) => p.sentence.trim() && said.includes(squash(p.sentence)));
  if (verdict === "not supported" && real.length === 0) return { verdict: "cannot tell", problems: [] };
  if (verdict === "supported") return { verdict, problems: [] };
  return { verdict, problems: real };
}

export async function auditAnswer(ai: Ai, question: string, evidence: string[], answer: string, language: "en" | "id" = "en"): Promise<Audit> {
  const { said, usage } = await askForJson<{ verdict?: Audit["verdict"]; problems?: Audit["problems"] }>(ai, ai.auditModel, {
    system: SYSTEM,
    content: `The owner asked:\n${question}\n\nWhat the tools returned in this conversation (each line: tool, input, result):\n` +
             `${evidence.join("\n") || "(no tool was called)"}\n\nThe answer to audit:\n${answer}${language === "id" ? "\n\nWrite each \"why\" in Indonesian." : ""}`,
    schema: SCHEMA, maxTokens: 8000,
  });
  if (!said) return { verdict: "cannot tell", problems: [], ...usage };
  // DeepSeek does not guarantee the shape, so anything that does not fit counts as no verdict
  const verdict = said.verdict === "supported" || said.verdict === "not supported" ? said.verdict : "cannot tell";
  const problems = Array.isArray(said.problems) ? said.problems.filter((p) => typeof p?.sentence === "string" && typeof p?.why === "string") : [];
  return { ...checkAudit(answer, verdict, problems), ...usage };
}
