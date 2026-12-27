// The checks that run on every answer Ask Plumb gives, with no person involved. They do not say an
// answer is wrong. They say which answers a person should read first.
//
// evals/run.py traces numbers the same way, so a live answer and a test answer are judged alike.

export const WORD_LIMIT = 120;

export interface ToolCall {
  tool: string;
  input: unknown;
  outcome: "ok" | "refused" | "failed";
}

/** Lower case, with no separators inside numbers: 1,234 and 1.234 become 1234. */
function plain(text: string): string {
  return text.toLowerCase().replace(/(?<=\d)[.,](?=\d{3}\b)/g, "");
}

/** Every number in a text, as plain digits: 1,641 -> 1641, 2026-12-05 -> 2026, 12, 5. */
export function numbersIn(text: string): Set<string> {
  return new Set((plain(text).match(/\d+/g) ?? []).map((n) => String(BigInt(n))));
}

/** Numbers in the answer that are in none of the sources. The model may have counted or subtracted
 *  correctly, so these are not errors; they are the numbers nothing vouches for. */
export function untracedNumbers(answer: string, sources: string[]): string[] {
  const known = new Set<string>();
  for (const source of sources) for (const n of numbersIn(source)) known.add(n);
  const figures = answer.replace(/^\s*\d{1,2}[.)]\s+/gm, "");     // the 1. 2. 3. of a list is not a figure
  return [...numbersIn(figures)].filter((n) => !known.has(n)).sort((a, b) => Number(a) - Number(b));
}

/** What to tell the reviewer about one answer. An empty list means the checks found nothing. */
export function flagsFor(answer: string, calls: ToolCall[], untraced: string[], stopped: string | null): string[] {
  const flags: string[] = [];
  if (stopped) flags.push(stopped);
  if (untraced.length) flags.push("number not from a tool");
  if (calls.some((c) => c.outcome === "failed")) flags.push("a tool failed");
  if (!stopped && calls.length === 0) flags.push("answered without a tool");
  if (answer.split(/\s+/).filter(Boolean).length > WORD_LIMIT) flags.push(`over ${WORD_LIMIT} words`);
  return flags;
}
