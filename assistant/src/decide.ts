// Accept, ignore or reopen suggestions. Accepting changes what Plumb shows, never the shop's own data:
// the original stays in plumb.items and the decision goes in the audit log.
//
//   npm run decide -- --shop "toko contoh" accept 3 4
//   npm run decide -- --shop "toko contoh" ignore 5
//   npm run decide -- --shop "toko contoh" reopen 3        undo a decision
import { commandLine, ownerPool, printSuggestions } from "./ownerdb.js";

const STATUS: Record<string, string> = { accept: "accepted", ignore: "ignored", reopen: "open" };

async function main() {
  const { options, words } = commandLine(["--shop", "--as"]);
  const shop = options["--shop"] ?? process.env.PLUMB_SHOP ?? "toko contoh";
  const actor = options["--as"] ?? process.env.USER ?? "someone";
  const [action, ...ids] = words;
  const status = STATUS[action ?? ""];
  const numbers = ids.map(Number);
  if (!status || numbers.length === 0 || numbers.some((n) => !Number.isInteger(n))) {
    throw new Error('Say what to do and to which numbers, for example: npm run decide -- --shop "toko contoh" accept 3 4');
  }
  const pool = ownerPool();
  try {
    const { rows } = await pool.query<{ id: number }>(
      `update plumb.suggestions set status = $3, decided_by = $4, decided_at = now()
       where shop = $1 and id = any($2::bigint[]) returning id`,
      [shop, numbers, status, status === "open" ? null : actor],
    );
    await pool.query("select plumb.log_call($1, $2, 'owner', $3, $4::jsonb, true, $5)", [
      shop, actor, `suggestion_${action}`, JSON.stringify({ ids: rows.map((r) => r.id) }), rows.length,
    ]);
    const missing = numbers.filter((n) => !rows.some((r) => Number(r.id) === n));
    if (missing.length) console.log(`No suggestion numbered ${missing.join(", ")} for ${shop}.`);
    console.log(`${rows.length} suggestion${rows.length === 1 ? "" : "s"} now ${status}.\n`);
    await printSuggestions(pool, shop, null);
  } finally {
    await pool.end();
  }
}

main().catch((error) => { console.error((error as Error).message); process.exitCode = 1; });
