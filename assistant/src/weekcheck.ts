// Hold the weekly page against the database, week by week: npm run week -- --shop "toko contoh"
import "./env.js";
import { commandLine, ownerPool } from "./ownerdb.js";
import { countInDatabase, flat, weekOf } from "./week.js";

const shop = commandLine(["--shop"]).options["--shop"] ?? "toko contoh", db = ownerPool();
let compared = 0, wrong = 0;
try {
  const { weeks } = await weekOf(db, shop);
  if (!weeks.length) console.log(`No questions saved for ${shop} yet.`);
  for (const { week } of weeks) {
    const page = flat(await weekOf(db, shop, week)), base = await countInDatabase(db, shop, week);
    const names = [...new Set([...Object.keys(page), ...Object.keys(base)])], off = names.filter((n) => page[n] !== base[n]);
    compared += names.length; wrong += off.length;
    console.log(`Week of ${week}: ${page.questions} questions, ${page.full} of ${page.counted} with a full answer. ${off.length ? "DIFFERENT" : `All ${names.length} counts match`}`);
    for (const n of off) console.log(`  ${n}: the page says ${page[n] ?? "nothing"}, the database ${base[n] ?? "nothing"}`);
  }
  if (weeks.length) console.log(`${compared - wrong} of ${compared} counts match.`);
  if (wrong) process.exitCode = 1;
} catch (error) {
  if (!["42P01", "42703"].includes((error as { code?: string }).code ?? "")) throw error;
  console.log(`This shop's database is older than the app. Load the shop again with python3 db/load.py, then run this once more.`);
  process.exitCode = 1;
} finally { await db.end(); }
