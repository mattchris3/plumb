// Is every English line also there in Indonesian, with the same shape?   node web/check_strings.mjs
import { EN } from "./strings.js";
import { ID } from "./strings.id.js";
const SAME = new Set(["product", "accuracy.percent", "analytics.rupiah", "learn.proof.aside", "loading.check.guess", "loading.go.guess", "loading.save.guess"]);   // the same in both languages
const missing = [], odd = [];
const group = (v) => v && typeof v === "object" && !Array.isArray(v);
(function walk(en, id, path) {
  for (const key of Object.keys(en)) {
    const at = [...path, key].join(".");
    if (id?.[key] === undefined) { if (!SAME.has(at)) missing.push(at); }
    else if (group(en[key])) walk(en[key], id[key], [...path, key]);
    else if (typeof en[key] !== typeof id[key] || Array.isArray(en[key]) && en[key].length !== id[key].length) odd.push(at);
  }
  for (const key of Object.keys(id ?? {})) if (!(key in en)) odd.push([...path, key].join(".") + " (only in Indonesian)");
})(EN, ID, []);
console.log(missing.length ? `Not in Indonesian: ${missing.join(", ")}` : "Every line is in Indonesian.");
if (odd.length) console.log(`Different shape: ${odd.join(", ")}`);
process.exit(missing.length || odd.length ? 1 : 0);
