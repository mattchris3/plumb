// What an owner tells Plumb instead of asking it: what they decided or already did, and that a figure is wrong.
// Those are the most useful things an owner can say, so each one is marked on the answer it got (plumb.needs) and
// comes up in the review. Also here: which unanswered questions the owner is told were saved.
//
// Plumb marks such a message in the last part of the need line, so it has to decide every time. A line of its own is
// read too, and the plainest one, "already ordered that", is recognised by code when Plumb forgets. The note holds no words of its own, only
// the kind and the item: the message itself is the question already saved in plumb.answers. It never changes a figure.
import type { Need } from "./needs.js";
import type { Item } from "./words.js";

export const KINDS = ["decision", "correction"] as const;
export interface Told { kind: (typeof KINDS)[number]; item: string | null; item_name: string | null }

export const TOLD_RULES = `When the owner tells you something instead of asking:
- A decision: what they decided, or already did, such as "already ordered that", "make it 60" or "I'll return it to the supplier". Reply in one or two short sentences and go on to the next useful thing. You have not ordered, changed or arranged anything, so never write as if you had. Take an order they say is placed as on its way, and do not advise ordering that item again in this conversation.
- When several items were just named and it is not clear which one they mean, take none of them as ordered or decided: ask which, in one short question, and do not mark it yet. Once they say which, that message is the decision. "The rest" or "all of them" is clear: that is a decision too, marked without a code.
- A correction: they say a figure of yours is wrong, such as "no, we have 11". Say which list your figure comes from and its date. If they have not given their own figure, ask how many they count. If they have, say that your figures stay as they are until a new file comes in, and that a delivery or sale may not be entered yet. Never work anything out with their figure. That your advice is too many, too much or too dear for them is no correction: your figure is not wrong, so do not mark it.
- The delivery time is not a correction but a setting: when they say deliveries take longer or shorter, follow the rule about the delivery time above and do not mark it.
- Mark such a message in the last part of the >> need line: decision or correction, then the item's code. Its result is answered.
- Do not mark a question, a wish, thanks, a feeling, or choosing what to look at next, such as "the first one" or "yes, that".
- The app saves what you could not answer and what the owner told you, and says so under your answer. So never say yourself that you saved, noted, recorded or will remember something, and never mention this marking. In Indonesian that rules out "saya catat", "saya simpan" and "saya ingat": say "saya anggap sudah dipesan" for an order they placed.`;

const KIND_WORDS: Record<Told["kind"], string> = { decision: "decision|keputusan", correction: "correction|koreksi" };
// Models dress a line up, leave the >> out or put it on the end of another one. It stops where the next >> line begins.
const MARK = /[\s`*_]*(?:>>|»)[\s`*_]*told\b([^>»]*)/i;
const BARE = new RegExp(`^[\\s\`*_>|+\\-\\d.)]*told\\b[\\s\`*_]*[|:]([\\s\`*_|:]*(?:${Object.values(KIND_WORDS).join("|")})\\b[\\s\`*_]*\\|.*)$`, "i");

/** Take the line off the text. The owner never sees it. */
export function splitTold(raw: string): { text: string; line: string | null } {
  let line: string | null = null;
  const text = raw.replace(/\r/g, "").split("\n").flatMap((l) => {
    const found = MARK.exec(l) ?? BARE.exec(l);
    if (!found) return [l];
    line = found[1];
    const before = l.slice(0, found.index).replace(/^\s*(?:[-*+>]|\d+[.)])\s*$/, "");
    return [before, l.slice(found.index + found[0].length)].filter((t) => /[^\s`*_]/.test(t));
  }).join("\n");
  return { text: line === null ? text : text.replace(/```\w*\n\s*```/g, ""), line };
}

// How a question starts when it has no question mark of its own, and words that say nothing by themselves.
const ASKING = /^(?:(?:so|and|but|or|then|jadi|dan|tapi|lalu|terus)\s+)*(?:should|shall|can|could|would|may|is|are|was|were|do|does|did|has|have (?:i|we)|will|what|how|which|when|where|who|why|if|apa|apakah|berapa|haruskah|harus|bisa|bisakah|boleh|kapan|siapa|kenapa|mengapa|bagaimana|gimana|kalau|jika|mana)\b/i;
const FILLER = /^(?:hi|hello|hey|halo|hai|good (?:morning|afternoon|evening)|selamat \p{L}+|thanks?|thank you|terima kasih|makasih|please|tolong|yes|no|yeah|ya|tidak|bukan|ok|okay|oke|well|hm+)$/iu;
/** Does the message say something, beside what it asks? "Already ordered that, what's next?" does. */
const states = (message: string) => message.split(/(?<=[.!?])(?=\s|$)|\n/).some((sentence) => {
  const clauses = sentence.split(/,(?=\s)|;/).map((c) => c.replace(/^[\s"'“”]+|[\s.!"'“”]+$/g, "")).filter((c) => /[\p{L}\p{N}]/u.test(c));
  return clauses.some((c, n) => !c.endsWith("?") && !ASKING.test(c) && !FILLER.test(c) && !clauses.slice(0, n).some((b) => ASKING.test(b)));
});

// How long deliveries take is a setting under Settings, not a figure from a file, so the line about waiting for a new file would be wrong.
const DELIVERY_TIME = /^(?=.*\b(?:deliver(?:y|ies)|lead time|shipping|pengiriman|kiriman|pesanan (?:datang|sampai))\b)(?=.*\b(?:takes?|taking|need|lasts?|butuh|perlu|makan waktu|lama(?:nya)?|sampai|selama|time|waktu)\b)(?=.*\b(?:days?|weeks?|hari|minggu)\b)/is;

// "232 is too many, I only have money for half" turns advice down. It does not say that a figure is wrong, unless they counted.
const TOO_MUCH = /\btoo (?:many|much|few|little|expensive)\b|\bterlalu (?:banyak|sedikit|mahal)\b|\b(?:can'?t|cannot) afford\b/i;
const COUNTED = /\b(?:have|has|there (?:are|is)|should be|counted|count|sold|ada|punya|cuma|hanya|yang benar|seharusnya|hitung|stoknya)\s+(?:(?:only|just|ada|cuma|hanya)\s+)*\d[\d.]*(?![\d.]*\s*(?:million|thousand|juta|ribu|rb|jt|k)\b)/i;

/** What the owner told Plumb, or null. A message that only asks is never a note, whatever Plumb calls it, and an item
 *  counts only when it is on the shop's list and came up in this conversation. seen: what the tools returned and what was said, not what Plumb searched for. */
export function readTold(line: string | null, message: string, items: Item[], seen: string[]): Told | null {
  const kind = KINDS.find((k) => new RegExp(`^[^\\p{L}]*(?:${KIND_WORDS[k]})\\b`, "iu").test(line ?? ""));
  if (!kind || !states(message)) return null;
  if (kind === "correction" && (DELIVERY_TIME.test(message) || (TOO_MUCH.test(message) && !COUNTED.test(message)))) return null;
  const said = (line ?? "").toLowerCase().split(/[^\p{L}\p{N}./-]+/u), found = items.filter((i) => said.includes(i.code.toLowerCase()));
  const item = found.length === 1 && seen.some((s) => s.includes(JSON.stringify(found[0].code)) || s.toLowerCase().includes(found[0].name.toLowerCase())) ? found[0] : null;
  return { kind, item: item?.code ?? null, item_name: item?.name ?? null };
}

// "The rest I'll discount" is about several items, so naming one of them would be wrong.
const SEVERAL = /\b(?:the rest|the others?|the other (?:ones|\w+ items)|all of (?:them|those)|both|sisanya|semuanya|yang lain(?:nya)?|keduanya)\b/i;
const NOT = /\b(?:not|never|no longer|belum|tidak|jangan|bukan|batal)\b|n['’]t\b/i;
const spaced = (text: string) => ` ${text.toLowerCase().replace(/\s+/g, " ").trim()} `;
/** The items a text names. The longest name wins, so "Mirror round" is not also "Mirror". */
const namedIn = (text: string, items: Item[]): Item[] => {
  let left = spaced(text);
  return [...items].sort((a, b) => spaced(b.name).length - spaced(a.name).length).filter((i) => {
    const name = spaced(i.name).trim(), there = name !== "" && left.includes(name);
    if (there) left = left.split(name).join("|");
    return there;
  });
};
/** Put the item right on what the owner told: none when they mean several, and for a correction without one, the only
 *  item it can be about. exchanges: this answer first, then the question and answer before it. */
export function settleItem(told: Told, message: string, exchanges: string[], items: Item[]): Told {
  if (SEVERAL.test(message) && !namedIn(message, items).length) return { ...told, item: null, item_name: null };
  if (told.item || told.kind !== "correction") return told;
  for (const exchange of [message, ...exchanges]) {
    const named = namedIn(exchange, items);
    if (named.length) return named.length === 1 ? { ...told, item: named[0].code, item_name: named[0].name } : told;
  }
  return told;
}

const DAY = "(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|senin|selasa|rabu|kamis|jumat|jum'at|sabtu|minggu)";
const MONTH = "(?:january|february|march|april|may|june|july|august|september|october|november|december|januari|februari|maret|mei|juni|juli|agustus|oktober|desember|jan|feb|mar|apr|jun|jul|aug|agu|sep|oct|okt|nov|dec|des)";
const DATE = `(?:\\d{4}-\\d\\d-\\d\\d|\\d{1,2} ${MONTH}\\b(?: \\d{4})?|${MONTH} \\d{1,2}\\b(?:, \\d{4})?)`;
// In Indonesian "minggu" is also a week, so it counts as Sunday only after "hari".
const BESIDE = new RegExp(`\\b(hari )?(${DAY}),? (?:(${DATE})|\\((${DATE})\\))`, "gi"), AFTER = new RegExp(`(${DATE}) \\(${DAY}\\)`, "gi");
/** What the model keeps doing against the rules, put right in the text itself. Only the page may say that something was
 *  noted, once it is. No tool gives a weekday, so one beside a date is the model's guess. And a last line that ends in a
 *  colon announces a list that was in the >> lines, which the owner sees as buttons. It never takes a figure out. */
export const tidy = (text: string): string => {
  const out = text
    .replace(/(^|[.!]\s+|\b(?:baik|oke|ok),? )(saya|kami) ((?:sudah |telah |akan )?)(men)?catat\b(?![^.!?\n]*\?)/gim, (_, before, who, when, men) => `${before}${who} ${when}${men ? "memahami" : "pahami"}`)
    .replace(/(^|[.!?]\s+)Noted(?=[.,!:;]|\s*[\u2013\u2014])/gm, "$1Understood")
    .replace(/\b(OK|Okay|Alright|Got it),? noted(?=[.,!]|\s*[\u2013\u2014])/gi, "$1, understood")
    .replace(/\b(Baik|Oke),? (?:sudah )?dicatat(?=[.,!]|\s*[\u2013\u2014])/gi, "$1")
    .replace(BESIDE, (all, hari, day, plain, inside) => day.toLowerCase() === "minggu" && !hari ? all : `${hari ? (/^H/.test(hari) ? "Tanggal " : "tanggal ") : ""}${plain ?? inside}`)
    .replace(AFTER, "$1");
  const end = /:\s*(?:\*\*)?\s*$/.exec(out);
  if (!end) return out;
  const cut = Math.max(out.lastIndexOf("\n", end.index), ...[...out.slice(0, end.index).matchAll(/(?<!\b(?:dll|dsb|dst|etc|vs|no|tgl|approx))(?<=\p{L}{2})[.!?]\s+(?=\p{Lu})|\d[.!?]\s+(?=\p{Lu}\p{Ll}+ )/gu)].map((m) => m.index! + m[0].trimEnd().length));
  const last = out.slice(cut < 0 ? 0 : cut).trim();
  return cut <= 0 || /\d/.test(last) || /^[-*•]\s/.test(last) ? out.slice(0, end.index) + (cut <= 0 && !/\d/.test(last) ? out.slice(end.index) : out.slice(end.index).replace(":", ".")) : out.slice(0, cut).trim();
};

// How Plumb itself takes a decision, in the words its rules give it: as something done or settled, not "to order".
export const TAKEN = /\bsaya anggap\b|\bI(?:'ll| will)? take (?:it|that|the|\d|\p{Lu})/u;
const DECIDED = /\b(?:ordered|(?:you'?re|you are) ordering|(?:being |as )?(?:returned|discounted)|dipesan|kembalikan|dikembalikan|diskon|didiskon)\b/i;
/** A decision Plumb took as one in its answer, but forgot to mark: "saya anggap Mirror sudah dipesan". */
export function spotTaken(message: string, answer: string, items: Item[]): Told | null {
  const first = answer.replace(/^\s*[\p{L} ]{1,20}[.,!]\s+/u, "").split(/(?<=[.!?])\s/)[0] ?? "";
  if (!TAKEN.test(first) || !DECIDED.test(first) || NOT.test(first) || NOT.test(message) || first.trim().endsWith("?") || message.includes("?") || !states(message)) return null;
  const inMessage = namedIn(message, items), named = inMessage.length ? inMessage : namedIn(first, items);
  return { kind: "decision", item: named.length === 1 ? named[0].code : null, item_name: named.length === 1 ? named[0].name : null };
}

/** The mark in the last part of the need line, after the need, the result, the reason and what was missing. */
export const markIn = (needLine: string | null): string | null => (needLine ?? "").split("|").slice(4).join("|").trim() || null;

export const ORDERED = /\b(?:already|just) (?:ordered|bought|placed)\b|\b(?:sudah|udah|telah|barusan) (?:(?:saya|kami|aku|kita) )?(?:pesan|dipesan|memesan|order|beli|dibeli)\b/i;
/** "Already ordered that", when Plumb did not mark it: only if it took the message so, naming one item and not asking which. */
export function spotOrdered(message: string, answer: string, items: Item[], seen: string[]): Told | null {
  const first = answer.split(/(?<=[.!?])\s/)[0] ?? "", its = namedIn(first, items);
  return ORDERED.test(message) && !/\b(?:customers?|pelanggan)\b/i.test(message) && !/\b(?:not|never|belum|tidak)\b/i.test(message) && its.length === 1 && !first.trim().endsWith("?") ? readTold(`decision | ${its[0].code}`, message, items, seen) : null;
}

const WILL = /\b(?:i'?ll|i will|i'm going to|we'?ll|we will) (?:just |probably |also )?(?:order|buy|return|send back|discount|sell off|cancel|mark down)\b|\bsaya (?:akan |mau )?(?:beri |kasih )?(?:diskon|kembalikan|retur|obral|pesan|tunda|batalkan)\b/i;
/** "The rest I'll discount", when Plumb did not mark it. It is about several items, so no single one is named. */
export const spotRest = (message: string, answer: string): Told | null =>
  message.split(/[.;!\n]/).some((part) => SEVERAL.test(part) && WILL.test(part)) && states(message) && !message.includes("?") && !NOT.test(message) && !/\b(?:if|kalau|jika)\b/i.test(message)
    && !(answer.split(/(?<=[.!?])\s/)[0] ?? "").trim().endsWith("?") ? { kind: "decision", item: null, item_name: null } : null;

/** Someone who only told Plumb something was not left without an answer, unless they also asked for what Plumb lacks. */
export const needWhenTold = (need: Need): Need =>
  need.result === "answered" || ["locked", "not_imported", "not_built"].includes(need.reason ?? "") ? need : { ...need, result: "answered", reason: null, missing: null };

/** Whether to tell the owner that this was saved as a need: the whole question, or the part that was missing. Only for
 *  what Plumb lacks. When the files are too old the owner can help themselves, and a question back is no need yet. */
export const savedNeed = (need: Need): "whole" | "part" | null =>
  need.result === "answered" || !["locked", "not_imported", "not_built"].includes(need.reason ?? "") ? null : need.result === "partly" ? "part" : "whole";

const wordsOf = (text: string | null): string[] => (text ?? "").toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
/** Was the owner already told, in this conversation, that this was saved? The same need asked again is; another one is not. */
export const saidBefore = (need: Need, how: "whole" | "part", before: { need: Need; how: "whole" | "part" }[]) => before.some((b) =>
  b.how === how && b.need.need === need.need && b.need.reason === need.reason
  && (!b.need.missing || !need.missing || wordsOf(need.missing).some((w) => wordsOf(b.need.missing).includes(w))));
