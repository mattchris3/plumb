// What a question was really about, and whether the owner got it. One row per answer in plumb.needs, so a person can
// see each week which needs come up most and which Plumb cannot meet yet.
//
// Plumb states it itself on a last line that is taken off before the owner sees the answer, so it costs no extra call.
// That line is a claim like any other: a word that is not on these lists is dropped, and code decides where it can.
import type { ToolCall } from "./checks.js";

export const NEEDS: Record<string, string> = {
  start_of_day: "what needs attention, or where to start",
  item: "one item: is it there, how many, what does it cost, what else could be offered",
  what_to_buy: "what runs out, what to order and how many, when it was last bought, what is on its way from suppliers",
  sales: "how sales are going: best sellers, busiest category, what rises or falls, pieces sold in a period",
  slow_stock: "what does not sell, and what to do with it",
  records: "whether the records, the stock list and the shelf agree; what to count; what was changed by hand",
  money: "revenue, profit, margin, or money held in stock",
  suppliers: "who the shop buys from",
  customers: "who buys, who still owes money, even though Plumb holds none of that",
  plumb: "Plumb itself: what it can do, up to which day its stock or sales figures go, how something works",
  other: "none of these",
};
export const RESULTS = ["answered", "partly", "not_answered"] as const;
export const REASONS: Record<string, string> = {
  old_data: "the files do not reach that day yet",
  locked: "it needs figures kept out on purpose or not confirmed yet, such as cost prices",
  not_imported: "Plumb does not hold that kind of data, such as customer debts or orders on their way",
  not_built: "the data is there, but no tool works it out",
  not_allowed: "this person's role may not see it",
  unclear: "the question could mean several things, so you asked back",
};
export const ASKED_HOW = ["typed", "suggestion", "next"] as const;
export type AskedHow = (typeof ASKED_HOW)[number];

export interface Need {
  need: string;
  result: (typeof RESULTS)[number];
  reason: string | null;
  missing: string | null;      // a few words on what was asked for and not given, for the person who builds the next thing
  by: "plumb" | "code";        // who named the need: Plumb's own line, or code from the tools that were called
}

const list = (words: Record<string, string>) => Object.entries(words).map(([k, v]) => `${k} (${v})`).join("; ");
export const NEED_RULES = `What the question was about:
- Every answer ends with one more line, after the >> questions. It matters most when you could not answer, so never leave it out. The owner never sees it. Exactly this form, starting with the word need: >> need | the need | the result | the reason | what was missing | what they told you
- The need is what the owner is trying to do, not the word they used. One of: ${list(NEEDS)}.
- The result: answered (they got what they asked for), partly (they got something close, or only some of it), or not_answered. Judge it strictly: revenue given for a question about profit is not_answered.
- The reason, only when the result is not "answered", otherwise "-". One of: ${list(REASONS)}.
- What was missing: at most eight English words, such as "sales split by staff member", otherwise "-". Never a person's name, a phone number or a figure.
- What they told you: decision or correction, then the item code a tool gave, when their message was one of those two (see above). Otherwise "-". Decide this for every message, however short, and in every language.
- Always in English, whatever language the answer is in. Three examples: >> need | sales | partly | not_built | sales split by staff member | -
  and: >> need | item | answered | - | - | -
  and, after "already ordered that": >> need | what_to_buy | answered | - | - | decision 200101`;

// Models dress a line up: bold, a bullet, backticks, or on the end of a sentence. All of those are still the need line.
// Without the >> mark it only counts when a known need follows, so that an ordinary table or sentence is left alone.
const MARK = /[\s`*_]*>>[\s`*_]*need\b[\s`*_]*[|:](.*)$/i;
const BARE = new RegExp(`^\\s*(?:[-*+]|\\d+[.)])?[\\s\`*_>]*need\\b[\\s\`*_]*\\|(\\s*(?:${Object.keys(NEEDS).join("|")})\\s*\\|.*)$`, "i");

// The word "need" left out: ">> customers | not_answered | ...". A tool can be called suppliers too, so this only counts
// when one of the parts is exactly a result, which no question to tap ever is.
const NAMELESS = new RegExp(`^[\\s\`*_-]*>>[\\s\`*_]*(${Object.keys(NEEDS).join("|")})\\s*\\|(?:[^|]*\\|)?\\s*((?:${RESULTS.join("|")})\\s*(?:\\|.*)?)$`, "i");

/** The need line, wherever the model put it. Returns the text without it. The owner must never see it. */
export function splitNeed(raw: string): { text: string; line: string | null } {
  let line: string | null = null;
  const kept = raw.replace(/\r/g, "").split("\n").flatMap((l) => {
    const bare = NAMELESS.exec(l);
    if (bare) { line = `${bare[1]}|${bare[2]}`; return []; }
    const found = MARK.exec(l) ?? BARE.exec(l);
    if (!found) return [l];
    line = found[1];
    const before = l.slice(0, found.index).replace(/^\s*(?:[-*+>]|\d+[.)])\s*$/, "");   // a bullet left with nothing after it
    return before.trim() ? [before] : [];
  });
  const text = kept.join("\n");
  return { text: line === null ? text : text.replace(/```\w*\n\s*```/g, ""), line };   // the fence it stood in
}

/** The need each tool serves. The last one called says most: earlier ones often only look a name up. */
const SERVES: Record<string, string> = {
  todays_suggestions: "start_of_day", find_items: "item", prices: "item", running_out: "what_to_buy", order_advice: "what_to_buy", reorder_history: "what_to_buy",
  not_selling: "slow_stock", selling_trend: "sales", sales_over_time: "sales", top_sellers: "sales", category_sales: "sales", revenue_over_time: "money",
  suppliers: "suppliers", stock_check: "records", shop_overview: "plumb",
};
const SHOWS: Record<string, string> = {
  running_out: "what_to_buy", not_selling: "slow_stock", selling_more: "sales", selling_less: "sales", top_sellers: "sales", items: "item", prices: "item",
};
const serves = (c: ToolCall) => c.tool === "show_list" ? SHOWS[String((c.input as { list?: unknown } | null)?.list)] : SERVES[c.tool];
const word = (text: string | undefined) => (text ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_").replace(/[^a-z_]/g, "").replace(/^_+|_+$/g, "");
/** The result as the model wrote it, or null when it cannot be read. */
function readResult(text: string | undefined): Need["result"] | null {
  const said = word(text);
  return /^(part|sebagian)/.test(said) ? "partly" : /^(not|no$|un|tidak|belum)/.test(said) ? "not_answered" : /^(fully_)?answered/.test(said) ? "answered" : null;
}
// People, addresses and amounts do not belong here. A bare name cannot be recognised; a title before one can. When
// one of these is there, the whole note goes: half an address is still an address.
const PRIVATE = /\d|@|\b(pak|bapak|bpk|bp|bu|ibu|mas|mbak|mba|koh|ko|cik|ci|om|tante|haji|hajah|hj|dr|drs|sdr|sdri|mr|mrs|ms)\b[.\-\s]*\p{L}|\bh\.\s*\p{L}|\b(jalan|jl|gang|gg|rt|rw|street|juta|ribu|rupiah|rp|million|thousand)\b/iu;
const short = (text: string) => { const t = text.replace(/[`*]/g, "").replace(/\s+/g, " ").trim(); return PRIVATE.test(t) || !/\p{L}/u.test(t) ? null : t.slice(0, 80); };

// Only for a question no tool was called for, when Plumb did not say what it was about: often the ones it cannot meet.
const ASKED: [string, RegExp][] = [
  ["customers", /\b(owes?|owing|debts?|unpaid|customers?|hutang|utang|piutang|pelanggan|belum (bayar|lunas))\b/i],
  ["money", /\b(profits?|margins?|untung|keuntungan|laba|rugi|modal)\b/i],
  ["what_to_buy", /\b(on (its|their|the) way|in transit|on order|deliver(y|ies)|arrives?|dalam perjalanan|kapan (datang|sampai|tiba))\b/i],
];
const asksFor = (question: string) => ASKED.find(([, words]) => words.test(question))?.[0] ?? null;

// What is missing is no matter of opinion for these two: profit needs cost prices, and Plumb holds no customers.
const LACKS: [string, RegExp, string, string][] = [
  ["money", /\b(profits?|margins?|keuntungan|laba|untung(?= (saya|kami|kita|bulan|minggu|hari|tahun|berapa)\b)|(?<=berapa )untung(?:nya)?)\b/i, "locked", "cost prices"],
  ["customers", /\b(owes?|owing|debts?|unpaid|hutang|utang|piutang|belum (bayar|lunas))\b/i, "not_imported", "customer debts"],
];
const SAME_AGAIN = /\bnot what i (?:asked|meant|want|wanted)\b|\bbukan (?:itu|begitu)\b/i;

/** before: what the question before this one was about. knows: an earlier answer in this conversation gave figures, so this one may be whole without a new look-up. */
export function readNeed(line: string | null, calls: ToolCall[], stopped: string | null, knows = false, question = "", before: Need | null = null): Need {
  let [need, result, reason, missing] = (line ?? "").split("|");
  const named = Object.hasOwn(NEEDS, word(need)) ? word(need) : null;
  const served = calls.map(serves).filter(Boolean).at(-1);
  const got = calls.some((c) => c.outcome === "ok"), refused = calls.some((c) => c.outcome === "refused");
  const read = readResult(result);
  // A line that is there but cannot be read is never taken for a whole answer: that would hide what the review looks for.
  let said: Need["result"] = read ?? (line !== null ? "partly" : got ? "answered" : "not_answered");
  let why = Object.keys(REASONS).find((r) => word(reason).startsWith(r)) ?? null;
  // Plumb can call an answer less than whole, but it cannot call one whole when nothing was ever looked up.
  if (stopped) { said = "not_answered"; why = null; }
  else if (refused && !got) { said = "not_answered"; why = "not_allowed"; }
  else if (said === "answered" && !got && !knows && named !== "plumb" && named !== "other") said = "not_answered";
  const vagueNeed = named === null || named === "other", about = asksFor(question);
  // "That's not what I asked", after a question Plumb could not meet, is still that question.
  if (!stopped && said === "not_answered" && !why && !calls.length) {
    const lacks = LACKS.find(([kind, words]) => words.test(question) && (vagueNeed || named === kind));
    if (lacks) { why = lacks[2]; if (!short(missing ?? "")) missing = lacks[3]; }
    else if (SAME_AGAIN.test(question) && before && (vagueNeed || named === before.need) && before.result !== "answered" && before.reason) return { ...before, by: "code" };
  }
  const whole = said === "answered";
  // Some tools leave no doubt about the need, whatever Plumb called it: what runs out, what to order, what sells best, how far the figures go.
  const last = calls.filter((c) => c.outcome === "ok").at(-1)?.tool ?? "";
  const sure = named === "item" && (last === "running_out" || calls.some((c) => c.tool === "order_advice" && c.outcome === "ok")) ? "what_to_buy"
    : named === "item" && (last === "top_sellers" || last === "category_sales") ? "sales"
    : got && calls.every((c) => c.tool === "shop_overview") && (vagueNeed || named === "records") ? "plumb"
    : vagueNeed && !calls.length ? about : null;
  return { need: sure ?? named ?? served ?? "other", result: said, reason: whole ? null : why, missing: whole ? null : short(missing ?? ""), by: named && read && !sure ? "plumb" : "code" };
}
/** Did an earlier answer in this conversation give the owner figures? */
export const givenBefore = (before: { need: Need }[]) => before.some((b) => b.need.result !== "not_answered" && b.need.need !== "plumb" && b.need.need !== "other");

const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
/** Did the owner have to ask again? The same need, right after an answer that was not whole, or in nearly the same words.
 *  It is a clue for the review, not proof: narrowing a list down is not asking again. */
export function askedAgain(question: string, need: Need, before: { question: string; need: Need }[]): boolean {
  const last = before.at(-1);
  if (last && last.need.need === need.need && last.need.result !== "answered" && last.need.reason !== "unclear") return true;
  const now = words(question);
  return now.size > 0 && before.some((b) => {
    const then = words(b.question), both = [...now].filter((w) => then.has(w)).length;
    return b.need.need === need.need && both / Math.max(now.size, then.size) >= 0.7;
  });
}
