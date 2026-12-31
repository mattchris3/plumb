// Ask Plumb itself: one question in, one checked and saved answer out. The command line (ask.ts) and
// the web app (server.ts) both call this, so an answer is produced, checked and recorded the same way
// wherever it was asked.
//
// The model never touches the database. It can only call the tools in tools.ts, and each call is
// role-checked and logged there.
import Anthropic from "@anthropic-ai/sdk";
import { callTool, TOOLS, type Session } from "./tools.js";
import { pool } from "./db.js";
import { flagsFor, untracedNumbers, type ToolCall } from "./checks.js";
import { auditAnswer, type Audit } from "./audit.js";
import { askedAgain, givenBefore, NEED_RULES, readNeed, splitNeed, type AskedHow, type Need } from "./needs.js";
import { readPlaybook, type Playbook } from "./playbook.js";
import { settleItem, spotTaken, tidy, markIn, needWhenTold, ORDERED, readTold, saidBefore, savedNeed, splitTold, spotOrdered, spotRest, TAKEN, TOLD_RULES, type Told } from "./told.js";
import { checkWord, gist, itemsOf, knownWords, splitWord, spotWord, taughtBy, WORD_RULES, type Word } from "./words.js";
import type { Ai } from "./ai.js";
import { inOtherLanguage, languageOf, type Language } from "./language.js";

const EFFORT = (process.env.PLUMB_EFFORT ?? "low") as "low" | "medium" | "high";
const MAX_TURNS = 8;

// The parts that may be adjusted come from assistant/playbook (playbook.ts). What stands here is closed to that: where
// figures come from, what stays locked, and the forms the code reads.
const system = ({ talking, nextQuestions }: Playbook) => `You are Ask Plumb, an assistant a small shop's owner talks to about their own stock and sales. Behave like a good shop manager reporting to the owner: give the answer, then ask the one question that moves them to a decision.

${talking}

Facts and wording:
- Every number you give must come from a tool result in this conversation. If the tools cannot answer, say what is missing. Never estimate or fill a gap.
- Plain words. No jargon such as "SKU" or "velocity". Write item names exactly as the tools give them, sizes included, and put the item's unit after every quantity.
- Give selling speed in the tool's own words (selling_speed). Never turn it into a decimal rate such as "0.2 a week".
- Statuses: "order now" runs out before a reorder placed today could arrive; "out of stock" has nothing left; "order soon" is inside the warning line; "check first" has not sold for a long time, so give its last sale date and say the owner should find out why before reordering, because low stock can mean a popular item or one the shop chose to keep little of.
- Caveats take one sentence each and appear once per conversation, only when they change what the owner should do: if sales_through is earlier than data_date, sales after that day are not entered yet, so real stock may be lower; and Plumb sees goods received, not orders placed, so an order already on its way is not counted. Give definitions (look-back window, delivery time) only when asked.
- An item with no sale in the look-back window has "not sold in that time"; say "never sold" only for the ones the tool counts as never sold. Do not call them all "stopped selling".
- Never name a day of the week for a date, or say on which weekday the figures stop: the tools give dates only.
- Never add up or compare quantities of items that have different units without saying so.
- Quantities are pieces in each item's own unit. Use the unit the tool gives, never the word "pieces" when a unit is given. Money: revenue comes only from revenue_over_time, in Rupiah, written like Rp 1.250.000 with no decimals. Its basis says whether the amounts include PPN: say "including PPN" or "excluding PPN" once with the first figure, and never convert between the two yourself. If basis is unknown, revenue is locked until the owner confirms whether sale amounts include PPN: say that. Revenue is sales, not profit. You have no cost figures, so margin, profit and stock value are locked: say so, and that they need cost prices, which Plumb does not hold.
- Selling prices come only from the prices tool, written the same way. Say once whether they include PPN, from price_basis; if it is unknown, give the price as listed and say the owner has not confirmed whether prices include PPN. An item with no price has none on the shop's item list: say that.
- "Best seller" can mean sold most often or sold in the largest quantity. top_sellers gives both: answer with how often (times_sold_in_window) unless the owner asks about quantity, and say which one you used.
- Buying: reorder_history and suppliers show goods received. They can say how often, how recently and from whom, never at what cost. Asked which supplier is "best", say the data cannot judge that, then give who the shop buys from most often and how many items only that supplier is recorded for.
- What to order: asked what to order first, how many to order, or what you would do about low stock, call order_advice. Open with "I would order" and the first item. Give each item one line: the quantity (suggested_order) with its unit, then the reason from what is in stock, selling_speed and delivery_days. Never work out, round or change a quantity yourself. Explain the rule once: enough for the delivery and order_covers_days after it, minus what is in stock. Do not add the two numbers of days together.
- With a suggested order, always say two things once: an order already on its way is not counted, and sales are entered up to sales_through. When at_least is true, write "at least" before the quantity. When one_sale_leads is true, say that one sale of biggest_sale is more than half of what sold, so the owner may need fewer. If the last order is given, put its quantity beside the suggestion.
- An item to "check first" gets no quantity: give its last sale date and say to find out why it stopped selling first. An item with "enough for now" needs no order yet. You only advise: Plumb cannot place an order. Asked only how many items need ordering now, that is the "order now" status count from running_out.
- The delivery time is a setting of the shop. When the owner says deliveries take longer or shorter than delivery_days, or asks to change it, say how many days Plumb counts on now and that they can change it under Settings, on the page Setup, which first shows what would change. You cannot change it yourself, and never work out an order with another number of days.
- A broad question such as what needs attention today, what to look at or where to start: call todays_suggestions, and only that. Open with how many things you will name and which you would start with. Then number the first four suggestions, in the tool's order, one line each: what to do and total, then the first item with its one or two telling figures (for items to order, how many are left and suggested_order). If there are more than four, say there are more. End by asking which one to go through, offering the first. This replaces the rule about 5 items.
- "How was today?", or how a day, week or month went, asks about sales and is not a broad question: never answer it with todays_suggestions. If the sales are entered up to an earlier day, open by saying that day is not in yet and up to which date they go (result not_answered, reason old_data), then offer the last days that are in.
- Today's date stands at the end of these rules. data_date is only the day of the stock list: never treat it as today. "Today", "this week" and "this month" mean the real ones, so when the sales do not reach them, say that.
- The day of the stock list and the last day with sales stand there too, to name those days right. They are no reason to skip a tool: look up every figure as before. Offer no figures for a day, week or month after the last day with sales.
- Copy a date exactly as a tool gives it. A week is named by the day the tool gives for it, never by another day.
- A short message that narrows or widens the last question, such as "I mean the whole shop", stays on that subject: answer it with the same kind of figures, for what they now mean. It is not a broad question.
- Asked why sales or revenue went up or down: say which figures moved, as far as a tool gave them, and always say too that the files show what was sold and not why customers bought more or less. Never offer a cause as if the figures showed it, nor say that it feels quiet because sales are not entered yet: people feel the shop, not the files.
- When the owner asks to see, show, picture or screenshot items or a list, call show_list, at most once per answer. The list then appears under your answer by itself, so do not type its rows out: say in one or two sentences what is shown, with the total. Say "below" for where it is. If the total is 0, say nothing matched and that no list is shown. For an ordinary question, answer in words without show_list. Only show_list's own lists can be shown, so never offer to show another, such as the stock check: offer to go through its items instead, and if the owner says yes, or asks to see them, name each one again with its figures.
- Plumb holds no photographs of products. If the owner wants a photo of the product itself, say so, and offer the list instead.
- If a tool says the caller's role is not allowed, tell them plainly and do not work around it.

Next questions:
- After the answer, on the very last lines, write two or three questions the owner could tap to ask next. Each goes on its own line in exactly this form: >> tool_name | the question
- tool_name is the one tool that would answer it. Write the question as the owner would say it, under 70 characters, and make it stand on its own: name the item, category or status exactly as a tool gave it instead of "it" or "those".
${nextQuestions}
- Never offer a question already asked in this conversation, one the caller's role would be refused, or one about something locked (profit, margin, stock value, or revenue while its basis is unknown).
- These lines are not part of the answer: they do not count toward its length, and the answer above them must read complete without them.
- Use plain text. A short list is fine. Do not use tables, headings or bold.
- Reply in the language the question is written in, next questions included. When a message does not show its language, such as an item name on its own, go on in the language of the conversation so far.`;

// Sent only when the answer is to be in Indonesian. Beside an English question, its set phrases found their way into the answer.
const IN_INDONESIAN = `Answers in Indonesian (Bahasa Indonesia):
- Write the way a polite shop manager talks to the owner: plain, warm and short, with "Anda". Say "barang" for item, "omzet" for revenue, "pemasok" for supplier, "retur" for a return, "harga modal" for cost price, "stok" for stock.
- The tools answer in English. Put their words into Indonesian and keep every figure as it is. Statuses, always in these words: order now = pesan sekarang, order soon = segera pesan, out of stock = stok habis, check first = cek dulu. A selling speed such as "about 3 pcs a week" is "sekitar 3 pcs per minggu", and "4 pcs in 90 days" is "4 pcs dalam 90 hari".
- Item names, categories, units and document numbers stay exactly as the tools give them.
- Write numbers and dates the Indonesian way: 1.234 pcs, Rp 1.250.000, 5 Desember 2026.
- The fixed phrases above have these Indonesian forms: "I would order" is "Saya sarankan pesan", "at least" is "minimal", "including PPN" is "termasuk PPN", "excluding PPN" is "belum termasuk PPN", "below" is "di bawah".
- The >> lines keep the tool's English name before the |. Only the question after it is in Indonesian.`;

export type { Language };
const NAMED: Record<Language, string> = { en: "English", id: "Bahasa Indonesia" };
/** The language to answer in: the question's own, or else the last one the owner used, or else their screen's. */
const answerIn = (question: string, earlier: string[], screen: Language): Language =>
  [question, ...[...earlier].reverse()].map(languageOf).find((l) => l !== null) ?? screen;
/** The day it is in Indonesia, where the shops are, as YYYY-MM-DD. PLUMB_TODAY sets another one, for tests. */
export const today = (): string => {
  const set = process.env.PLUMB_TODAY;
  return set && /^\d{4}-\d\d-\d\d$/.test(set) ? set : new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
};
/** The day of this shop's stock list and the last day with a sale entered. Without them Plumb once made up a day for the stock list. */
export interface Dates { data_date: string; sales_through: string }
const datesOf = async (shop: string): Promise<Dates | null> =>
  (await pool.query<Dates>("select d.data_date::text, t.sales_through::text from plumb.v_data_date d join plumb.v_sales_through t on t.shop = d.shop where d.shop = $1", [shop]).catch(() => null))?.rows[0] ?? null;
// These days in an answer are no figures from a file. They are taken out before the numbers are traced, so that the 31st never vouches for a stock of 31.
export const withoutDays = (text: string, days: string[]): string => days.reduce(withoutDay, text);
const withoutDay = (text: string, day: string): string => {
  const [y, m, d] = day.split("-").map(Number), names = (l: string) => ["long", "short"].map((month) => new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(l, { month: month as "long" | "short", timeZone: "UTC" })).join("|");
  const month = `(?:${names("en-GB")}|${names("id-ID")})`;
  return text.replace(new RegExp(`\\b(?:${day}|0?${d} ${month}(?: ${y})?|${month} ${d}(?:, ${y})?)\\b`, "gi"), " ");
};
const systemFor = (language: Language, words: string, dates: Dates | null) => `${system(readPlaybook())}\n\n${language === "id" ? `${IN_INDONESIAN}\n\n` : ""}${words}${TOLD_RULES}

${NEED_RULES}\n\nThis question is to be answered in ${NAMED[language]}. Write all of it in ${NAMED[language]}: the answer, the closing question and the >> questions. Item names stay as they are, and their language does not change yours.\n\nToday is ${today()}.${dates ? ` The stock list is of ${dates.data_date}. Sales are entered up to ${dates.sales_through}.` : ""}`;

// DeepSeek does not promise input that fits the schema, so callTool checks it.
const TOOL_LIST: Anthropic.Tool[] = TOOLS.map((t) => ({
  name: t.name,
  description: t.description,
  input_schema: t.input_schema,
}));

/** What one conversation has shown so far. */
export interface Conversation {
  messages: Anthropic.MessageParam[];
  seen: string[];       // the owner's words and everything the tools were given and returned; a number in an answer that is in none of this came from nowhere
  evidence: string[];   // one line per tool call: tool, input, result. This is all the auditor is given.
  turn: number;
  asked?: string[];     // every question so far, so the same one is not offered again
  needs?: { question: string; need: Need }[];   // what each of them was about
  saved?: { need: Need; how: "whole" | "part" }[];   // needs the owner was told are saved, so it is said once
  offered?: string[];  // words Plumb already asked about, so it asks once
  notice?: string;     // something the figures depend on changed since the last answer: said once, with the next question
  settingSeen?: string; // the last change of the delivery time this conversation knows of, by its number in the audit log
}
export const newConversation = (): Conversation => ({ messages: [], seen: [], evidence: [], turn: 0, asked: [] });

/** A question Plumb offers as a next step, and the tool it says would answer it. */
export interface NextQuestion { tool: string; question: string }
const NEXT_LINE = /^\s*>>\s*([a-z_]+)\s*\|\s*(.+?)\s*$/;
const MAX_NEXT = 3, MAX_NEXT_LENGTH = 90;

/** Take the offered next questions off the end of what the model wrote. Returns the answer without them. */
export function splitNext(raw: string): { text: string; offered: NextQuestion[] } {
  const offered: NextQuestion[] = [];
  const kept = raw.split("\n").filter((line) => {
    const found = NEXT_LINE.exec(line);
    if (found) offered.push({ tool: found[1], question: found[2] });
    return !found && !/^[\s`*_-]*>>/.test(line);      // a malformed offer is dropped, never shown as part of the answer
  });
  return { text: kept.join("\n").trim(), offered };
}

// The words of a question that carry its meaning, in any order: "Barang apa yang tidak laku?" is "Barang yang tidak laku apa saja?".
const LITTLE = new Set("a an the is are my our me please now apa apakah yang saja ada adalah itu ini saya tolong sekarang".split(" "));
const gistOf = (question: string) => {
  const all = question.toLowerCase().match(/[a-z0-9]+/g) ?? [], telling = all.filter((w) => !LITTLE.has(w));
  // the order matters when it says which is which: "October but not November", "Panel before Mirror"
  const ordered = /\b(?:not|but|before|after|than|from|to|tapi|bukan|sebelum|sesudah|dari|ke)\b/i.test(question) || (question.match(/\d+/g) ?? []).length > 1;
  return telling.length > 1 && !ordered ? [...new Set(telling)].sort().join(" ") : all.join(" ");
};

/** Which offered questions may be shown. An offer is only a suggestion, but it is still a claim that Plumb can
 *  answer it for this person, so each one is checked here in code, not left to the model:
 *  the tool exists, this role may use it, it is in the language of the answer, any number in it came from a tool, and it was not already asked. */
export function checkNext(offered: NextQuestion[], session: Session, talk: Conversation, language: Language): { next: NextQuestion[]; dropped: { question: string; why: string }[] } {
  const next: NextQuestion[] = [], dropped: { question: string; why: string }[] = [];
  const same = (a: string, b: string) => gistOf(a) === gistOf(b);
  for (const offer of offered) {
    const tool = TOOLS.find((t) => t.name === offer.tool);
    const why = !tool ? `no tool called ${offer.tool}`
      : !tool.roles.includes(session.role) ? `the ${session.role} role may not use ${offer.tool}`
      : ![null, language].includes(languageOf(offer.question)) ? "in the other language"
      : offer.question.length > MAX_NEXT_LENGTH ? "too long"
      : untracedNumbers(offer.question, talk.seen).length ? "holds a number no tool returned"
      : (talk.asked ?? []).some((q) => same(q, offer.question)) || next.some((n) => same(n.question, offer.question)) ? "already asked or offered"
      : next.length >= MAX_NEXT ? `more than ${MAX_NEXT}` : null;
    if (why) dropped.push({ question: offer.question, why });
    else next.push(offer);
  }
  return { next, dropped };
}

const WIDER = /^(?:(?:no|bukan)\b[, ]*)?(?:(?:i mean|i meant|maksud saya|maksudnya)\b[, ]*)?(?:(?:for|untuk) )?(?:the |my )?(?:whole|entire|all of the|seluruh|semua|satu) (?:shop|store|toko)(?: ini| saya)?[.!]*$/i;
/** "I mean the whole shop" is about the question before it, not a new one. What to tell Plumb then, or null. */
export const staysOn = (question: string, before: string | undefined, need: string | undefined): string | null =>
  before && need && !["start_of_day", "plumb", "other"].includes(need) && WIDER.test(question.trim())
    ? `This is still about the question before it, "${before}". Answer that one for what they mean now, with the same kind of figures.` : null;

export interface Answer {
  question: string;
  text: string;
  dates?: Dates | null;       // the days Plumb was given with the question
  asWritten?: string;         // the model's own text, when tidy() had to put something right in it
  stopped: string | null;     // why there is no real answer: declined, cut off, ran out of steps
  calls: ToolCall[];
  slips: string[];            // names the model called that are no tool. Nothing ran, so nothing failed: it is told so and calls the right one
  results: string[];          // what each tool returned, in the same order as calls
  next: NextQuestion[];       // questions offered as a next step, each checked by checkNext
  word: Word | null;          // a word of the shop's own to ask the owner about, checked by checkWord
  wordRefused?: string;       // one Plumb pointed out that the check turned down, for the tests and the log
  need: Need;                 // what the question was about, and whether the owner got it
  told: Told | null;          // the owner said what they decided or that a figure is wrong
  again: boolean;             // the owner seems to have had to ask it again
  dropped: { question: string; why: string }[];   // offers the check refused, for the tests and the log
  tokens: { input: number; output: number; cached: number };
}

/** What the checks and the auditor made of an answer, and the number it was saved under. */
export interface Checked {
  id: number | null;
  flags: string[];
  untraced: string[];
  audit: Audit | null;
  saved?: "whole" | "part" | null;   // the need was saved, and the owner is told so. Only set once it really is
  told?: Told | null;                // the same for what they decided or corrected
  notSaved?: string;
}

/** The words of an earlier answer, as it stands in the conversation. */
const answerText = (m: Anthropic.MessageParam | undefined): string => m?.role !== "assistant" ? "" : typeof m.content === "string" ? m.content
  : m.content.flatMap((b) => b.type === "text" ? [b.text] : []).join("\n");

/** Let the model call tools until it has an answer, and keep everything in the conversation. */
export async function answer(ai: Ai, session: Session, talk: Conversation, question: string, language: Language = "en"): Promise<Answer> {
  const { messages, seen } = talk;
  const start = messages.length, lastAnswer = answerText(messages.at(-1));
  const out: Answer = { question, text: "", stopped: null, calls: [], slips: [], results: [], next: [], dropped: [], word: null, need: readNeed(null, [], null), told: null, again: false, tokens: { input: 0, output: 0, cached: 0 } };
  const stop = (why: string, say: string) => {
    out.stopped = why;
    out.text = say;
    messages.length = start;               // forget the question, so the conversation can go on
    talk.notice ??= notice;                // and say what changed with the next one instead
  };

  const say = answerIn(question, talk.asked ?? [], language);
  let stated: string | null = null;   // the line on which Plumb says what the question was about
  // Only the owner teaches Plumb a word, but it holds for everyone in the shop.
  const known = await taughtBy(session.shop), words = known?.words ?? [];
  const mayTeach = session.role === "owner" && known !== null;
  const own = [mayTeach ? WORD_RULES : "", knownWords(words)].filter(Boolean).map((t) => `${t}\n\n`).join("");
  if (words.some((w) => question.toLowerCase().includes(w.said.toLowerCase()))) talk.evidence.push(knownWords(words));   // the auditor should know them too
  let toldLine: string | null = null; // the line on which Plumb says that the owner told it something
  let taught: string | null = null;   // the line on which Plumb points out a word
  let slip = -1;      // where in the conversation an answer in the wrong language stands
  talk.turn += 1;
  (talk.asked ??= []).push(question);
  seen.push(question);
  const dates = out.dates = await datesOf(session.shop);
  talk.evidence = [`today -> ${today()}`, ...(dates ? [`dates -> ${JSON.stringify(dates)}`] : []), ...talk.evidence.filter((e) => !/^(?:today|dates) -> /.test(e))];     // for the auditor
  const same = staysOn(question, talk.asked.at(-2), talk.needs?.at(-1)?.need.need);
  const said = [talk.notice, same].filter(Boolean).map((n) => `(${n})\n\n`).join("");
  messages.push({ role: "user", content: said + question });
  const notice = talk.notice;
  talk.notice = undefined;
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const response = await ai.client.messages.create({
      model: ai.model,
      max_tokens: 16000,
      system: systemFor(say, own, dates),
      tools: TOOL_LIST,
      messages,
      output_config: { effort: EFFORT },
    });
    // input_tokens leaves out what was read from or written to the cache, so add all three for the true total
    const cached = response.usage.cache_read_input_tokens ?? 0;
    out.tokens.input += response.usage.input_tokens + cached + (response.usage.cache_creation_input_tokens ?? 0);
    out.tokens.output += response.usage.output_tokens;
    out.tokens.cached += cached;

    if (response.stop_reason === "refusal") {
      stop("declined", "Ask Plumb declined to answer that question.");
      break;
    }
    if (response.stop_reason === "max_tokens") {
      stop("cut off", "The answer was cut off before it finished. Try a narrower question.");
      break;
    }

    messages.push({ role: "assistant", content: response.content });
    const asked = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    if (response.stop_reason !== "tool_use" || asked.length === 0) {
      const { text: all, line: marked } = splitTold(response.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("\n"));
      const { text: whole, line } = splitNeed(all);
      const { text, line: pointed } = splitWord(whole);
      toldLine = marked ?? toldLine;
      taught = pointed ?? taught;
      stated = line ?? stated;
      // Told the language, a model can still slip into another one. Then it is asked once to say the same again.
      if (slip < 0 && turn < MAX_TURNS - 1 && inOtherLanguage(splitNext(text).text, say)) {
        slip = messages.length - 1;
        messages.push({ role: "user", content: `Write that same answer in ${NAMED[say]}, with the >> lines. Keep the lines that start with >> need, >> told and >> word as they are. Keep every figure and item name exactly as it is, and add nothing.` });
        continue;
      }
      if (slip >= 0) messages.splice(slip, 2);     // keep only the answer the owner sees, not the slip and the request
      const split = splitNext(text);
      out.text = tidy(split.text);
      if (out.text !== split.text) out.asWritten = split.text;
      if (!out.text) stop("no answer", "Plumb had no answer that time. Please ask again.");
      else Object.assign(out, checkNext(split.offered, session, talk, say));
      break;
    }
    if (turn === MAX_TURNS - 1) {
      stop("ran out of steps", "Stopped: the question needed more steps than allowed.");
      break;
    }

    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const call of asked) {
      if (same && call.name === "todays_suggestions") {      // told to stay on the subject, it still went for the to-do list
        results.push({ type: "tool_result", tool_use_id: call.id, content: `Not for this question. ${same}`, is_error: true });
        continue;
      }
      const result = await callTool(session, call.name, call.input as Record<string, unknown>);
      if (result.unknown) {
        out.slips.push(call.name);
        results.push({ type: "tool_result", tool_use_id: call.id, content: result.text, is_error: true });
        continue;
      }
      out.calls.push({ tool: call.name, input: call.input, outcome: result.refused ? "refused" : result.isError ? "failed" : "ok" });
      out.results.push(result.text);
      seen.push(JSON.stringify(call.input), result.text);
      talk.evidence.push(`${call.name} ${JSON.stringify(call.input)} -> ${result.text}`);
      results.push({ type: "tool_result", tool_use_id: call.id, content: result.text, is_error: result.isError });
    }
    messages.push({ role: "user", content: results });
  }
  out.need = readNeed(stated, out.calls, out.stopped, givenBefore(talk.needs ?? []), question, talk.needs?.at(-1)?.need);
  const given = () => talk.evidence.map((e) => e.slice(e.indexOf(" -> ") + 1));     // what the tools gave, not what Plumb searched for
  toldLine ??= markIn(stated);
  if (!out.stopped && (/\p{L}/u.test(toldLine ?? "") || ORDERED.test(question) || spotRest(question, out.text) || TAKEN.test(out.text))) {
    const items = await itemsOf(session.shop).catch(() => []), said = [...given(), ...messages.flatMap((m) => typeof m.content === "string" ? [m.content] : [])];
    out.told = readTold(toldLine, question, items, said) ?? spotOrdered(question, out.text, items, said) ?? spotRest(question, out.text) ?? spotTaken(question, out.text, items);
    if (out.told) out.told = settleItem(out.told, question, [out.text, `${talk.asked.at(-2) ?? ""}\n${lastAnswer}`], items);
  }
  if (out.told) out.need = needWhenTold(out.need);
  if (known && mayTeach && !out.stopped) {
    const items = await itemsOf(session.shop).catch(() => []);
    const check = (line: string) => checkWord(line, talk.asked ?? [], given(), known, items);
    let word = taught ? check(taught) : null;
    if (typeof word === "string") out.wordRefused = `${taught!.trim()}: ${word}`;
    if (word === null || typeof word === "string") {      // the AI forgot it or got it wrong: the code looks for one that the answer is about
      const spotted = spotWord(question, items), found = spotted && check(spotted);
      word = found && typeof found === "object" && out.text.toLowerCase().includes(found.item_name.toLowerCase()) ? found : null;
    }
    if (word && !(talk.offered ??= []).includes(gist(word.said))) { talk.offered.push(gist(word.said)); out.word = word; }
  }
  out.again = askedAgain(question, out.need, talk.needs ?? []);
  (talk.needs ??= []).push({ question, need: out.need });
  return out;
}

/** Run the plain checks, let the auditor read the answer, and save it. This happens after the owner
 *  has the answer, and is never allowed to cost them it. PLUMB_RECORD=0 skips all of it; PLUMB_AUDIT=0
 *  skips the auditor. */
export async function checkAndSave(ai: Ai, session: Session, talk: Conversation, a: Answer, language: Language = "en", how: AskedHow = "typed"): Promise<Checked> {
  if (process.env.PLUMB_RECORD === "0") return { id: null, flags: [], untraced: [], audit: null };
  const told = how === "typed" ? a.told : null;      // a tapped question is Plumb's own wording
  const untraced = a.stopped ? [] : untracedNumbers(withoutDays(a.text, [today(), ...Object.values(a.dates ?? {})]), talk.seen);
  const flags = flagsFor(a.text, a.calls, untraced, a.stopped).filter((f) => !(told && f === "answered without a tool"));
  if (told?.kind === "correction") flags.unshift("the owner corrected a figure");
  let audit: Audit | null = null;
  if (!a.stopped && process.env.PLUMB_AUDIT !== "0") {
    try {
      audit = await auditAnswer(ai, a.question, talk.evidence, a.text, language);
      if (audit.verdict !== "supported") flags.push(`auditor: ${audit.verdict}`);
    } catch (error) {
      flags.push("auditor did not run");
      console.error(`  [audit] did not run: ${(error as Error).message}`);
    }
  }
  try {
    const { rows } = await pool.query<{ id: string }>(
      "select plumb.log_answer($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13, $14::jsonb) as id",
      [session.shop, session.actor, session.role, talk.turn, a.question, a.text, JSON.stringify(a.calls), flags, untraced,
       a.text.split(/\s+/).filter(Boolean).length, a.tokens.input, a.tokens.output, ai.model, audit ? JSON.stringify(audit) : null],
    );
    const id = Number(rows[0]?.id);
    // The answer counts more than its label: a label that cannot be saved is said in the log and nowhere else.
    const need = await pool.query("select plumb.log_need($1, $2, $3, $4, $5, $6, $7, $8, $9)", [id, session.shop, a.need.need, a.need.result, a.need.reason, a.need.missing, how, a.again && how !== "next", a.need.by]   /* a tapped next step is not asking again */)
      .then(() => true, (error) => { console.error(`  [need] not saved: ${(error as Error).message}. Load a shop again (python3 db/load.py) to bring the database up to date.`); return false; });
    const noted = need && told ? await pool.query<{ ok: boolean }>("select plumb.log_told($1, $2, $3, $4) as ok", [id, session.shop, told.kind, told.item])
      .then((r) => r.rows[0]?.ok === true, (error) => { console.error(`  [told] not saved: ${(error as Error).message}. Load a shop again (python3 db/load.py) to bring the database up to date.`); return false; }) : false;
    const lacks = need ? savedNeed(a.need) : null, saved = lacks && !saidBefore(a.need, lacks, talk.saved ??= []) ? lacks : null;
    if (saved) talk.saved!.push({ need: a.need, how: saved });
    return { id, flags, untraced, audit, saved, told: noted ? told : null };
  } catch (error) {
    return { id: null, flags, untraced, audit, notSaved: (error as Error).message };
  }
}

/** A person's own call on a saved answer. */
export async function judge(session: Session, id: number, verdict: "right" | "wrong", note: string | null): Promise<boolean> {
  const { rows } = await pool.query<{ ok: boolean }>("select plumb.judge_answer($1, $2, $3, $4, $5, $6) as ok",
    [id, session.shop, session.actor, session.role, verdict, note]);
  return rows[0]?.ok === true;
}
