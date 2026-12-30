// For evals/compare.py: write a playbook with one waiting change in it to a new folder, and say what was changed.
//   npx tsx src/trychange.ts <change id> <new folder> <shop>
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applied, fingerprint, partFile, PARTS, problem, readChanges, readPlaybook, type Part } from "./playbook.js";

const [id, folder, shop] = process.argv.slice(2);
const change = readChanges(shop).find((c) => c.id === id);
if (!change || !folder) { console.error(`No change called "${id}". Waiting: ${readChanges(shop).filter((c) => !c.decided).map((c) => c.id).join(", ") || "none"}`); process.exit(1); }
const wrong = change.decided ? "It was already decided." : problem(change, partFile(change.part));
if (wrong) { console.error(`${id} cannot be tried. ${wrong}`); process.exit(1); }
for (const side of ["before", "after"]) {
  mkdirSync(join(folder, side), { recursive: true });
  for (const part of Object.keys(PARTS) as Part[]) writeFileSync(join(folder, side, PARTS[part]), side === "after" && part === change.part ? applied(change, partFile(part)) : partFile(part));
}
console.log(JSON.stringify({ print: fingerprint(change, readPlaybook(join(folder, "before")))  }));
