// Every hour the new lines of the audit log are copied to a store that Plumb can add to but not change. The log already shows when a
// line was altered, but someone with the whole database could write it all again. They cannot write the copies again.
//
//   npm run logcheck        compare every copy with the log in the database (from your own computer, with DATABASE_URL and the PLUMB_COPY_ settings)
import "./env.js";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";
import { ownerPool } from "./ownerdb.js";
import { getFile, listFiles, putNew, readStore, type Store } from "./store.js";

const MANY = 5000;       // lines in one file
const LINE = `json_build_object('id', id, 'at', to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), 'shop', shop, 'actor', actor, 'role', role, 'tool', tool,
  'input', input::text, 'allowed', allowed, 'row_count', row_count, 'prev_hash', prev_hash, 'hash', hash)::text`;
const linesFrom = async (db: Pool, shop: string, after: number, most: number) =>
  (await db.query<{ id: string; line: string }>(`select id, ${LINE} as line from plumb.audit_log where shop = $3 and id > $1 order by id limit $2`, [after, most, shop])).rows;
const folder = (shop: string) => `audit/${shop.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "shop"}/`;
const idOf = (line: string) => Number((JSON.parse(line) as { id: number }).id);

/** Copy what is new. Returns how many lines went. */
export async function copyLog(db: Pool, store: Store, shop: string, most = MANY): Promise<number> {
  let sent = 0;
  for (;;) {
    const after = Number((await db.query<{ id: string | null }>("select max(last_id) as id from plumb.log_copies")).rows[0]?.id ?? 0);
    const rows = await linesFrom(db, shop, after, most);
    if (!rows.length) return sent;
    const name = `${folder(shop)}${String(rows[0]!.id).padStart(12, "0")}.jsonl`, text = rows.map((r) => r.line).join("\n") + "\n";
    let last = Number(rows.at(-1)!.id);
    if (!await putNew(store, name, text)) {
      // Taken earlier, but not noted here, such as when Plumb stopped in between. It has to say the same as the log does.
      const there = (await getFile(store, name)).trimEnd().split("\n");
      last = idOf(there.at(-1)!);
      const same = (await linesFrom(db, shop, after, there.length)).map((r) => r.line);
      if (there.join("\n") !== same.join("\n")) throw new Error(`The copy ${name} does not match the log. Someone may have changed the log: run npm run logcheck.`);
    } else sent += rows.length;
    await db.query("insert into plumb.log_copies (name, last_id) values ($1, $2)", [name, last]);
  }
}

/** Compare every copy with the log. Returns what is wrong, in words; nothing when all is well. */
export async function checkLog(db: Pool, store: Store, shop: string): Promise<{ lines: number; files: number; since: number; others: number; wrong: string[] }> {
  const wrong: string[] = [], files = await listFiles(store, folder(shop));
  const broken = (await db.query<{ first_bad_id: string }>("select first_bad_id from plumb.verify_audit_log()")).rows[0]?.first_bad_id;
  if (broken) wrong.push(`Line ${broken} of the log was changed, or a line before it was taken out.`);
  let lines = 0, last = 0;
  for (const name of files) {
    const copied = (await getFile(store, name)).trimEnd().split("\n"), now = (await linesFrom(db, shop, last, copied.length)).map((r) => r.line);
    const at = copied.findIndex((line, i) => line !== now[i]);
    if (at >= 0) { wrong.push(`${name}: from line ${idOf(copied[at]!)} on, the log no longer says what was copied.`); break; }
    lines += copied.length;
    last = idOf(copied.at(-1)!);
  }
  const noted = Number((await db.query<{ id: string | null }>("select max(last_id) as id from plumb.log_copies")).rows[0]?.id ?? 0);
  if (!wrong.length && noted > last) wrong.push(`Plumb noted copies up to line ${noted}, but the store only has them up to ${last}. Copies are missing.`);
  const { rows: [left] } = await db.query<{ n: string; late: boolean | null }>("select count(*) as n, min(at) < now() - interval '2 days' as late from plumb.audit_log where shop = $2 and id > $1", [last, shop]);
  const since = Number(left!.n);
  if (!wrong.length && left!.late) wrong.push(`The copying has stopped: line ${last + 1} and later have waited for more than two days.`);
  const others = Number((await db.query<{ n: string }>("select count(*) as n from plumb.audit_log where shop <> $1", [shop])).rows[0]!.n);
  return { lines, files: files.length, since, others, wrong };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const store = readStore(process.env), shop = process.env.PLUMB_SHOP, db = ownerPool();
  if (!store || !shop) throw new Error("Set PLUMB_SHOP and the PLUMB_COPY_ settings of the copies to check.");
  const { lines, files, since, others, wrong } = await checkLog(db, store, shop);
  await db.end();
  console.log(wrong.length ? `NOT OK\n${wrong.map((w) => `- ${w}`).join("\n")}` : `OK: ${lines} lines in ${files} copies say the same as the log. ${since} newer lines are not copied yet.`);
  if (others) console.log(`${others} lines in the log are under another shop's name, such as after a typing mistake. Those are not copied.`);
  process.exit(wrong.length ? 1 : 0);
}
