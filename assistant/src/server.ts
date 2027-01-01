// The Plumb web app, served from this computer only.
//
//   npm run web                                        http://localhost:4173, shop "toko contoh", as the owner
//   npm run web -- --shop "toko contoh" --role staff --port 4180
//
// The pages in web/ are plain files. Everything they show comes through the routes below, and those
// go through the same doors as the command line: answers through plumb.ts (checked, audited, saved),
// lists through the role-checked tools in tools.ts, and suggestion decisions through the owner's
// connection with an audit entry. On your own computer who is asking is fixed when the server starts,
// and the server answers only to this computer. On the web (PLUMB_WEB=1, see web.ts) every request must
// carry a pass from the sign-in, and who is asking comes from that pass.
import "./env.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { spawn, type ChildProcess } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import pg from "pg";
import { aiError, plumbAi } from "./ai.js";
import { suggestColumns, type Packet } from "./columns.js";
import { change, current, lastChange, LEAST_DAYS, MOST_DAYS, preview, readDays } from "./delivery.js";
import { ASKED_HOW } from "./needs.js";
import { askedLately, enoughDays, firstFor, fixedFor, LOOK_BACK_DAYS, SERVES } from "./order.js";
import { clash, itemsOf, MAX_WORDS, tidyWord } from "./words.js";
import { callTool, TOOLS, type Role, type Session } from "./tools.js";
import { answer, checkAndSave, judge, newConversation, today, type Checked, type Conversation } from "./plumb.js";
import { commandLine, ownerPool } from "./ownerdb.js";
import { pool as reader } from "./db.js";
import { weekOf } from "./week.js";
import { DID, followupFor, saveFollowup } from "./followup.js";
import { notice, savedRows, since, suggestLine } from "./notice.js";
import { decide, fingerprint, keep, partFile, problem, readChanges, readPlaybook, readResult, undone, verdict, wordChange, wordOf } from "./playbook.js";
import { shortNames } from "./names.js";
import { FAMILY_MIN, LISTS, OTHER } from "./lists.js";
import { Held, IDLE, LOOK, removeLeftovers } from "./held.js";
import { countQuestion, limited, LimitReached, readLimits } from "./limits.js";
import { copyLog } from "./logcopy.js";
import type { Person } from "./signin.js";
import { fromOwnPage, HEADERS, readWeb, withoutSecrets } from "./web.js";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "web");
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml" };
const KEEP = 50;                 // conversations and check results held in memory; the oldest are dropped
const STATUS: Record<string, string> = { accept: "accepted", ignore: "ignored", reopen: "open" };

const web = readWeb();           // null on your own computer
const { options } = commandLine(["--shop", "--role", "--as", "--port"]);
if (web && Object.keys(options).length) throw new Error("On the web, the shop comes from the settings and the person from the sign-in, not from the command line.");

/** Who is asking. On the web it is the person of the request being answered, and outside a request there is nobody. */
const visitor = new AsyncLocalStorage<Person>();
const person = (): Person => {
  const who = visitor.getStore();
  if (!who) throw new Error("Nobody is signed in here.");
  return who;
};
const session: Session = web ? { shop: web.shop, get role() { return person().role; }, get actor() { return person().name; } } : {
  shop: options["--shop"] ?? process.env.PLUMB_SHOP ?? "toko contoh",
  role: (options["--role"] ?? "owner") as Role,
  actor: options["--as"] ?? process.env.USER ?? "someone",
};
if (!web && session.role !== "owner" && session.role !== "staff") throw new Error("--role must be owner or staff");
const port = web?.port ?? Number(options["--port"] ?? 4173);

let deciding = false, suggesting = false, testing = false;
const DEVELOPER = !web && existsSync(join(WEB, "..", "..", ".git"));      // the copy a person commits from

const owner = web ? new pg.Pool({ connectionString: web.database, max: 4 }) : ownerPool();
// A dropped connection, idle or at work, fails what it was doing and is no reason to stop for everyone.
for (const pool of [owner, reader]) {
  const dropped = (error: Error) => console.error(`  [database] ${error.message}`);
  pool.on("error", dropped); pool.on("connect", (client) => client.on("error", dropped));
}
const limits = web?.limits ?? readLimits(process.env, { questions: Infinity, dollars: Infinity });      // on your own computer only when you set one
const ai = limited(plumbAi(), owner, () => session, limits);
const conversations = new Map<string, Conversation>();
const checks = new Map<string, Checked | "pending">();
/** The name something is remembered under: another person who knows the id still does not get it. */
const own = (id: string) => `${session.actor}\n${id}`;
function remember<T>(map: Map<string, T>, key: string, value: T) {
  map.set(key, value);
  if (map.size > KEEP) map.delete(map.keys().next().value as string);
}

const PAGE = 25;

async function readList(name: string, page: number, q: string, countOnly = false, group = "", family = "", filters: Record<string, string> = {}) {
  const list = LISTS[name];
  if (!list) throw new Refused(404, "No such list.");
  const allowed = !list.ownerOnly || session.role === "owner";
  const log = (rows: number | null) => reader.query("select plumb.log_call($1, $2, $3, $4, $5::jsonb, $6, $7)",
    [session.shop, session.actor, session.role, `list_${name}`, JSON.stringify(countOnly ? { count: true } : { page, q, ...(group && { group }), ...(family && { family }), ...(Object.keys(filters).length && { filters }) }), allowed, rows]);
  if (!allowed) {
    await log(null);
    throw new Refused(403, `The ${session.role} role cannot see this.`);
  }
  const params: string[] = [session.shop];
  const find = q && list.search ? ` and (${list.search.map((c) => `${c} ilike $${params.length + 1}`).join(" or ")})` : "";
  if (find) params.push(`%${q}%`);
  const only = group && list.groupBy ? ` and ${list.groupBy} = $${params.length + 1}` : "";
  if (only) params.push(group);
  // A family only means something inside a group. "Other" is every item whose family is too small to be one.
  let fam = "";
  if (only && family && list.familyBy) {
    const g = params.length;                       // the group's parameter
    if (family === OTHER) {
      fam = ` and ${list.familyBy} not in (select ${list.familyBy} from plumb.${list.from} where shop = $1${list.where ? ` and ${list.where}` : ""}
        and ${list.groupBy} = $${g} group by 1 having count(*) >= ${FAMILY_MIN})`;
    } else {
      fam = ` and ${list.familyBy} = $${params.length + 1}`;
      params.push(family);
    }
  }
  let narrowed = "";
  for (const [key, expression] of Object.entries(list.filters ?? {})) {
    const value = filters[key];
    if (!value || ((key === "from" || key === "to") && !/^\d{4}-\d{2}-\d{2}$/.test(value))) continue;
    params.push(value);
    narrowed += ` and ${expression.replace("$", "$" + params.length)}`;
  }
  const where = `where shop = $1${list.where ? ` and ${list.where}` : ""}${find}${only}${fam}${narrowed}`;
  const select = `select ${list.cols}${list.ownerCols && session.role === "owner" ? ", " + list.ownerCols : ""} from plumb.${list.from} ${where} order by ${list.order} limit ${PAGE}`;
  // A first page that is not full is the whole list, so it is only counted when it is full.
  const start = countOnly || page > 1 ? null : (await reader.query(select, params)).rows;
  const total = start && start.length < PAGE ? start.length : Number((await reader.query(`select count(*) as n from plumb.${list.from} ${where}`, params)).rows[0].n);
  if (countOnly) return { total };
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const at = Math.min(Math.max(page, 1), pages);
  const rows = start ?? (await reader.query(`${select} offset ${(at - 1) * PAGE}`, params)).rows;
  await log(rows.length);                // if the log cannot be written, the rows are not returned
  const sum = list.ownerTotal && session.role === "owner"
    ? (await reader.query(`select ${list.ownerTotal} as n from plumb.${list.from} ${where}`, params)).rows[0].n : undefined;
  return { rows, total, page: at, pages, ...(sum !== undefined && { total_amount: sum === null ? null : Number(sum) }) };
}

// ---------------------------------------------------------------- Sessions
// Every answer is recorded, so its quality can be checked, but a conversation is only listed under Sessions
// when someone chose to keep it. The owner sees every kept session in the shop; staff see only their own.
// Reading them is written to the audit log like any other lookup.
const mine = () => (session.role === "owner" ? "" : " and actor = $2");
const who = () => (session.role === "owner" ? [session.shop] : [session.shop, session.actor]);
const logSession = (tool: string, input: object, rows: number) => reader.query("select plumb.log_call($1, $2, $3, $4, $5::jsonb, $6, $7)",
  [session.shop, session.actor, session.role, tool, JSON.stringify(input), true, rows]);

/** What names something of this shop's own: it never goes into a file for every shop. */
async function shopNames(): Promise<string[]> {
  const { rows } = await owner.query("select item_name as name from plumb.v_items where shop = $1 union select item_code from plumb.v_items where shop = $1 union select supplier from plumb.purchases where shop = $1", [session.shop]);
  return [session.shop, ...rows.map((r) => r.name)].filter(Boolean);
}
async function sessionList(q: string) {
  const params: string[] = who();
  const find = q ? ` and (s.title ilike $${params.length + 1} or exists (select 1 from plumb.answers a where a.shop = s.shop and a.conversation = s.id
                      and (a.question ilike $${params.length + 1} or a.answer ilike $${params.length + 1})))` : "";
  if (q) params.push(`%${q}%`);
  const { rows } = await owner.query(
    `select s.id, s.title, s.actor, coalesce(max(a.at), s.saved_at) as last_at, count(a.id)::int as questions
     from plumb.sessions s left join plumb.answers a on a.shop = s.shop and a.conversation = s.id
     where s.shop = $1${mine().replace("actor", "s.actor")}${find}
     group by s.shop, s.id order by last_at desc limit 200`, params);
  await logSession("session_list", q ? { q } : {}, rows.length);
  return { rows };
}

/** Keep a conversation under Sessions, or take it off that list again. */
async function keepSession(id: string, keep: boolean) {
  if (keep) {
    // The first answer may still be with the auditor and not recorded yet, so ask the live conversation first.
    const title = conversations.get(own(id))?.asked?.[0] ?? (await owner.query(
      `select question from plumb.answers where shop = $1 and conversation = $${session.role === "owner" ? 2 : 3}${mine()} and forgotten_at is null order by at, id limit 1`, [...who(), id])).rows[0]?.question;
    if (!title) throw new Refused(404, "No such session.");
    await owner.query("insert into plumb.sessions (shop, id, actor, title) values ($1, $2, $3, $4) on conflict do nothing", [session.shop, id, session.actor, title]);
  } else {
    const { rowCount } = await owner.query(`delete from plumb.sessions where shop = $1 and id = $${session.role === "owner" ? 2 : 3}${mine()}`, [...who(), id]);
    if (!rowCount) throw new Refused(404, "No such session.");
  }
  await logSession(keep ? "session_keep" : "session_remove", { conversation: id }, 1);
  return { ok: true };
}

/** The list an answer put on screen, if any: the last show_list call that worked. */
function shownList(calls: { tool: string; input?: unknown; outcome: string }[]): { list: string; search: string } | null {
  const call = calls.filter((c) => c.tool === "show_list" && c.outcome === "ok").at(-1);
  const input = (call?.input ?? {}) as { list?: unknown; search?: unknown };
  return call ? { list: String(input.list ?? ""), search: String(input.search ?? "").trim().slice(0, 100) } : null;
}

async function sessionOne(id: string) {
  const kept = await owner.query(`select title from plumb.sessions where shop = $1 and id = $${session.role === "owner" ? 2 : 3}${mine()}`, [...who(), id]);
  if (!kept.rows.length) throw new Refused(404, "No such session.");
  const { rows } = await owner.query(
    `select id, at, question, answer, tool_calls, verdict, audit from plumb.answers
     where shop = $1 and conversation = $${session.role === "owner" ? 2 : 3}${mine()} and forgotten_at is null order by at, id`, [...who(), id]);
  await logSession("session_open", { conversation: id }, rows.length);
  return { id, exchanges: rows.map((r) => ({ question: r.question, text: r.answer, judged: r.verdict, at: r.at, view: shownList(r.tool_calls ?? []),
    tools: (r.tool_calls ?? []).map((c: { tool: string; outcome: string }) => ({ tool: c.tool, outcome: c.outcome })),
    checked: { id: Number(r.id), verdict: r.audit?.verdict ?? null, problems: r.audit?.problems ?? [] } })) };
}

/** Pick a saved conversation up again: the earlier questions and answers go back in as the conversation so far.
 *  The figures the tools returned back then are not kept, so the earlier answers stand in for them when the
 *  next answer's numbers are traced. Returns null when there is no such conversation for this person. */
async function resume(id: string): Promise<Conversation | null> {
  const { rows } = await owner.query(
    `select id, question, answer, at::text from plumb.answers where shop = $1 and conversation = $${session.role === "owner" ? 2 : 3}${mine()} and forgotten_at is null order by at, id`, [...who(), id]);
  if (!rows.length) return null;
  const talk = newConversation();
  for (const r of rows) {
    talk.messages.push({ role: "user", content: r.question }, { role: "assistant", content: r.answer });
    talk.seen.push(r.question, r.answer);
  }
  // What each was about, so that asking again is still noticed. A database from before this was kept has no such table.
  const noted = await owner.query("select * from plumb.needs where shop = $1 and answer_id = any($2)", [session.shop, rows.map((r) => r.id)]).then((x) => x.rows, () => []);
  talk.needs = rows.flatMap((r) => noted.filter((n) => n.answer_id === r.id).map((n) => ({ question: r.question, need: { need: n.need, result: n.result, reason: n.reason, missing: n.missing, by: n.labelled_by } })));
  talk.turn = rows.length;
  talk.settingSeen = (await lastChange(owner, session.shop, rows.at(-1).at).catch(() => undefined))?.id;
  return talk;
}

/** Everything Plumb knows about one item, for the item panel and the item page. Read with the read-only
 *  login and logged like a tool call. Buying (which names suppliers) is only sent to the owner. Each part
 *  is read on its own, so a part whose view is not there yet comes back empty instead of failing the rest. */
async function readItem(code: string) {
  const one = async (sql: string) => {
    try { return (await reader.query(sql, [session.shop, code])).rows[0] ?? null; } catch { return null; }
  };
  const item = (await reader.query(
    `select item, item_name, category, unit, in_stock, sold_in_window, window_days, selling_speed, days_of_stock_left,
            last_sale, days_since_last_sale, pieces_at_risk, status, upper(split_part(btrim(item_name), ' ', 1)) as family
     from plumb.v_selling_speed where shop = $1 and item = $2`, [session.shop, code])).rows[0];
  await reader.query("select plumb.log_call($1, $2, $3, $4, $5::jsonb, $6, $7)",
    [session.shop, session.actor, session.role, "item_details", JSON.stringify({ item: code }), true, item ? 1 : 0]);
  if (!item) throw new Refused(404, "No such item on the stock list.");
  const owner = session.role === "owner";
  const [advice, trend, sold, price, buying] = await Promise.all([
    one("select advice, suggested_order, at_least from plumb.v_order_advice where shop = $1 and item = $2"),
    one("select sold_window_before, change from plumb.v_trend where shop = $1 and item = $2"),
    one("select times_sold_in_window, sold_since_start, times_sold_since_start from plumb.v_top_sellers where shop = $1 and item = $2"),
    one("select selling_price, price_basis from plumb.v_price_list where shop = $1 and item = $2"),
    owner ? one(`select times_bought, bought, first_purchase, last_purchase, days_since_last_purchase, days_between_purchases,
                        last_supplier, suppliers from plumb.v_reorder_history where shop = $1 and item = $2`) : null,
  ]);
  return { item, advice, trend, sold, price, buying, canSeeBuying: owner };
}

/** The groups a list splits into, such as its categories, with how many rows each holds. Logged like a list. */
async function readGroups(name: string, group = "") {
  const list = LISTS[name];
  if (!list?.groupBy) throw new Refused(404, "This list has no groups.");
  const allowed = !list.ownerOnly || session.role === "owner";
  const log = (rows: number | null) => reader.query("select plumb.log_call($1, $2, $3, $4, $5::jsonb, $6, $7)",
    [session.shop, session.actor, session.role, `groups_${name}`, JSON.stringify(group ? { group } : {}), allowed, rows]);
  if (!allowed) {
    await log(null);
    throw new Refused(403, `The ${session.role} role cannot see this.`);
  }
  const base = `from plumb.${list.from} where shop = $1${list.where ? ` and ${list.where}` : ""}`;
  if (group && list.familyBy) {
    // The families inside one group, biggest first, then how many items belong to none.
    const all = (await reader.query(`select ${list.familyBy} as name, count(*)::int as rows ${base} and ${list.groupBy} = $2 group by 1 order by 2 desc, 1`,
      [session.shop, group])).rows as { name: string; rows: number }[];
    const families = all.filter((f) => f.rows >= FAMILY_MIN && f.name);
    const other = all.filter((f) => !(f.rows >= FAMILY_MIN && f.name)).reduce((n, f) => n + f.rows, 0);
    await log(families.length);
    return { families, other, otherKey: OTHER, total: all.reduce((n, f) => n + f.rows, 0) };
  }
  const { rows } = await reader.query(`select ${list.groupBy} as name, count(*)::int as rows ${base} group by 1 order by 1`, [session.shop]);
  await log(rows.length);
  return { groups: rows };
}

// ---------------------------------------------------------------- Importing
// The owner picks files in the browser. They are held in a private temporary folder, checked, and then
// loaded by the same two programs a person would run by hand: the engine (when the files are a shop's
// own exports and a recipe exists for them) and db/load.py. Nothing reaches the database until the
// owner has seen the check and pressed Import. Afterwards the rows in the files are counted against
// the rows in Plumb, part by part.
const REPO = join(WEB, "..", "..");
// dates: the columns that say which days a part covers, first and last.
const PARTS: Record<string, { file: string; sum: string | null; dates: [string, string] | null }> = {
  items: { file: "items.csv", sum: null, dates: null }, sales: { file: "sales.csv", sum: "quantity", dates: ["date", "date"] },
  purchases: { file: "purchases.csv", sum: "quantity", dates: ["date", "date"] }, stock: { file: "stock.csv", sum: "quantity", dates: ["as_of", "as_of"] },
  stock_rollforward: { file: "stock_rollforward.csv", sum: "closing_qty", dates: ["period_from", "period_to"] },
};
const UPLOAD_LIMIT = 40_000_000, UPLOAD_FILES = 20;
interface Count { rows: number; sum: number | null; from: string | null; to: string | null }
interface Pending { dir: string; standard: string | null; loading?: boolean; inFile: Record<string, Count>; days?: Days[] }
const pendingImports = new Held<Pending>(KEEP, () => session.actor);

function ownerOnly() {
  if (session.role !== "owner") throw new Refused(403, "Only the owner imports data.");
}

/** The records of a CSV file. Quoted fields may hold commas and line breaks. */
function csvRecords(text: string): string[][] {
  const records: string[][] = [];
  let field = "", record: string[] = [], quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { record.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      record.push(field); field = "";
      if (record.length > 1 || record[0] !== "") records.push(record);
      record = [];
    } else field += ch;
  }
  if (field !== "" || record.length) { record.push(field); records.push(record); }
  return records;
}

/** Count the records in a CSV file and add up one column. */
function countCsv(text: string, { sum, dates }: { sum: string | null; dates: [string, string] | null }): Count {
  const rows = readCsv(text);
  const days = (column: string) => rows.map((r) => (r[column] ?? "").slice(0, 10)).filter(Boolean).sort();
  return { rows: rows.length, sum: sum ? rows.reduce((n, r) => n + (Number(r[sum]) || 0), 0) : null,
    from: dates ? days(dates[0])[0] ?? null : null, to: dates ? days(dates[1]).at(-1) ?? null : null };
}

const csvCell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;

/** A CSV file as one object per row, by column name. */
function readCsv(text: string): Record<string, string>[] {
  const [head = [], ...rows] = csvRecords(text.replace(/^\uFEFF/, ""));
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}

async function countInPlumb(part: string): Promise<Count> {
  const { sum, dates } = PARTS[part]!;
  const { rows } = await owner.query(`select count(*) as n${sum ? `, coalesce(sum(${sum}), 0) as total` : ""}${dates ? `, min(${dates[0]})::text as "from", max(${dates[1]})::text as "to"` : ""}
    from plumb.${part} where shop = $1`, [session.shop]);
  return { rows: Number(rows[0].n), sum: sum ? Number(rows[0].total) : null, from: rows[0].from ?? null, to: rows[0].to ?? null };
}

/** What importing these files changes, for the owner to read before pressing Import. Sales and purchases replace only
 *  the days they cover, the same days db/load.py works out: the periods the reports name, or the first to the last line.
 *  Several reports can leave days between them, so the days are a list of stretches. */
interface Days { part: string; first: string; last: string; stretches: [string, string][]; inside: number; outside: number }
async function whatChanges(standard: string, inFile: Record<string, Count>) {
  const read = async (file: string) => existsSync(join(standard, file)) ? readCsv(await readFile(join(standard, file), "utf8")) : [];
  const covers = await read("covers.csv"), days: Days[] = [];
  for (const part of ["sales", "purchases"]) {
    const file = inFile[part], named = covers.filter((r) => r.section === part).map((r): [string, string] => [r.first!, r.last!]);
    if (!file) continue;
    const stretches = named.length ? named : file.from && file.to ? [[file.from, file.to] as [string, string]] : [];
    if (!stretches.length) continue;
    days.push({ part, first: stretches[0]![0], last: stretches.at(-1)![1], stretches, ...await countAround(part, stretches) });
  }
  const bought = days.find((d) => d.part === "purchases");
  const suppliers = bought && !(await read("purchases.csv")).some((r) => r.supplier)
    ? (await owner.query("select count(*)::int as n from plumb.purchases where shop = $1 and supplier is not null and " + ON_DAYS, [session.shop, ...daysOf(bought.stretches)])).rows[0].n : 0;
  // Lines whose item is on no list. The engine leaves them out and says so; in the standard files they would stop the load.
  const unlisted = (await read("unmatched.csv")).map((r) => ({ item: r.item!, rows: Number(r.rows) }));
  const codes = new Set((await read("items.csv")).map((r) => r.item_code));
  for (const r of (await owner.query("select item_code from plumb.items where shop = $1", [session.shop])).rows) codes.add(r.item_code);
  const stops = new Map<string, number>();
  for (const [part, { file }] of Object.entries(PARTS)) {
    if (part !== "items") for (const r of await read(file)) if (!codes.has(r.item!)) stops.set(r.item!, (stops.get(r.item!) ?? 0) + 1);
  }
  const rejected = (await read("issues.csv")).filter((r) => r.rule === "ROW_REJECTED").length;
  return { days, suppliers, unlisted, rejected, stops: [...stops].map(([item, rows]) => ({ item, rows })) };
}

// A line's date is in one of the stretches given as $2 (first days) and $3 (last days).
const ON_DAYS = "exists (select 1 from unnest($2::date[], $3::date[]) as s(a, b) where date between s.a and s.b)";
const daysOf = (stretches: [string, string][]) => [stretches.map((s) => s[0]), stretches.map((s) => s[1])];

/** How many lines Plumb has on these days, and on all other days. */
async function countAround(part: string, stretches: [string, string][]): Promise<{ inside: number; outside: number }> {
  const { rows: [n] } = await owner.query(`select count(*) filter (where ${ON_DAYS})::int as inside,
    count(*) filter (where not ${ON_DAYS})::int as outside from plumb.${part} where shop = $1`, [session.shop, ...daysOf(stretches)]);
  return n;
}

const running = new Set<ChildProcess>(), scratches = new Set<string>(), LONGEST = web ? 10 * 60_000 : 45 * 60_000;      // a large folder of pictures takes a while
/** Run one of the repo's Python programs and collect what it prints. They read files from outside, so they get no password or key;
 *  only the loader is given an address of the database. */
async function run(args: string[], database = ""): Promise<{ code: number; out: string }> {
  const scratch = await mkdtemp(join(tmpdir(), "plumb-work-"));
  scratches.add(scratch);       // what a program puts down while it works is deleted with it
  return new Promise<{ code: number; out: string }>((resolve) => {
    const env = database && !web ? process.env : { ...withoutSecrets(process.env), ...(database && { DATABASE_URL: database }) };
    const child = spawn("python3", args, { cwd: REPO, env: { ...env, TMPDIR: scratch }, detached: true });      // a group of its own, so that what it started stops with it
    running.add(child);
    const late = setTimeout(() => { console.error(`${args[0]} took too long and was stopped.`); end(child); }, LONGEST);
    child.on("close", () => { running.delete(child); clearTimeout(late); });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    child.on("error", (error) => resolve({ code: 1, out: error.message }));
    child.on("close", (code) => resolve(code === null ? { code: 1, out: `${out.slice(-6000)}\nThis took too long and was stopped.` } : { code, out: out.slice(-6000) }));
  }).finally(async () => { await rm(scratch, { recursive: true, force: true }); scratches.delete(scratch); });
}
/** Stop a program and everything it started, such as psql. */
function end(child: ChildProcess) { try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { /* gone already */ } }

/** The end of what a program printed, for the person who sent the files. On the web only its last line: the rest names folders of the server. */
function ending(out: string): string {
  if (!web) return out.slice(-1500);
  console.error(out);
  return out.trim().split("\n").at(-1)!.replace(/(\/[\w.-]+){2,}/g, "...").slice(0, 300);
}

function recipeFor(shop: string): string | null {
  const names = [shop, shop.toLowerCase().replace(/\s+/g, "_"), shop.toLowerCase().replace(/\s+/g, "-")];
  for (const folder of ["recipes/private", "recipes"]) for (const name of names) {
    const path = join(REPO, folder, `${name}.yaml`);
    if (existsSync(path)) return path;
  }
  return null;
}

// ---------------------------------------------------------------- A whole folder at once
// folder_sorter.py looks inside every file and says what it is. Everything the owner sends comes through here first,
// whether it was dropped on Data, on Pictures or as a whole folder, so nobody has to know which file belongs where.
// What is recognised is handed to the two imports below and above.
const FOLDER_FILES = /\.(csv|xlsx|xls|jpe?g|png|webp|gif|bmp|tiff?|heic|heif|zip|pdf)$/i;
const FOLDER_LIMIT = 150_000_000, FOLDER_COUNT = 1000;
interface Sorted { files: { file: string; pile: string }[]; parts: Record<string, { files: string[]; rows: number; days: [string, string][] }>; found: string[]; missing: string[]; recipe: boolean; learn?: { parts: string[]; files: string[] } }
const pendingFolders = new Held<{ dir: string; names: Set<string>; sorted: Sorted | null; drafts?: number; learned?: { dir: string; proven: boolean } }>(KEEP, () => session.actor);

async function sortFolder(dir: string, leave: string[]): Promise<Sorted> {
  const out = join(dir, "out"), list = join(dir, "leave.json");
  await writeFile(list, JSON.stringify(leave));
  const sorter = await run(["folder_sorter.py", join(dir, "in"), out, recipeFor(session.shop) ?? "", list]);
  if (sorter.code !== 0) throw new Refused(400, `The files could not be sorted.\n${ending(sorter.out)}`);
  return JSON.parse(await readFile(join(out, "sorted.json"), "utf8")) as Sorted;
}

// ---------------------------------------------------------------- Reports of a new shop
// layout_learner.py proposes what each column of an unknown report is. A person corrects or confirms it once, sees
// the figures it gives, and then the recipe is saved in recipes/private, which never reaches the public repo.
interface Draft { reports: { key: string; file: string; same_as: string; parts: string[]; questions: unknown[]; for_ai?: Packet | null; columns: { column: string; means: string | null; new_word?: boolean }[] }[]; parts: string[] }

/** The recipe a new layout can be added to: none yet, or one this shop confirmed here. One written by hand is left alone. */
async function learnable(): Promise<{ can: boolean; base: string }> {
  const base = recipeFor(session.shop);
  if (!base) return { can: true, base: "" };
  return { can: /^drafted_by: layout_learner$/m.test(await readFile(base, "utf8")), base };
}

/** The items Plumb already has, as a file for the Python programs. */
async function itemsFile(dir: string): Promise<string> {
  const { rows } = await owner.query("select item_code, item_name from plumb.items where shop = $1", [session.shop]);
  const path = join(dir, "known_items.csv");
  await writeFile(path, ["item_code,item_name", ...rows.map((r) => [r.item_code, r.item_name].map(csvCell).join(","))].join("\n"));
  return path;
}

async function draftLayouts(pending: { dir: string; drafts?: number; learned?: { dir: string; proven: boolean } }, answers: unknown): Promise<Draft> {
  pending.drafts = (pending.drafts ?? 0) + 1;
  const out = join(pending.dir, `learned-${pending.drafts}`), said = join(pending.dir, `answers-${pending.drafts}.json`);
  await writeFile(said, JSON.stringify(answers ?? {}));
  const learner = await run(["layout_learner.py", join(pending.dir, "in"), out, session.shop, said, (await learnable()).base, await itemsFile(pending.dir)]);
  if (learner.code !== 0) throw new Refused(400, `The reports could not be read.\n${ending(learner.out)}`);
  pending.learned = { dir: out, proven: false };
  return JSON.parse(await readFile(join(out, "draft.json"), "utf8")) as Draft;
}

/** Sort, and when a part is missing while there are tables Plumb does not know, see whether they can be learned. */
async function sortAndLook(pending: { dir: string; sorted: Sorted | null }): Promise<Sorted> {
  const sorted = await sortFolder(pending.dir, []);
  const strange = sorted.files.some((f) => (f as { unlearned?: boolean }).unlearned), { can } = await learnable();
  // Plumb's own standard files and a shop's reports are never mixed, so with those in the folder nothing is learned.
  if (strange && can && sorted.missing.length && (sorted.recipe || !sorted.found.length)) {
    const draft = await draftLayouts(pending, {}).catch(() => null), useful = draft?.reports.filter((r) => r.parts.length || r.questions.length || r.for_ai) ?? [];
    if (useful.length) sorted.learn = { parts: draft!.parts, files: useful.map((r) => r.file) };
  }
  return pending.sorted = sorted;
}

/** A name the disk can hold: 200 bytes at most, with its ending kept. */
function shortName(name: string): string {
  const end = extname(name).slice(0, 10);
  let stem = name.slice(0, name.length - extname(name).length);
  if (Buffer.byteLength(name) <= 200) return name;
  const mark = `~${createHash("sha256").update(name).digest("hex").slice(0, 8)}`;      // two long names that differ only at the end stay two files
  while (Buffer.byteLength(stem + mark + end) > 200) stem = [...stem].slice(0, -1).join("");
  return stem + mark + end;
}

/** A path inside the owner's folder, made safe to write: no way up and no hidden names. */
function insidePath(path: string): string {
  return path.split(/[\\/]+/).map((p) => p.normalize("NFC").replace(/[^\p{L}\p{N}_ .()&+,-]/gu, "_")).map(shortName).filter((p) => p && !/^\.+$/.test(p)).join("/");
}

/** Read one uploaded file, as its raw bytes, up to a limit. */
async function bytesOf(req: IncomingMessage, name: string, limit: number): Promise<Buffer> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/octet-stream")) throw new Refused(415, "Send the file as it is.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Refused(413, `${name} is larger than ${limit / 1e6} MB.`);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

// ---------------------------------------------------------------- Product pictures
// The same steps as an import: files are held in a private temporary folder, picture_engine.py reads them and
// reports, and only what the owner saves is kept. Pictures live on this computer in data/<shop>/pictures, one
// file per item code. That folder is git-ignored, so a shop's pictures never reach the public repo.
const PICTURE_FILES = /\.(jpe?g|png|webp|gif|bmp|tiff?|heic|heif|zip|pdf|csv|xlsx)$/i;
const PICTURE_LIMIT = 150_000_000, PICTURE_COUNT = 500;
const pendingPictures = new Held<{ dir: string; checked: boolean }>(KEEP, () => session.actor);
const pictureHome = () => join(REPO, "data", session.shop.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "shop");

async function savedPictures(): Promise<Set<string>> {
  const names = await readdir(join(pictureHome(), "pictures")).catch(() => [] as string[]);
  return new Set(names.filter((n) => n.endsWith(".jpg")).map((n) => n.slice(0, -4)));
}

/** One picture: a saved one (?code=) or one of a check that is still open (?id=&kind=matched|unsure&name=). */
async function pictureFile(url: URL): Promise<Buffer> {
  const plain = (key: string) => { const v = url.searchParams.get(key) ?? ""; return /^[\w-]{1,100}$/.test(v) ? v : ""; };
  const pending = pendingPictures.get(plain("id")), kind = plain("kind");
  const path = plain("code") ? join(pictureHome(), "pictures", `${plain("code")}.jpg`)
    : pending && ["matched", "unsure"].includes(kind) && plain("name") ? join(pending.dir, "out", kind, `${plain("name")}.jpg`) : "";
  if (!path) throw new Refused(404, "No such picture.");
  return readFile(path).catch(() => { throw new Refused(404, "No such picture."); });
}

class Refused extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/** Someone else is writing the same settings, or a load is running: say so instead of showing the database's words. */
const busy = (error: { code?: string }): never => {
  throw ["55P03", "40001", "40P01"].includes(error.code ?? "") ? new Refused(409, "Plumb is busy with your data. Try again in a moment.") : error;
};

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  // A page on another site cannot send JSON here without the browser asking first, and nothing here says yes.
  if (!(req.headers["content-type"] ?? "").startsWith("application/json")) throw new Refused(415, "Send JSON.");
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 20_000) throw new Refused(413, "That is too long.");
  }
  // The sign \0 is one the database cannot keep.
  try { return JSON.parse(text || "{}", (_key, v) => typeof v === "string" ? v.replaceAll("\0", "") : v); } catch { throw new Refused(400, "That is not JSON."); }
}

const routes: Record<string, (req: IncomingMessage, url: URL) => Promise<unknown>> = {
  // Who is asking, and how fresh the data is.
  "GET /api/shop": async () => {
    const overview = await callTool(session, "shop_overview", {});
    // For the lists: every category in one fixed order, so each keeps its colour on every page, and the items that have a picture.
    const { rows } = await owner.query("select distinct lower(btrim(category)) as name from plumb.v_items where shop = $1 and item_kind = 'stock' and category is not null order by 1", [session.shop]).catch(() => ({ rows: [] }));      // colours are a nicety: without them the app still opens
    return { ...session, ...(web && { web: true, support: person().support }), overview: overview.isError ? null : JSON.parse(overview.text)[0] ?? null, categories: rows.map((r) => r.name), pictures: [...await savedPictures()] };
  },

  // The suggestions: what is worth looking at today. No AI: they come from the same tool the assistant calls
  // (role-checked, audited), so the figures in the boxes and in an answer cannot differ. Worked out fresh each time,
  // nothing is stored. The one this person keeps asking about may stand first (order.ts); an answer keeps the usual order.
  "GET /api/briefing": async () => {
    const read = await callTool(session, "todays_suggestions", {});
    if (read.isError) throw new Error(read.text);
    const lines = (JSON.parse(read.text) as { kind: string; list: string }[]).filter((r) => r.kind === "suggestion");
    // The order is a nicety: when it cannot be worked out, such as in a database from before, the usual one stands.
    const first = await Promise.all([askedLately(owner, session.shop, session.actor, session.role), fixedFor(owner, session.shop, session.actor)])
      .then(([asked, fixed]) => firstFor(lines.map((l) => l.list), asked, fixed)).catch(() => null);
    return { lines: first ? [...lines.filter((l) => l.list === first.list), ...lines.filter((l) => l.list !== first.list)] : lines, first };
  },

  // The supplier's delivery time. Everyone may see it. With ?days=21 the owner sees what would change; nothing is saved.
  "GET /api/delivery": async (_req, url) => {
    const now = await current(owner, session.shop);
    if (!now) throw new Refused(404, "Plumb has no data for this shop yet. Bring it in first.");
    if (!url.searchParams.has("days")) return { ...now, least: LEAST_DAYS, most: MOST_DAYS, mayChange: session.role === "owner" };
    if (session.role !== "owner") throw new Refused(403, "Only the owner can change the delivery time.");
    const days = readDays(url.searchParams.get("days"));
    if (days === null) throw new Refused(400, `Give a whole number of days from ${LEAST_DAYS} to ${MOST_DAYS}.`);
    return preview(owner, session.shop, days).catch(busy);
  },
  "POST /api/delivery": async (req) => {
    if (session.role !== "owner") throw new Refused(403, "Only the owner can change the delivery time.");
    const input = await body(req), to = input?.back === true ? "back" : readDays(input?.days);
    if (to === null) throw new Refused(400, `Give a whole number of days from ${LEAST_DAYS} to ${MOST_DAYS}.`);
    await change(owner, session.shop, session.actor, to).catch(busy);
    return { ok: true };
  },

  // What this person asked about lately and what they put back, for What Plumb learned.
  "GET /api/order": async () => {
    const [asked, fixed] = await Promise.all([askedLately(owner, session.shop, session.actor, session.role), fixedFor(owner, session.shop, session.actor)]).catch(() => [[], []] as [[], []]);
    const served = new Set(Object.values(SERVES));
    return { asked: asked.filter((a) => served.has(a.need)), fixed, enough: enoughDays(), look_back: LOOK_BACK_DAYS };
  },
  // Put a subject back in its usual place, or let Plumb move it again. It counts for the person who asks, nobody else.
  "POST /api/order": async (req) => {
    const input = await body(req), need = String(input?.need ?? ""), usual = input?.usual ?? true;
    if (!Object.values(SERVES).includes(need) || typeof usual !== "boolean") throw new Refused(400, "Say which subject.");
    await owner.query(usual ? "insert into plumb.usual_order (shop, actor, need) values ($1, $2, $3) on conflict do nothing"
      : "delete from plumb.usual_order where shop = $1 and actor = $2 and need = $3", [session.shop, session.actor, need]);
    await owner.query("select plumb.log_call($1, $2, $3, $4, $5::jsonb, true, 1)", [session.shop, session.actor, session.role, usual ? "order_put_back" : "order_let_move", JSON.stringify({ need })]);
    return { ok: true };
  },

  // One question. The answer goes back at once; the checks and the auditor finish afterwards.
  "POST /api/ask": async (req) => {
    const input = await body(req);
    const question = String(input.question ?? "").trim();
    if (!question || question.length > 1000) throw new Refused(400, "Ask one question, up to 1,000 characters.");
    const asked = typeof input.conversation === "string" ? input.conversation.slice(0, 60) : "";
    // A conversation this server still holds goes on as it is. One from Sessions is picked up again from
    // what was saved. Anything else starts a new one.
    await countQuestion(owner, session.shop, session.actor, limits);
    const talk = conversations.get(own(asked)) ?? (asked ? await resume(asked) : null) ?? newConversation();
    const id = talk.turn > 0 || conversations.has(own(asked)) ? asked : randomUUID();
    remember(conversations, own(id), talk);
    // The delivery time may have changed since the last answer here, also through another window or before a restart.
    const changed = await lastChange(owner, session.shop).catch(() => undefined);
    if (changed && talk.turn > 0 && changed.id !== talk.settingSeen) talk.notice = `The owner has set the delivery time to ${changed.to} days. Order quantities, statuses and days given earlier in this conversation are out of date: call the tools again before giving any.`;
    talk.settingSeen = changed?.id;
    const language = input.language === "id" ? "id" : "en";
    const a = await answer(ai, session, talk, question, language);
    const token = randomUUID(), held = own(token);
    remember(checks, held, "pending");
    checkAndSave(ai, session, talk, a, language, ASKED_HOW.find((h) => h === input.how) ?? "typed")
      .then(async (checked) => {
        // File the saved answer under its conversation, so a kept session can show the questions together.
        if (checked.id) await owner.query("update plumb.answers set conversation = $1 where id = $2 and shop = $3", [id, checked.id, session.shop])
          .catch((error) => console.error(`Answer ${checked.id} was not filed under its session: ${(error as Error).message}`));
        checks.set(held, checked);
      })
      .catch((error) => checks.set(held, { id: null, flags: [], untraced: [], audit: null, notSaved: (error as Error).message }));
    return { conversation: id, text: a.text, stopped: a.stopped, next: a.next.map((n) => n.question), word: a.word, view: shownList(a.calls), tools: a.calls.map((c) => ({ tool: c.tool, outcome: c.outcome })), check: token };
  },

  // One tap about yesterday's order advice, at most once a day and only for the owner (followup.ts).
  "GET /api/followup": async () => ({ ask: session.role === "owner" ? await followupFor(owner, session.shop, session.actor) : null }),
  "POST /api/followup": async (req) => {
    if (session.role !== "owner") throw new Refused(403, "Only the owner is asked this.");
    const input = await body(req), id = Number(input.id), did = String(input.did ?? "");
    if (!Number.isInteger(id) || !(DID as readonly string[]).includes(did)) throw new Refused(400, "Say what you did, and about which advice.");
    if (!await saveFollowup(owner, session.shop, session.actor, id, did)) throw new Refused(404, "This was answered already.");
    await reader.query("select plumb.log_call($1, $2, $3, 'followup', $4::jsonb, true, 1)", [session.shop, session.actor, session.role, JSON.stringify({ answer: id, did })]);
    return { ok: true };
  },

  // What the shop has given Plumb so far: counts per kind of data and when each part was last loaded.
  // Counts and dates only, so any role may see it. The page works out the milestones from these.
  "GET /api/progress": async () => {
    const one = (sql: string) => `(select ${sql} and shop = $1)`;
    const { rows: [have] } = await owner.query(`select
      ${one("count(*)::int from plumb.items where true")} as items,
      ${one("count(*)::int from plumb.items where category is not null")} as with_category,
      ${one("count(*)::int from plumb.items where item_kind = 'stock'")} as stock_items,
      ${one("count(*)::int from plumb.items where item_kind = 'stock' and selling_price is not null")} as with_price,
      ${one("count(*)::int from plumb.sales where true")} as sales,
      ${one("max(date)::text from plumb.sales where true")} as sales_to,
      ${one("min(date)::text from plumb.sales where true")} as sales_from,
      ${one("min(date)::text from plumb.purchases where true")} as purchases_from,
      ${one("min(period_from)::text from plumb.stock_rollforward where true")} as movements_from,
      ${one("max(period_to)::text from plumb.stock_rollforward where true")} as movements_to,
      ${one("count(*)::int from plumb.sales where amount_includes_ppn <> 'unknown'")} as tax_known,
      ${one("count(*)::int from plumb.purchases where true")} as purchases,
      ${one("max(date)::text from plumb.purchases where true")} as purchases_to,
      ${one("count(*)::int from plumb.purchases where supplier is not null")} as with_supplier,
      ${one("count(*)::int from plumb.stock where true")} as stock,
      ${one("max(as_of)::text from plumb.stock where true")} as stock_as_of,
      ${one("count(*)::int from plumb.stock where count_type = 'physical_count'")} as counted,
      ${one("count(*)::int from plumb.stock_rollforward where true")} as movements`, [session.shop]);
    const loads = await owner.query("select section, max(loaded_at) as last_loaded from plumb.loads where shop = $1 group by section", [session.shop]);
    await reader.query("select plumb.log_call($1, $2, $3, $4, $5::jsonb, $6, $7)", [session.shop, session.actor, session.role, "import_progress", "{}", true, 1]);
    return { have, loaded: Object.fromEntries(loads.rows.map((r) => [r.section, r.last_loaded])), now: new Date().toISOString() };
  },

  // One part of what Plumb holds, close up: the days it covers and what is in it. ?part=sales
  // Counts, dates and item names only, no money and no suppliers, so any role may see it.
  "GET /api/held": async (_req, url) => {
    const part = url.searchParams.get("part") ?? "";
    if (!PARTS[part]) throw new Refused(404, "No such part.");
    const all = async (sql: string) => (await owner.query(sql, [session.shop])).rows;
    const out: Record<string, unknown> = {};
    if (part === "sales" || part === "purchases") {
      [out.facts] = await all(`select min(date)::text as "from", max(date)::text as "to", count(*)::int as lines, count(distinct document_no)::int as documents,
        count(distinct item)::int as items, count(*) filter (where line_type = 'return')::int as returns, count(distinct date)::int as days from plumb.${part} where shop = $1`);
      [out.gap] = await all(`select before::text as "from", date::text as "to", date - before - 1 as days
        from (select date, lag(date) over (order by date) as before from (select distinct date from plumb.${part} where shop = $1) d) g where date - before > 1 order by 3 desc, 1 desc limit 1`);
      out.months = await all(`select m::date::text as month, (select count(*)::int from plumb.${part} where shop = $1 and date >= m and date < m + interval '1 month') as lines
        from generate_series((select date_trunc('month', min(date)) from plumb.${part} where shop = $1), (select max(date) from plumb.${part} where shop = $1), interval '1 month') m order by m`);
      out.items = await all(`select t.item, i.item_name, i.category, i.item_kind, count(*)::int as lines, min(t.date)::text as "from", max(t.date)::text as "to"
        from plumb.${part} t join plumb.items i on i.shop = t.shop and i.item_code = t.item where t.shop = $1 group by 1, 2, 3, 4 order by i.item_name`);
    } else if (part === "stock") {
      [out.facts] = await all(`select max(as_of)::text as "to", max(as_of)::text as "from", count(*)::int as items, count(*) filter (where quantity > 0)::int as in_stock,
        count(*) filter (where quantity = 0)::int as none_left, count(*) filter (where quantity < 0)::int as below_zero from plumb.stock where shop = $1 and as_of = (select max(as_of) from plumb.stock where shop = $1)`);
      out.items = await all(`select s.item, i.item_name, i.category, i.item_kind, i.unit, s.quantity::float as quantity from plumb.stock s join plumb.items i on i.shop = s.shop and i.item_code = s.item
        where s.shop = $1 and s.as_of = (select max(as_of) from plumb.stock where shop = $1) order by i.item_name`);
    } else if (part === "stock_rollforward") {
      [out.facts] = await all(`select min(period_from)::text as "from", max(period_to)::text as "to", count(*)::int as items, count(*) filter (where adjustment_qty <> 0)::int as adjusted from plumb.stock_rollforward where shop = $1`);
      out.items = await all(`select r.item, i.item_name, i.category, i.item_kind, i.unit, r.closing_qty::float as quantity from plumb.stock_rollforward r join plumb.items i on i.shop = r.shop and i.item_code = r.item where r.shop = $1 order by i.item_name`);
    } else {
      [out.facts] = await all(`select count(*)::int as items, count(*) filter (where item_kind = 'service')::int as services, count(*) filter (where category is null)::int as no_category,
        count(*) filter (where item_kind = 'stock' and selling_price is null)::int as no_price, count(distinct category)::int as categories from plumb.items where shop = $1`);
      out.items = await all("select item_code as item, item_name, category, item_kind from plumb.items where shop = $1 order by item_name");
    }
    await reader.query("select plumb.log_call($1, $2, $3, $4, $5::jsonb, $6, $7)", [session.shop, session.actor, session.role, "held_part", JSON.stringify({ part }), true, (out.items as unknown[]).length]);
    return out;
  },

  // How accurate Ask Plumb has been: the last test runs, what the automatic checks and the auditor said about
  // real answers, how often the auditor agrees with a person, and the answers waiting for a person to read.
  // Owner only, because it shows every question asked in the shop.
  "GET /api/accuracy": async (_req, url) => {
    if (session.role !== "owner") throw new Refused(403, `The ${session.role} role cannot see this.`);
    const all = url.searchParams.get("all") === "1";
    const waiting = "eval_id is null and verdict is distinct from 'right' and (verdict = 'wrong' or cardinality(flags) > 0) and forgotten_at is null";
    const { rows: [totals] } = await owner.query(
      `select count(*)::int as answers, count(*) filter (where cardinality(flags) = 0)::int as clean,
              count(*) filter (where audit->>'verdict' = 'supported')::int as supported,
              count(*) filter (where audit->>'verdict' = 'not supported')::int as not_supported,
              count(*) filter (where audit->>'verdict' = 'cannot tell')::int as cannot_tell,
              count(*) filter (where audit is null)::int as not_audited,
              count(*) filter (where verdict = 'right')::int as "right", count(*) filter (where verdict = 'wrong')::int as wrong,
              count(*) filter (where eval_id is not null)::int as tests, count(*) filter (where ${waiting})::int as waiting
       from plumb.answers where shop = $1`, [session.shop]);
    const { rows: [agreement] } = await owner.query(
      `select count(*)::int as judged,
              count(*) filter (where (verdict = 'right') = (audit->>'verdict' = 'supported'))::int as agreed,
              count(*) filter (where verdict = 'wrong' and audit->>'verdict' = 'supported')::int as missed,
              count(*) filter (where verdict = 'right' and audit->>'verdict' <> 'supported')::int as false_alarms
       from plumb.answers where shop = $1 and verdict is not null and audit is not null`, [session.shop]);
    const { rows: flags } = await owner.query(
      `select flag, count(*)::int as n from plumb.answers, unnest(flags) as flag where shop = $1 group by 1 order by 2 desc, 1`, [session.shop]);
    const { rows: weeks } = await owner.query(
      `select date_trunc('week', at at time zone 'Asia/Jakarta')::date::text as week, count(*)::int as answers, count(*) filter (where cardinality(flags) = 0)::int as clean,
              count(*) filter (where verdict = 'wrong')::int as wrong
       from plumb.answers where shop = $1 group by 1 order by 1 desc limit 12`, [session.shop]);
    const { rows } = await owner.query(
      `select id, at, actor, role, turn, question, answer, tool_calls, flags, untraced, verdict, note, eval_id, audit
       from plumb.answers where shop = $1 and forgotten_at is null ${all ? "" : `and ${waiting}`} order by ${all ? "" : "(verdict is null) desc, "}id desc limit 200`, [session.shop]);
    // Test runs are files written by evals/run.py, not rows: a run happens on the command line.
    const folder = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "evals", "reports");
    const mineOnly = `${session.shop.replace(/ /g, "-")}-`;
    const runs: unknown[] = [];
    if (existsSync(folder)) {
      const names = (await readdir(folder)).filter((n) => n.startsWith(mineOnly) && n.endsWith(".json")).sort().reverse().slice(0, 20);
      for (const name of names) {
        try {
          const run = JSON.parse(await readFile(join(folder, name), "utf8"));
          if (run.shop === session.shop) runs.push(run);
        } catch { /* a half-written file is skipped */ }
      }
    }
    await reader.query("select plumb.log_call($1, $2, $3, $4, $5::jsonb, $6, $7)",
      [session.shop, session.actor, session.role, "accuracy", JSON.stringify(all ? { all: true } : {}), true, rows.length]);
    return { totals, agreement, flags, weeks: weeks.reverse(), runs,
      rows: rows.map((r) => ({ ...r, id: Number(r.id), audit: r.audit ? { verdict: r.audit.verdict, problems: r.audit.problems ?? [] } : null })) };
  },

  // One week of real questions, counted (week.ts): what came up, how much got a full answer, and what to read first.
  "GET /api/week": async (_req, url) => {
    if (session.role !== "owner") throw new Refused(403, `The ${session.role} role cannot see this.`);
    const week = await weekOf(owner, session.shop, url.searchParams.get("week"));
    await reader.query("select plumb.log_call($1, $2, $3, $4, $5::jsonb, $6, $7)", [session.shop, session.actor, session.role, "week", JSON.stringify({ week: week.week }), true, week.read.length + week.decided.length]);
    return week;
  },

  // Changes to how Plumb talks, for every shop (playbook.ts). A yes ends in a commit, so this is only for the copy of
  // Plumb that has its git folder: a shop's own owner never sees it.
  "GET /api/changes": async () => {
    if (session.role !== "owner" || !DEVELOPER) return { changes: [] };
    const book = readPlaybook(), [names, rows] = await Promise.all([shopNames(), savedRows(owner, session.shop)]);
    const changes = readChanges(session.shop);
    // a line that waits or is in use answers the miss; one turned down or taken back leaves room for another
    const misses = notice(rows).map((m) => ({ ...m, line: changes.filter((c) => c.miss === m.key).some((c) => !c.decided || c.decided === "yes") }));
    return { misses, changes: changes.map((c) => ({ ...c, word: c.part === "columnWords" ? wordOf(c.line ?? c.was) : null })).map((c) => {
      if (c.decided) return { ...c, state: c.decided, result: null, may_undo: c.decided === "yes" && !problem(undone(c), partFile(c.part)),
        since: c.decided === "yes" && c.miss ? since(rows, c.miss, c.decided_at!) : null };
      const result = readResult(c.id, session.shop), wrong = problem(c, partFile(c.part), names);
      return { ...c, state: wrong ? "wrong" : verdict(c, result, book), wrong, result, print: fingerprint(c, book) };
    }) };
  },
  "POST /api/changes": async (req) => {
    if (session.role !== "owner" || !DEVELOPER) throw new Refused(403, "This copy of Plumb cannot change how Plumb talks.");
    const input = await body(req), answer = input?.answer as "yes" | "no" | "back";
    if (deciding) throw new Refused(409, "Another answer is being saved. Open the page again.");
    deciding = true;      // one at a time: two presses at once would write the line twice
    try {
      const change = readChanges(session.shop).find((c) => c.id === input?.id);
      if (!change || !["yes", "no", "back"].includes(answer)) throw new Refused(400, "Say which change, and yes or no.");
      if (answer === "back" ? change.decided !== "yes" : change.decided) throw new Refused(409, "This change was already decided. Open the page again.");
      const wrong = answer === "no" ? null : problem(answer === "back" ? undone(change) : change, partFile(change.part), answer === "yes" ? await shopNames() : []);
      if (wrong) throw new Refused(409, wrong);
      // what the person saw is what goes in: the same line, on the same text, that was tested
      if (answer === "yes" && (input.print !== fingerprint(change, readPlaybook()) || verdict(change, readResult(change.id, session.shop), readPlaybook()) !== "ready"))
        throw new Refused(409, "This change has no good test for the text as it is now. Test it again first.");
      await owner.query("select plumb.log_call($1, $2, $3, $4, $5::jsonb, true, 1)", [session.shop, session.actor, session.role, `playbook_${answer}`, JSON.stringify({ change: change.id, part: change.part })]);
      decide(change, answer);
      return { ok: true };
    } finally { deciding = false; }
  },

  // Try a word for a column: it asks no AI and takes under a minute, so the page can do it.
  "POST /api/changes/test": async (req) => {
    if (session.role !== "owner" || !DEVELOPER) throw new Refused(403, "This copy of Plumb cannot change how Plumb talks.");
    const id = (await body(req))?.id, wanted = readChanges(session.shop).find((c) => c.id === id);
    if (wanted?.part !== "columnWords" || wanted.decided) throw new Refused(404, "This change is no longer waiting. Open the page again.");
    if (testing) throw new Refused(409, "Another word is being tried. Wait for that one first.");
    testing = true;
    try {
      const done = await run(["evals/compare.py", wanted.id, session.shop]);
      if (done.code !== 0) throw new Refused(400, done.out.trim().split("\n").at(-1) || "The test could not run.");
      return { ok: true };
    } finally { testing = false; }
  },

  // Draft one line against something that keeps going wrong (notice.ts). It only waits: the tests and a person come after.
  "POST /api/changes/suggest": async (req) => {
    if (session.role !== "owner" || !DEVELOPER) throw new Refused(403, "This copy of Plumb cannot change how Plumb talks.");
    const input = await body(req);
    if (suggesting) throw new Refused(409, "Plumb is already thinking of a line. Wait for that one first.");
    suggesting = true;
    try {
      const miss = notice(await savedRows(owner, session.shop)).find((m) => m.key === input?.key), before = readChanges(session.shop).filter((c) => c.miss === input?.key);
      if (!miss || miss.what !== "line") throw new Refused(404, "This no longer comes up often enough. Open the page again.");
      if (before.some((c) => !c.decided || c.decided === "yes")) throw new Refused(409, "There is already a line for this.");
      let made: Awaited<ReturnType<typeof suggestLine>>;
      try { made = await suggestLine(ai, miss, readPlaybook(), session.shop, await shopNames(), before.map((c) => c.line!).filter(Boolean)); }
      catch (error) { if (error instanceof LimitReached) throw error; throw new Refused(502, spoken(error)); }
      if (typeof made === "string") throw new Refused(422, made);
      keep(made);
      await owner.query("select plumb.log_call($1, $2, $3, $4, $5::jsonb, true, 1)", [session.shop, session.actor, session.role, "playbook_suggest", JSON.stringify({ change: made.id, part: made.part })]);
      return { ok: true };
    } finally { suggesting = false; }
  },

  // The kept sessions, newest first. ?q= searches the questions and answers.
  "GET /api/sessions": async (_req, url) => sessionList((url.searchParams.get("q") ?? "").trim().slice(0, 100)),
  // One of them, every question and answer in order. ?id=
  "GET /api/sessions/one": async (_req, url) => sessionOne((url.searchParams.get("id") ?? "").slice(0, 60)),
  "POST /api/sessions": async (req) => {
    const input = await body(req);
    return keepSession(String(input.id ?? "").slice(0, 60), input.keep !== false);
  },

  // The shop's own words (words.ts). Kept only when the owner says yes, and ended, not erased, when they take one back.
  "GET /api/words": async () => ({ words: (await reader.query("select id::int, said, item, item_name, name_now, holds, learned_at from plumb.v_shop_words where shop = $1 and kind = 'word' order by learned_at desc, id desc", [session.shop]).catch(() => ({ rows: [] }))).rows, mayChange: session.role === "owner" }),

  // yes: the word means that item from now on, in place of anything it meant before. no: do not ask about it again.
  "POST /api/words": async (req) => {
    if (session.role !== "owner") throw new Refused(403, "Only the owner can teach Plumb a word.");
    const input = await body(req), said = tidyWord(String(input.said ?? "")), code = String(input.item ?? ""), yes = input.yes !== false;
    const items = await itemsOf(session.shop), item = items.find((i) => i.code === code);
    if (!item || clash(said, code, items)) throw new Refused(400, "Plumb cannot use that word for this item.");
    const talk = typeof input.conversation === "string" ? input.conversation.slice(0, 60) : null;
    // One step, one at a time for a shop, so there is never a moment with two meanings, or with none when the new one cannot be saved.
    const client = await owner.connect();
    try {
      await client.query("begin");
      await client.query("select pg_advisory_xact_lock(hashtext('plumb words ' || $1))", [session.shop]);
      await client.query(`update plumb.shop_notes set ended_at = now(), ended_by = $3 where shop = $1 and lower(said) = lower($2) and ended_at is null${yes ? "" : " and kind = 'declined'"}`, [session.shop, said, session.actor]);
      const { rows: [held] } = await client.query("select count(*)::int as n from plumb.shop_notes where shop = $1 and kind = 'word' and ended_at is null", [session.shop]);
      if (yes && held.n >= MAX_WORDS) throw new Refused(400, "Plumb already remembers as many words as it can. Forget one first.");
      await client.query("insert into plumb.shop_notes (shop, kind, said, item, item_name, learned_by, conversation) values ($1, $2, $3, $4, $5, $6, $7)", [session.shop, yes ? "word" : "declined", said, code, item.name, session.actor, talk]);
      await client.query("select plumb.log_call($1, $2, 'owner', $3, $4::jsonb, true, 1)", [session.shop, session.actor, yes ? "word_learned" : "word_declined", JSON.stringify({ said, item: code })]);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    return { ok: true };
  },

  "POST /api/words/forget": async (req) => {
    if (session.role !== "owner") throw new Refused(403, "Only the owner can take a word back.");
    const id = Number((await body(req)).id);
    if (!Number.isInteger(id)) throw new Refused(400, "Say which word.");
    const { rowCount } = await owner.query("update plumb.shop_notes set ended_at = now(), ended_by = $3 where shop = $1 and id = $2 and ended_at is null", [session.shop, id, session.actor]);
    if (!rowCount) throw new Refused(404, "No such word.");
    await owner.query("select plumb.log_call($1, $2, 'owner', 'word_forgotten', $3::jsonb, true, 1)", [session.shop, session.actor, JSON.stringify({ id })]);
    return { ok: true };
  },

  "GET /api/checked": async (_req, url) => {
    const found = checks.get(own(url.searchParams.get("token") ?? ""));
    if (!found) throw new Refused(404, "No such answer.");
    if (found === "pending") return { ready: false };
    return { ready: true, id: found.id, flags: found.flags, verdict: found.audit?.verdict ?? null, problems: found.audit?.problems ?? [], saved: found.saved ?? null, told: found.told ?? null };
  },

  "POST /api/judge": async (req) => {
    const input = await body(req);
    const verdict = input.verdict;
    if (verdict !== "right" && verdict !== "wrong") throw new Refused(400, "Say right or wrong.");
    const note = String(input.note ?? "").trim().slice(0, 500) || null;
    // Staff judge their own answers; the owner may judge any. An answer's number is easy to guess.
    if (session.role !== "owner" && !(await owner.query("select 1 from plumb.answers where shop = $1 and id = $2 and actor = $3", [session.shop, Number(input.id) || 0, session.actor])).rowCount) throw new Refused(404, "No such answer.");
    if (!(await judge(session, Number(input.id), verdict, note))) throw new Refused(404, "No such answer.");
    return { ok: true };
  },

  // The standing lists. Same tools the assistant uses, so the role check and the audit entry apply here too.
  "POST /api/tool": async (req) => {
    const input = await body(req);
    const name = String(input.name ?? "");
    if (!TOOLS.some((t) => t.name === name)) throw new Refused(404, "No such list.");
    const result = await callTool(session, name, (input.input ?? {}) as Record<string, unknown>);
    if (result.refused) throw new Refused(403, `The ${session.role} role cannot see this.`);
    if (result.isError) throw new Refused(400, result.text);
    return { rows: JSON.parse(result.text) };
  },

  // One page of a table. ?list=sales&page=2&q=oak
  "GET /api/data": async (_req, url) =>
    readList(url.searchParams.get("list") ?? "", Number(url.searchParams.get("page") ?? 1) || 1, (url.searchParams.get("q") ?? "").trim().slice(0, 100),
      false, (url.searchParams.get("group") ?? "").slice(0, 200), (url.searchParams.get("family") ?? "").slice(0, 200),
      Object.fromEntries([...url.searchParams].filter(([k, v]) => k.startsWith("f_") && v).map(([k, v]) => [k.slice(2), v.slice(0, 200)]))),
  // One item's details. ?code=200101
  "GET /api/item": async (_req, url) => readItem((url.searchParams.get("code") ?? "").slice(0, 100)),
  // The groups of a list, for the bar above it. ?list=items  With &group=, the families inside that group.
  "GET /api/groups": async (_req, url) => readGroups(url.searchParams.get("list") ?? "", (url.searchParams.get("group") ?? "").slice(0, 200)),

  // One file of an import, sent as its raw bytes. ?id= groups the files of one import; leave it out to start one.
  "POST /api/import/file": async (req, url) => {
    ownerOnly();
    if (!(req.headers["content-type"] ?? "").startsWith("application/octet-stream")) throw new Refused(415, "Send the file as it is.");
    const name = shortName(basename(url.searchParams.get("name") ?? "").replace(/[^\w .()&+,-]/g, "_"));
    if (!/\.(csv|xlsx|xls)$/i.test(name)) throw new Refused(400, "Plumb reads .csv, .xlsx and .xls files.");
    let id = url.searchParams.get("id") ?? "";
    if (!pendingImports.get(id)) {
      id = randomUUID();
      const dir = await mkdtemp(join(tmpdir(), "plumb-import-"));
      await mkdir(join(dir, "in"));
      await pendingImports.put(id, { dir, standard: null, inFile: {} });
    }
    const pending = pendingImports.get(id)!;
    if ((await readdir(join(pending.dir, "in"))).length >= UPLOAD_FILES) throw new Refused(400, `One import can hold ${UPLOAD_FILES} files.`);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > UPLOAD_LIMIT) throw new Refused(413, "That file is larger than 40 MB.");
      chunks.push(chunk as Buffer);
    }
    if (pendingImports.get(id) !== pending) throw new Refused(404, "Choose the files again.");      // used or gone while this one was still coming in
    await writeFile(join(pending.dir, "in", name), Buffer.concat(chunks));
    pending.standard = null;                       // a new file means the check must be run again
    return { id, name, bytes: size };
  },

  // Read the files and say what an import would do. Nothing is written to the database here.
  "POST /api/import/check": async (req) => {
    ownerOnly();
    const pending = pendingImports.get(String((await body(req)).id ?? ""));
    if (!pending) throw new Refused(404, "Choose the files again.");
    const source = join(pending.dir, "in");
    const files = await readdir(source);
    if (!files.length) throw new Refused(400, "Choose at least one file.");
    const known = new Set(Object.values(PARTS).map((p) => p.file));
    let standard = source, report: string | null = null;
    if (!files.every((f) => known.has(f) || f === "covers.csv")) {
      const recipe = recipeFor(session.shop);
      if (!recipe) throw new Refused(400, `These are not Plumb's standard files (${[...known].join(", ")}), and there is no recipe for ${session.shop} yet to read them.`);
      standard = join(pending.dir, "out");
      await rm(standard, { recursive: true, force: true });
      await mkdir(standard);
      // A report on its own names its items, so the engine gets the item list Plumb already has.
      const list = await itemsFile(pending.dir);
      const engine = await run(["plumb_engine.py", "shopping_list.yaml", recipe, source, standard, list]);
      report = engine.out;
      if (engine.code === 3) return { needs: "items" };   // the other reports only name the items
      if (engine.code !== 0 || !(await readdir(standard)).some((f) => known.has(f))) throw new Refused(400, `The files could not be read with this shop's recipe.\n${ending(engine.out)}`);
    }
    const loadable = await run(["db/load.py", "--check", session.shop, standard]);
    if (loadable.code !== 0) throw new Refused(400, ending(loadable.out));
    pending.inFile = {};
    const parts = [];
    for (const [part, { file }] of Object.entries(PARTS)) {
      const path = join(standard, file);
      const inFile = existsSync(path) ? countCsv(await readFile(path, "utf8"), PARTS[part]!) : null;
      if (inFile) pending.inFile[part] = inFile;
      parts.push({ part, file: inFile ? file : null, inFile, now: await countInPlumb(part) });
    }
    const whole = Object.keys(pending.inFile).length === Object.keys(PARTS).length;
    if (!pending.inFile.items && !parts[0]!.now.rows) return { needs: "items" };   // the other reports only name the items
    const changes = await whatChanges(standard, pending.inFile);
    pending.days = changes.days;
    pending.standard = changes.stops.length ? null : standard;      // the database would refuse these lines, so the import is not offered
    return { parts, report, changes, merge: Boolean(pending.inFile.items) && !whole };
  },

  // Load the checked files, then count what is in Plumb against what was in the files.
  "POST /api/import/run": async (req) => {
    ownerOnly();
    const id = String((await body(req)).id ?? "");
    const pending = pendingImports.get(id);
    if (!pending?.standard) throw new Refused(400, "Check the files first.");
    if (pending.loading) throw new Refused(409, "This import is already running.");
    pending.loading = true;
    try {
      const load = await run(["db/load.py", ...(web ? ["--data-only"] : []), session.shop, pending.standard], web?.loader ?? process.env.DATABASE_URL);
      if (load.code !== 0) throw new Refused(400, load.out.includes("the new data is in") ? "The new data is in, but Plumb could not finish checking it. Import the same files again to be sure." : `Nothing was changed. The load stopped:\n${ending(load.out)}`);
      const parts = [];
      for (const [part, inFile] of Object.entries(pending.inFile)) {
        const inPlumb = await countInPlumb(part), day = pending.days?.find((d) => d.part === part);
        let same: boolean, merged = false, kept = 0;
        if (day) {
          // The days in the file must hold exactly the file's lines, and every other day what it held before.
          const { rows: [now] } = await owner.query(`select count(*)::int as n, coalesce(sum(quantity), 0) as total from plumb.${part} where shop = $1 and ${ON_DAYS}`, [session.shop, ...daysOf(day.stretches)]);
          kept = (await countAround(part, day.stretches)).outside;
          same = now.n === inFile.rows && Math.abs(Number(now.total) - (inFile.sum ?? 0)) < 1e-6 && kept === day.outside;
        } else if (part === "items") {
          merged = inPlumb.rows !== inFile.rows;       // items the file leaves out stay while a line still points at them
          same = inPlumb.rows >= inFile.rows;
        } else same = inPlumb.rows === inFile.rows && (inFile.sum === null || Math.abs((inPlumb.sum ?? 0) - inFile.sum) < 1e-6);
        parts.push({ part, inFile, inPlumb, same, merged, kept });
      }
      await owner.query("select plumb.log_call($1, $2, 'owner', 'import_data', $3::jsonb, true, $4)",
        [session.shop, session.actor, JSON.stringify(Object.fromEntries(parts.map((p) => [p.part, p.inFile.rows]))), parts.reduce((n, p) => n + p.inPlumb.rows, 0)]);
      await pendingImports.done(id);
      return { parts, same: parts.every((p) => p.same) };
    } finally { pending.loading = false; }
  },

  // One file of a folder. ?name= is its path inside the folder, ?id= groups the files of one folder.
  "POST /api/folder/file": async (req, url) => {
    ownerOnly();
    const name = insidePath(url.searchParams.get("name") ?? "");
    if (Buffer.byteLength(name) > 900) throw new Refused(400, "That file is in too many folders inside each other.");
    if (!FOLDER_FILES.test(name) || basename(name).startsWith(".")) throw new Refused(400, `Plumb cannot read ${name || "that file"}.`);
    let id = url.searchParams.get("id") ?? "";
    if (!pendingFolders.get(id)) {
      id = randomUUID();
      const dir = await mkdtemp(join(tmpdir(), "plumb-folder-"));
      await mkdir(join(dir, "in"));
      await pendingFolders.put(id, { dir, names: new Set<string>(), sorted: null });
    }
    const pending = pendingFolders.get(id)!;
    if (pending.names.size >= FOLDER_COUNT) throw new Refused(400, `One folder can hold ${FOLDER_COUNT} files. Send the rest afterwards.`);
    const bytes = await bytesOf(req, name, FOLDER_LIMIT);
    if (pendingFolders.get(id) !== pending) throw new Refused(404, "Choose the folder again.");      // used or gone while this file was still coming in
    const path = join(pending.dir, "in", name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
    pending.names.add(name);
    pending.sorted = null;
    return { id, name, bytes: bytes.length };
  },

  // Look inside every file and say what it is. Nothing is saved, and nothing leaves this computer.
  "POST /api/folder/sort": async (req) => {
    ownerOnly();
    const pending = pendingFolders.get(String((await body(req)).id ?? ""));
    if (!pending) throw new Refused(404, "Choose the folder again.");
    return sortAndLook(pending);
  },

  // What Plumb thinks each column of the new reports is. answers: what the person said so far, by layout.
  "POST /api/layouts/draft": async (req) => {
    ownerOnly();
    const input = await body(req), pending = pendingFolders.get(String(input.id ?? ""));
    if (!pending) throw new Refused(404, "Choose the folder again.");
    return { draft: await draftLayouts(pending, input.answers), run: pending.drafts };
  },

  // Ask the AI about the columns Plumb cannot place, only when the person asks for it. What is sent is what the page showed them.
  "POST /api/layouts/ai": async (req) => {
    ownerOnly();
    const input = await body(req), learned = pendingFolders.get(String(input.id ?? ""))?.learned;
    if (!learned) throw new Refused(404, "Choose the folder again.");
    const draft = JSON.parse(await readFile(join(learned.dir, "draft.json"), "utf8")) as Draft, packet = draft.reports.find((r) => r.key === input.key)?.for_ai;
    if (!packet) throw new Refused(400, "There is nothing to ask about this report.");
    await owner.query("select plumb.log_call($1, $2, 'owner', 'columns_to_ai', $3::jsonb, true, $4)", [session.shop, session.actor, JSON.stringify({ columns: packet.unknown }), packet.unknown.length]);
    try { return { hints: (await suggestColumns(ai, packet, input.language === "id" ? "id" : "en")).hints, provider: ai.provider }; }
    catch (error) { if (error instanceof LimitReached) throw error; throw new Refused(502, spoken(error)); }
  },

  // The figures those columns give, read by the same programs as an import. Nothing is saved.
  "POST /api/layouts/proof": async (req) => {
    ownerOnly();
    const pending = pendingFolders.get(String((await body(req)).id ?? "")), learned = pending?.learned, number = pending?.drafts;
    if (!learned) throw new Refused(404, "Choose the folder again.");
    const proof = await run(["layout_learner.py", "--prove", join(pending!.dir, "in"), learned.dir, await itemsFile(pending!.dir)]);
    if (proof.code !== 0) throw new Refused(400, `The reports could not be read.\n${ending(proof.out)}`);
    learned.proven = true;
    return { ...JSON.parse(await readFile(join(learned.dir, "proof.json"), "utf8")), run: number };
  },

  // Keep the confirmed layouts for this shop, then sort the folder again with them. confirmed: the layouts the person said yes to.
  "POST /api/layouts/save": async (req) => {
    ownerOnly();
    const input = await body(req), pending = pendingFolders.get(String(input.id ?? "")), learned = pending?.learned;
    if (!learned?.proven) throw new Refused(400, "Look at the figures first.");
    const draft = JSON.parse(await readFile(join(learned.dir, "draft.json"), "utf8")) as Draft, yes = new Set(((input.confirmed ?? []) as unknown[]).map(String));
    if (draft.reports.some((r) => r.parts.length && !r.same_as && !yes.has(r.key))) throw new Refused(400, "Confirm every report first.");
    const { can, base } = await learnable();
    if (!can) throw new Refused(400, "This shop's recipe was written by hand, so it is not changed here.");
    const name = session.shop.toLowerCase().replace(/\s+/g, "_");
    if (!/^[\p{L}\p{N}_-]+$/u.test(name)) throw new Refused(400, "The shop's name has signs in it that a file name cannot have.");
    const saved = await run(["layout_learner.py", "--save", learned.dir, base || join(REPO, "recipes", "private", `${name}.yaml`), session.actor]);
    if (saved.code !== 0) throw new Refused(400, ending(saved.out));
    // A column name a person had to explain is a word Plumb can learn for every shop, once it is tried and approved on
    // the Accuracy page. It never holds up saving the layout.
    if (DEVELOPER) try {
      const names = await shopNames();
      for (const c of draft.reports.filter((r) => r.parts.length && !r.same_as).flatMap((r) => r.columns)) {
        const made = c.new_word && c.means ? wordChange(c.column, c.means, session.shop, readChanges(session.shop)) : null;
        if (made && !problem(made, partFile("columnWords"), names)) keep(made);
      }
    } catch (error) { console.error("The new column words could not be kept:", (error as Error).message); }
    await owner.query("select plumb.log_call($1, $2, 'owner', 'confirm_layouts', $3::jsonb, true, $4)", [session.shop, session.actor, JSON.stringify({ parts: draft.parts }), yes.size]);
    return pending!.sorted = await sortFolder(pending!.dir, []);
  },

  "GET /api/folder/progress": async (_req, url) => {
    ownerOnly();
    const pending = pendingFolders.get(url.searchParams.get("id") ?? "");
    if (!pending) return {};
    return JSON.parse(await readFile(join(pending.dir, "out", "progress.json"), "utf8").catch(() => "{}"));
  },

  // Hand the sorted files on: the data to an import, the pictures to a picture check. leave: files the owner
  // does not want used. only: "data" or "pictures", when just one of the two is wanted. The folder itself is deleted here, so files that were not needed are not kept.
  "POST /api/folder/use": async (req) => {
    ownerOnly();
    const input = await body(req);
    const id = String(input.id ?? ""), pending = pendingFolders.get(id);
    if (!pending?.sorted) throw new Refused(400, "Sort the folder first.");
    // Without a file, another one may be the best for its part, so the folder is sorted again.
    const leave = ((input.leave ?? []) as unknown[]).map(String), out = join(pending.dir, "out");
    if (leave.length) pending.sorted = await sortFolder(pending.dir, leave);
    const hand = async (pile: string, prefix: string) => {
      const dir = await mkdtemp(join(tmpdir(), prefix));
      await rename(join(out, pile), join(dir, "in"));
      return dir;
    };
    const has = (pile: string) => (!input.only || input.only === pile) && pending.sorted!.files.some((f) => f.pile === pile), made = { data: "", pictures: "" };
    if (has("data")) await pendingImports.put(made.data = randomUUID(), { dir: await hand("data", "plumb-import-"), standard: null, inFile: {} });
    if (has("pictures")) await pendingPictures.put(made.pictures = randomUUID(), { dir: await hand("pictures", "plumb-pictures-"), checked: false });
    await pendingFolders.done(id);
    return made;
  },

  // Which items have a picture, a short name for every item, and where each saved picture came from.
  "GET /api/pictures": async () => {
    const saved = await savedPictures();
    const { rows } = await owner.query("select item_code as code, item_name as name, category from plumb.items where shop = $1 and item_kind = 'stock' order by item_name", [session.shop]);
    const names = shortNames(rows);
    const listing = await readFile(join(pictureHome(), "pictures.csv"), "utf8").then(readCsv).catch(() => []);
    const notes = new Map(listing.map((r) => [r.item_code, r]));
    const about = Object.fromEntries(rows.map((r) => [r.code, { ...names[r.code], category: r.category ?? "" }]));
    return { items: rows.length, about, have: rows.filter((r) => saved.has(r.code)).map((r) => {
      const n = notes.get(r.code);
      return { code: r.code, name: r.name, why: n?.why ?? "", where: n?.source ? (n.page ? `${n.source}, page ${n.page}` : n.source) : "" };
    }) };
  },

  // One picture, list, zip or catalogue, sent as its raw bytes. ?id= groups the files of one import.
  "POST /api/pictures/file": async (req, url) => {
    ownerOnly();
    if (!(req.headers["content-type"] ?? "").startsWith("application/octet-stream")) throw new Refused(415, "Send the file as it is.");
    const name = shortName(basename(url.searchParams.get("name") ?? "").replace(/[^\p{L}\p{N}_ .()&+,-]/gu, "_"));
    if (!PICTURE_FILES.test(name) || name.startsWith(".")) throw new Refused(400, `Plumb cannot read ${name || "that file"}. Send pictures, a .zip, a .pdf catalogue, or a .csv or .xlsx list.`);
    let id = url.searchParams.get("id") ?? "";
    if (!pendingPictures.get(id)) {
      id = randomUUID();
      const dir = await mkdtemp(join(tmpdir(), "plumb-pictures-"));
      await mkdir(join(dir, "in"));
      await pendingPictures.put(id, { dir, checked: false });
    }
    const pending = pendingPictures.get(id)!;
    const there = (await readdir(join(pending.dir, "in"))).length;
    if (there >= PICTURE_COUNT) throw new Refused(400, `One import can hold ${PICTURE_COUNT} files. Put the pictures in a .zip to send more.`);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > PICTURE_LIMIT) throw new Refused(413, `${name} is larger than 150 MB.`);
      chunks.push(chunk as Buffer);
    }
    if (pendingPictures.get(id) !== pending) throw new Refused(404, "Choose the files again.");
    await writeFile(join(pending.dir, "in", name), Buffer.concat(chunks));
    pending.checked = false;
    return { id, name, bytes: size };
  },

  // Read the pictures and match them to items. Nothing is kept here.
  "POST /api/pictures/check": async (req) => {
    ownerOnly();
    const pending = pendingPictures.get(String((await body(req)).id ?? ""));
    if (!pending) throw new Refused(404, "Choose the files again.");
    const { rows } = await owner.query("select item_code, item_name, item_kind, category from plumb.items where shop = $1 order by item_code", [session.shop]);
    if (!rows.length) throw new Refused(400, "Import the item list first. Pictures are matched to it.");
    const items = join(pending.dir, "items.csv"), out = join(pending.dir, "out");
    await writeFile(items, ["item_code,item_name,item_kind,category", ...rows.map((r) => [r.item_code, r.item_name, r.item_kind, r.category].map(csvCell).join(","))].join("\n"));
    await rm(out, { recursive: true, force: true });
    await mkdir(out);
    const engine = await run(["picture_engine.py", items, join(pending.dir, "in"), out, pictureHome()]);
    if (engine.code !== 0) throw new Refused(400, `The pictures could not be read.\n${ending(engine.out)}`);
    pending.checked = true;
    return JSON.parse(await readFile(join(out, "result.json"), "utf8"));
  },

  // How far the reading is, for the loading screen: which catalogue and which page. Asked every second while
  // the check runs, so it is not written to the audit log. ?id=
  "GET /api/pictures/progress": async (_req, url) => {
    ownerOnly();
    const pending = pendingPictures.get(url.searchParams.get("id") ?? "");
    if (!pending) return {};
    return JSON.parse(await readFile(join(pending.dir, "out", "progress.json"), "utf8").catch(() => "{}"));
  },

  // Keep the matched pictures, and the unsure ones the owner gave an item.
  "POST /api/pictures/save": async (req) => {
    ownerOnly();
    const input = await body(req);
    const id = String(input.id ?? "");
    const pending = pendingPictures.get(id);
    if (!pending?.checked) throw new Refused(400, "Check the pictures first.");
    const accept = Object.fromEntries(Object.entries((input.accept ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
    const saved = await run(["picture_engine.py", "--save", join(pending.dir, "out"), pictureHome(), JSON.stringify({ accept, replace: input.replace === true })]);
    if (saved.code !== 0) throw new Refused(400, `The pictures could not be saved.\n${ending(saved.out)}`);
    const done = JSON.parse(saved.out) as { added: number; replaced: number; kept: number };
    await owner.query("select plumb.log_call($1, $2, 'owner', 'import_pictures', $3::jsonb, true, $4)", [session.shop, session.actor, JSON.stringify(done), done.added + done.replaced]);
    await pendingPictures.done(id);
    return done;
  },

  // When data was last loaded for this shop. The page asks every few seconds so it can show a new load
  // arriving, so this returns only that one time and is not written to the audit log. The figures of
  // the load come from the "loads" list above, which is logged like any other.
  "GET /api/load": async () => {
    const { rows } = await reader.query("select max(loaded_at) as at from plumb.v_loads where shop = $1", [session.shop]);
    return { at: rows[0]?.at ?? null };
  },

  // How many rows several lists hold, for the labels on the tabs. A list this role cannot see is left out.
  "GET /api/counts": async (_req, url) => {
    const out: Record<string, number> = {};
    for (const name of (url.searchParams.get("lists") ?? "").split(",").filter((n) => LISTS[n]).slice(0, 12)) {
      if (LISTS[name]!.ownerOnly && session.role !== "owner") continue;
      out[name] = (await readList(name, 1, "", true)).total;
    }
    if (!url.searchParams.has("lists") && session.role === "owner") {
      out.suggestions_open = Number((await owner.query("select count(*) as n from plumb.suggestions where shop = $1 and status = 'open'", [session.shop])).rows[0].n);
    }
    return out;
  },

  "GET /api/suggestions": async () => {
    if (session.role !== "owner") throw new Refused(403, "Only the owner decides on suggestions.");
    const { rows } = await owner.query(
      `select id, item, original_name, field, kind, current_value, suggested_value, reason, found_by, status
       from plumb.v_suggestions where shop = $1 order by (status = 'open') desc, kind, id`, [session.shop]);
    return { rows };
  },

  // Accepting changes what Plumb shows, never the shop's own data, and every decision is logged.
  // Take out everything one sales or purchase file added. Owner only, and the file's name must be typed
  // back as the confirmation. One transaction: the lines go, a note of it is kept for "What Plumb learned",
  // and the audit log gets an entry. Importing the file again brings the lines back.
  "POST /api/files/remove": async (req) => {
    if (session.role !== "owner") throw new Refused(403, "Only the owner can remove a file.");
    const input = await body(req);
    const section = String(input.section ?? ""), file = String(input.file ?? "");
    if (!["sales", "purchases"].includes(section) || !file) throw new Refused(400, "Say which sales or purchase file.");
    if (String(input.confirm ?? "").trim() !== file) throw new Refused(400, "Type the file's name exactly to confirm.");
    const client = await owner.connect();
    try {
      await client.query("begin");
      const { rowCount } = await client.query(`delete from plumb.${section} where shop = $1 and coalesce(source_file, 'not recorded') = $2`, [session.shop, file]);
      if (!rowCount) throw new Refused(404, "Plumb holds no lines from a file with this name.");
      await client.query("insert into plumb.learned (shop, facts) values ($1, $2::jsonb)",
        [session.shop, JSON.stringify({ parts: [section], removed: { section, file, lines: rowCount, by: session.actor } })]);
      await client.query("select plumb.log_call($1, $2, 'owner', 'remove_file', $3::jsonb, true, $4)",
        [session.shop, session.actor, JSON.stringify({ section, file }), rowCount]);
      await client.query("commit");
      return { ok: true, lines: rowCount };
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  },

  "POST /api/suggestions": async (req) => {
    if (session.role !== "owner") throw new Refused(403, "Only the owner decides on suggestions.");
    const input = await body(req);
    const status = STATUS[String(input.action)];
    const id = Number(input.id);
    if (!status || !Number.isInteger(id)) throw new Refused(400, "Say accept, ignore or reopen, and which suggestion.");
    const { rowCount } = await owner.query(
      `update plumb.suggestions set status = $3, decided_by = $4, decided_at = case when $3 = 'open' then null else now() end
       where shop = $1 and id = $2`, [session.shop, id, status, status === "open" ? null : session.actor]);
    if (!rowCount) throw new Refused(404, "No such suggestion.");
    await owner.query("select plumb.log_call($1, $2, 'owner', $3, $4::jsonb, true, 1)",
      [session.shop, session.actor, `suggestion_${input.action}`, JSON.stringify({ ids: [id] })]);
    return { ok: true };
  },
};

/** When Plumb's own people looked at this shop, for the owner to see. */
routes["GET /api/visits"] = async () => {
  if (session.role !== "owner") throw new Refused(403, "Only the owner can see this.");
  const { rows } = await owner.query("select actor, at from plumb.audit_log where shop = $1 and tool = 'support_visit' order by id desc limit 50", [session.shop]);
  return { visits: rows };
};

// A visit by support starts with their first request and ends after half an hour without one, or with the day. It is in the log before they see
// anything. An open page asks by itself whether new data came in: that is nobody looking, so it does not make a visit longer.
const VISIT = 30 * 60_000, visits = new Map<string, { at: number; day: string; written: Promise<unknown> }>();
async function noteVisit(who: Person, byItself: boolean) {
  const now = Date.now(), day = today(), last = visits.get(who.name);
  if (last && last.day === day && (byItself || now - last.at < VISIT)) { if (!byItself) last.at = now; return void await last.written; }
  const visit = { at: now, day, written: owner.query("select plumb.log_call($1, $2, 'support', 'support_visit', '{}'::jsonb, true, null)", [session.shop, who.name]) as Promise<unknown> };
  visits.set(who.name, visit);
  await visit.written.catch((error) => { visits.delete(who.name); throw error; });
}

/** What a person is told when something went wrong. On the web, nothing about how Plumb is built. */
function spoken(error: unknown): string {
  if (error instanceof Refused || error instanceof LimitReached) return error.message;
  if (!web || error instanceof Anthropic.RateLimitError) return aiError(ai, error);
  return error instanceof Anthropic.APIError ? "The AI behind Plumb is not answering right now. Try again in a few minutes." : "Something went wrong in Plumb. Try again in a moment.";
}

const OLD_DATABASE = new Set(["42703", "42P01", "42883"]);   // Postgres: no such column, table or function

type Send = (status: number, type: string, content: string | Buffer) => void;

async function reply(req: IncomingMessage, send: Send) {
  const url = new URL((req.url ?? "/").replaceAll("%00", ""), "http://localhost");
  const route = routes[`${req.method} ${url.pathname}`];
  if (req.method === "GET" && url.pathname === "/api/pictures/image") return send(200, "image/jpeg", await pictureFile(url));
  if (route) return send(200, "application/json", JSON.stringify(await route(req, url)));
  if (url.pathname.startsWith("/api/")) throw new Refused(404, "No such route.");
  if (req.method !== "GET") throw new Refused(405, "Not allowed.");

  const path = normalize(url.pathname === "/" ? "/index.html" : url.pathname);
  const type = TYPES[extname(path)];
  if (!type || path.includes("..")) throw new Refused(404, "Not found.");
  send(200, type, await readFile(join(WEB, path)).catch(() => { throw new Refused(404, "Not found."); }));
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const send: Send = (status, type, content) => {
    res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", ...(web && HEADERS) });
    res.end(content);
  };
  try {
    if (!web) {
      // Answer only when addressed as this computer, so another site cannot reach the server under a borrowed name.
      const host = (req.headers.host ?? "").replace(/:\d+$/, "");
      if (host !== "localhost" && host !== "127.0.0.1") throw new Refused(403, "This server answers only to this computer.");
      return await reply(req, send);
    }
    // On the web nothing at all is given out before it is clear who asks, not even the empty page.
    const email = await web.emailOf(req.headers["cf-access-jwt-assertion"]);
    if (!email) throw new Refused(401, "Sign in first.");
    const who = web.people.get(email);
    if (!who) throw new Refused(403, "This email has no access here.");
    if (req.headers.host !== web.host || !fromOwnPage(req, web.host, new URL(req.url ?? "/", "http://localhost").pathname.startsWith("/api/"))) throw new Refused(403, "This did not come from Plumb's own page.");
    await visitor.run(who, async () => {
      if (who.support) await noteVisit(who, (req.url ?? "") === "/api/load");
      await reply(req, send);
    });
  } catch (error) {
    const status = error instanceof Refused ? error.status : error instanceof LimitReached ? 429 : 500;
    if (status === 500) console.error(error);
    send(status, "application/json", JSON.stringify({ error: !web && OLD_DATABASE.has((error as { code?: string }).code ?? "")
      ? `The database is older than the app. Load the shop again (python3 db/load.py "${session.shop}" and its folder), then reload this page.` : spoken(error) }));
  }
}

// Files that were sent and never used go within the hour, when the server stops, and when it starts again after it could not tidy up.
const holders = [pendingImports, pendingFolders, pendingPictures];
setInterval(() => void Promise.all(holders.map((h) => h.sweep())).then(() => web && removeLeftovers(tmpdir(), IDLE, [...scratches, ...holders.flatMap((h) => h.dirs())])), LOOK).unref();
void removeLeftovers(tmpdir(), web ? 0 : 60 * 60_000);      // on your own computer another Plumb may be running
let stopping = false;
const underWay = new Set<Promise<void>>();
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, async () => {
  if (stopping) return;
  stopping = true;                    // nothing new comes in, and what is under way ends before the files go, or it could put one back
  app.closeAllConnections();
  for (const child of running) end(child);
  await Promise.race([Promise.all(underWay), new Promise((r) => setTimeout(r, 2000))]);
  await Promise.all([...holders.map((h) => h.clear()), ...[...scratches].map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {}))]);
  process.exit(0);
});

// The words of old questions go after 12 months, whichever shop they are from. A database from before this has no such function yet.
const forget = () => owner.query("select plumb.forget_old_words() as n").then(({ rows }) => { if (rows[0].n) console.log(`${rows[0].n} answers are over 12 months old: their words are deleted, their labels stay.`); },
  (error) => { console.error((error as { code?: string }).code === "42883" ? `The database is older than the app. Load the shop again: python3 db/load.py "${session.shop}" and its folder.` : `Old words were not deleted: ${(error as Error).message}`); });
void forget();
setInterval(forget, 24 * 60 * 60 * 1000).unref();

if (web) {
  // The last look before the door opens: these logins may not do more than they should, and this database is this shop's alone.
  const loader = new pg.Pool({ connectionString: web.loader, max: 1 });
  for (const [pool, name] of [[owner, "plumb_web"], [loader, "plumb_loader"], [reader, "plumb_reader"]] as const) {
    const { rows: [may] } = await pool.query(`select current_user as name, has_schema_privilege('plumb', 'create') or has_table_privilege('plumb.audit_log', 'insert') or has_table_privilege('plumb.audit_log', 'update')
      or has_table_privilege('plumb.audit_log', 'delete') or (select rolsuper or rolbypassrls or rolcreaterole from pg_roles where rolname = current_user) as much`);
    if (may.much) throw new Error(`The login ${may.name} can do more than a web server should. Run: python3 db/make_logins.py`);
    if (may.name !== name) throw new Error(`The address of ${name} belongs to the login ${may.name}. The three addresses in the settings are mixed up.`);
  }
  await loader.end();
  const { rows: others } = await reader.query("select 1 from plumb.v_shop_settings where shop <> $1 limit 1", [web.shop]);
  if (others.length) throw new Error("This database holds another shop. Each shop on the web has a database of its own.");

  // Every hour the new lines of the log are copied out, so little can be changed unseen.
  const copy = web.copies, send = () => copyLog(owner, copy!, web.shop).then((n) => { if (n) console.log(`${n} lines of the log were copied out.`); },
    (error) => { console.error(`  [log copy] NOT copied: ${(error as Error).message}`); }).then(() => { setTimeout(send, 60 * 60_000).unref(); });
  if (copy) void send(); else console.log("The log is not copied out: PLUMB_COPY is off.");
}

const app = createServer((req, res) => {
  if (stopping) return void req.destroy();
  const answered = handle(req, res).catch((error) => console.error(error)).finally(() => underWay.delete(answered));
  underWay.add(answered);
});
app.listen(port, web ? "0.0.0.0" : "127.0.0.1", () => {
  if (web) return console.log(`Plumb is on the web at https://${web.host} for ${web.shop}, for ${web.people.size} people.`);
  console.log(`Plumb is at http://localhost:${port} for ${session.shop}, as ${session.actor} (${session.role}). Press Ctrl+C to stop.`);
});
