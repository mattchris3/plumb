// Look through a shop's item list for things that look wrong, and save each one as a suggestion.
// Nothing is changed here: a person accepts or ignores each suggestion with decide.ts.
//
//   npm run suggest -- --shop "toko contoh"            find new suggestions, then list the open ones
//   npm run suggest -- --shop "toko contoh" --no-ai    only the plain-code checks, no Claude call
//   npm run suggest -- --shop "toko contoh" --list     list every suggestion and its status
//
// Two layers. Plain code finds what can be decided by comparing text: stray spaces, one category or unit
// typed two ways, two codes with the same name. Claude finds what needs to know what the words mean: an
// item filed under the wrong category, a misspelt word. Claude only proposes. Every proposal is checked
// by the code below before it is saved, and it sees item names, categories and units, never prices.
import Anthropic from "@anthropic-ai/sdk";
import { commandLine, ownerPool, printSuggestions } from "./ownerdb.js";

const MODEL = process.env.PLUMB_MODEL ?? "claude-opus-5-5";
const CHUNK = 400;   // items per Claude call

interface Item { item_code: string; item_name: string; category: string | null; unit: string | null }
interface Found {
  item: string; field: "category" | "item_name" | "unit"; kind: string;
  current: string | null; suggested: string | null; reason: string; by: "rule" | "ai";
}

const tidy = (text: string) => text.replace(/\s+/g, " ").trim();
const digits = (text: string) => (text.match(/\d+/g) ?? []).join(" ");

/** The most used spelling of each value that is typed more than one way. */
function canonical(values: (string | null)[]): Map<string, string> {
  const groups = new Map<string, Map<string, number>>();
  for (const value of values) {
    if (!value) continue;
    const key = tidy(value).toLowerCase();
    const spellings = groups.get(key) ?? new Map<string, number>();
    spellings.set(value, (spellings.get(value) ?? 0) + 1);
    groups.set(key, spellings);
  }
  const best = new Map<string, string>();
  for (const [key, spellings] of groups) {
    if (spellings.size < 2) continue;
    const winner = [...spellings].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
    best.set(key, tidy(winner));
  }
  return best;
}

/** Checks that need no understanding of the words. */
export function ruleChecks(items: Item[]): Found[] {
  const found: Found[] = [];
  for (const item of items) {
    if (tidy(item.item_name) !== item.item_name) {
      found.push({ item: item.item_code, field: "item_name", kind: "stray spaces", current: item.item_name,
        suggested: tidy(item.item_name), reason: "The name has spaces at the start or end, or two in a row.", by: "rule" });
    }
  }
  for (const field of ["category", "unit"] as const) {
    const best = canonical(items.map((i) => i[field]));
    for (const item of items) {
      const value = item[field];
      const wanted = value ? best.get(tidy(value).toLowerCase()) : undefined;
      if (value && wanted && wanted !== value) {
        found.push({ item: item.item_code, field, kind: `${field} typed two ways`, current: value, suggested: wanted,
          reason: `Most items write this ${field} as "${wanted}".`, by: "rule" });
      }
    }
  }
  const byName = new Map<string, Item[]>();
  for (const item of items) {
    const key = item.item_name.toLowerCase().replace(/[^a-z0-9]/g, "");
    byName.set(key, [...(byName.get(key) ?? []), item]);
  }
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    for (const item of group) {
      const others = group.filter((o) => o !== item).map((o) => o.item_code).join(", ");
      found.push({ item: item.item_code, field: "item_name", kind: "possible duplicate", current: item.item_name,
        suggested: null, reason: `Code ${others} has the same name. They may be one item entered twice.`, by: "rule" });
    }
  }
  return found;
}

const SYSTEM = `You review the item list of a small Indonesian retail shop for mistakes in how items are named and filed. You are given each item's code, name, category and unit, and the list of categories the shop uses.

Report only what you are confident a careful shop owner would agree is a mistake:
- An item filed under a category that does not fit what the item is, when one of the shop's other categories clearly fits. Suggest that category, written exactly as in the list. Never invent a category.
- A misspelt ordinary word in an item name (Indonesian or English). Give the whole corrected name.

Leave alone: abbreviations and trade shorthand, supplier and model codes, sizes, pack notes, brand names, mixed Indonesian and English, and anything you are unsure about. Never change a number. An item that fits no category well is not a mistake. If nothing is wrong, return an empty list.

Give each reason in one plain English sentence the owner can check, saying what the item is.`;

const FORMAT = {
  type: "json_schema" as const,
  schema: {
    type: "object",
    properties: {
      suggestions: {
        type: "array",
        items: {
          type: "object",
          properties: {
            item_code: { type: "string" },
            field: { type: "string", enum: ["category", "item_name"] },
            suggested_value: { type: "string" },
            reason: { type: "string" },
          },
          required: ["item_code", "field", "suggested_value", "reason"],
          additionalProperties: false,
        },
      },
    },
    required: ["suggestions"],
    additionalProperties: false,
  },
};

interface Proposal { item_code: string; field: string; suggested_value: string; reason: string }

/** Keep only proposals the code can stand behind. Returns what was kept and why the rest were dropped. */
export function checkProposals(items: Item[], proposals: Proposal[]): { kept: Found[]; dropped: string[] } {
  const byCode = new Map(items.map((i) => [i.item_code, i]));
  const categories = new Set(items.map((i) => (i.category ? tidy(i.category) : "")).filter(Boolean));
  const kept: Found[] = [];
  const dropped: string[] = [];
  for (const p of proposals) {
    const item = byCode.get(p.item_code);
    const value = tidy(String(p.suggested_value ?? ""));
    if (!item) { dropped.push(`${p.item_code}: no such item`); continue; }
    if (!value || !p.reason) { dropped.push(`${p.item_code}: empty suggestion`); continue; }
    if (p.field === "category") {
      if (!categories.has(value)) { dropped.push(`${p.item_code}: "${value}" is not one of the shop's categories`); continue; }
      if (item.category && tidy(item.category).toLowerCase() === value.toLowerCase()) continue;   // the rule check covers spelling
      kept.push({ item: item.item_code, field: "category", kind: "wrong category", current: item.category, suggested: value, reason: p.reason, by: "ai" });
    } else if (p.field === "item_name") {
      if (tidy(item.item_name) === value) continue;
      if (digits(item.item_name) !== digits(value)) { dropped.push(`${p.item_code}: the suggested name changes a number`); continue; }
      kept.push({ item: item.item_code, field: "item_name", kind: "misspelt name", current: item.item_name, suggested: value, reason: p.reason, by: "ai" });
    } else {
      dropped.push(`${p.item_code}: unknown field ${p.field}`);
    }
  }
  return { kept, dropped };
}

async function aiChecks(items: Item[]): Promise<Found[]> {
  const client = new Anthropic();
  const counts = new Map<string, number>();
  for (const i of items) if (i.category) counts.set(tidy(i.category), (counts.get(tidy(i.category)) ?? 0) + 1);
  const categoryList = [...counts].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} (${n} items)`).join("\n");
  const found: Found[] = [];
  for (let at = 0; at < items.length; at += CHUNK) {
    const part = items.slice(at, at + CHUNK);
    const lines = part.map((i) => `${i.item_code} | ${tidy(i.item_name)} | ${i.category ? tidy(i.category) : "(none)"} | ${i.unit ?? ""}`).join("\n");
    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 16000,
      system: SYSTEM,
      messages: [{ role: "user", content: `The shop's categories:\n${categoryList}\n\nItems, as code | name | category | unit:\n${lines}` }],
      output_config: { effort: "medium", format: FORMAT },
    });
    console.error(`  [usage] ${response.usage.input_tokens} tokens in, ${response.usage.output_tokens} out, model ${MODEL}`);
    if (response.stop_reason !== "end_turn") {
      console.log(`Claude stopped early (${response.stop_reason}) on items ${at + 1} to ${at + part.length}; nothing saved for them.`);
      continue;
    }
    const text = response.content.find((b): b is Anthropic.TextBlock => b.type === "text")?.text ?? "{}";
    const proposals = (JSON.parse(text) as { suggestions?: Proposal[] }).suggestions ?? [];
    const { kept, dropped } = checkProposals(items, proposals);
    for (const why of dropped) console.log(`Dropped a proposal from Claude: ${why}`);
    found.push(...kept);
  }
  return found;
}

async function main() {
  const { options, has } = commandLine(["--shop"]);
  const shop = options["--shop"] ?? process.env.PLUMB_SHOP ?? "toko contoh";
  const pool = ownerPool();
  try {
    if (has("--list")) { await printSuggestions(pool, shop, null); return; }
    const { rows: items } = await pool.query<Item>(
      "select item_code, item_name, category, unit from plumb.items where shop = $1 and item_kind = 'stock' order by item_code", [shop]);
    if (items.length === 0) throw new Error(`No items loaded for ${shop}.`);

    const found = ruleChecks(items);
    if (!has("--no-ai")) found.push(...(await aiChecks(items)));

    let added = 0;
    for (const f of found) {
      const result = await pool.query(
        `insert into plumb.suggestions (shop, item, field, kind, current_value, suggested_value, reason, found_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (shop, item, field, kind) do nothing`,
        [shop, f.item, f.field, f.kind, f.current, f.suggested, f.reason, f.by]);
      added += result.rowCount ?? 0;
    }
    console.log(`Looked at ${items.length} items for ${shop}: ${found.length} things noticed, ${added} new.\n`);
    await printSuggestions(pool, shop, "open");
    console.log(`\nTo decide: npm run decide -- --shop "${shop}" accept <numbers>   (or ignore, or reopen)`);
  } finally {
    await pool.end();
  }
}

// Only when run as a command, so the checks above can be imported and tested on their own.
if (process.argv[1]?.endsWith("suggest.ts")) main().catch((error) => {
  if (error instanceof Anthropic.AuthenticationError) console.error("The Claude API key was not accepted. Check ANTHROPIC_API_KEY in .env.local");
  else if (error instanceof Anthropic.APIError) console.error(`Claude API error ${error.status}: ${error.message}`);
  else console.error((error as Error).message);
  process.exitCode = 1;
});
