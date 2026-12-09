// The owner's database connection, for jobs a person runs on purpose: finding suggestions and deciding
// on them. The Ask Plumb assistant never uses this; it has the read-only login in db.ts.
import "./env.js";
import pg from "pg";

pg.types.setTypeParser(1700, (v) => Number(v));

export function ownerPool(): pg.Pool {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set. Put it in .env.local");
  return new pg.Pool({ connectionString: url, max: 2 });
}

/** Read --flag value pairs and bare words from the command line. */
export function commandLine(flags: string[]): { options: Record<string, string>; words: string[]; has: (f: string) => boolean } {
  const rest = process.argv.slice(2);
  const options: Record<string, string> = {};
  for (const flag of flags) {
    const at = rest.indexOf(flag);
    if (at !== -1) options[flag] = rest.splice(at, 2)[1] ?? "";
  }
  const switches = new Set(rest.filter((w) => w.startsWith("--")));
  return { options, words: rest.filter((w) => !w.startsWith("--")), has: (f) => switches.has(f) };
}

export interface SuggestionRow {
  id: number; item: string; original_name: string | null; field: string; kind: string;
  current_value: string | null; suggested_value: string | null; reason: string; found_by: string; status: string;
}

export async function printSuggestions(pool: pg.Pool, shop: string, status: string | null) {
  const { rows } = await pool.query<SuggestionRow>(
    `select id, item, original_name, field, kind, current_value, suggested_value, reason, found_by, status
     from plumb.v_suggestions where shop = $1 and ($2::text is null or status = $2) order by status, kind, id`,
    [shop, status],
  );
  if (rows.length === 0) console.log(status ? `No ${status} suggestions for ${shop}.` : `No suggestions for ${shop}.`);
  for (const r of rows) {
    const change = r.suggested_value === null ? "nothing to change, only to look at" : `"${r.current_value ?? ""}" -> "${r.suggested_value}"`;
    console.log(`#${r.id} [${r.status}] ${r.kind}, found by ${r.found_by === "ai" ? "AI" : "a rule"}`);
    console.log(`   ${r.item} ${r.original_name ?? ""}`);
    console.log(`   ${r.field}: ${change}`);
    console.log(`   ${r.reason}`);
  }
  return rows.length;
}
