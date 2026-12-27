// A short name for each item, for places like the picture page where the full name from the books is too much:
// "WL ALILA HONEY OAK (12/D)" becomes "Honey Oak", with "WL ALILA" kept as its line. Nothing here is typed in per
// shop. What counts as a product line or a kind of product is found by seeing which words many items share.
// The full name is never replaced: it is one click away, and it stays the name everywhere else.
export interface ShortName { short: string; line: string }
interface Item { code: string; name: string; category?: string | null }

// 122X290X8MM, 30cmx3m, 2,5CM, 320g, 24V/8W, (12/D), 4/D, 5MM(2,196/10LBR)
const UNIT = "(mm|cm|m2|m|gr|g|kg|v|w|a|pcs|lbr|d|ml|l)";
const SIZE = new RegExp(`^\\d+([.,]\\d+)?(${UNIT}|(${UNIT}?[x*/](\\d+([.,]\\d+)?)?${UNIT}?)+)$`, "i");
const isModel = (w: string) => /\d/.test(w) && !/^\d$/.test(w);          // "2" in "2 TONE" is a word, not a code
const title = (w: string) => w.length < 3 ? w : w.split("-").map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()).join("-");
const key = (words: string[]) => words.join(" ").toLowerCase();

/** The name cut in three: words before the model code, the code itself, and the words after it. */
function cut(name: string) {
  const words = name.replace(/\([^)]*\)/g, " ").replace(/\(.*$/, " ").replace(/(\d+[x*][\dx*.,]*(mm|cm|m)?)\/\d+\/D/gi, "$1").replace(/(\d) (mm|cm|kg|gr|g|ml|l)\b/gi, "$1$2").split(/\s+/)
    .filter((w) => w && !SIZE.test(w) && w !== "-");
  const at = words.findIndex(isModel);
  if (at < 0) return { before: [] as string[], code: "", words };
  const joined = at > 0 && /^[A-Z]{1,3}$/.test(words[at - 1]!) && (/^\d/.test(words[at]!) || at === 1);       // "DK 2503", "UV DLS-30"
  return { before: words.slice(0, joined ? at - 1 : at), code: (joined ? words[at - 1] + " " : "") + words[at], words: words.slice(at + 1).filter((w) => !isModel(w)) };
}

export function shortNames(items: Item[]): Record<string, ShortName> {
  const parts = items.map((i) => ({ item: i, ...cut(i.name) }));
  const whole = new Map<string, number>(), next = new Map<string, Set<string>>();
  const add = (map: Map<string, number>, k: string) => map.set(k, (map.get(k) ?? 0) + 1);
  for (const p of parts) {
    if (p.code && p.words.length) add(whole, key(p.words));
    for (let n = 1; n < p.words.length; n++) {
      const start = key(p.words.slice(0, n));
      if (!next.has(start)) next.set(start, new Set());
      next.get(start)!.add(p.words[n]!.toLowerCase());
    }
  }
  const branches = (words: string[]) => next.get(key(words))?.size ?? 0;
  // A kind of product is what several coded items are called and nothing more: "uv marble", "wall board". One word
  // counts only when it is also a category, or "brown" would be a kind. "lis alumn gold" is a line and a colour.
  const categories = new Set(items.map((i) => (i.category ?? "").toLowerCase().replace(/\s/g, "")));
  const kinds = [...whole].filter(([k, n]) => { const w = k.split(" "); return n >= 3 && (w.length === 1 ? categories.has(k) : w.length === 2 || branches(w.slice(0, -1)) < 2); })
    .map(([k]) => k).sort((a, b) => b.length - a.length);
  const made = parts.map((p) => {
    let rest = p.words;
    const line = [...p.before, p.code].filter(Boolean), all = key(rest);
    const kind = kinds.find((k) => all === k || all.endsWith(` ${k}`) || all.startsWith(`${k} `)) ?? "";
    if (kind) {
      const n = kind.split(" ").length;
      rest = all !== kind && all.startsWith(`${kind} `) ? rest.slice(n) : rest.slice(0, rest.length - n);
    }
    let n = rest.length - 1;                                       // the longest opening that leads to three or more different names
    while (n > 0 && branches(rest.slice(0, n)) < 3) n--;
    if (n === 1 && rest.length === 2 && p.code) n = 0;              // "NATURAL OAK" after a code is one name, not a line called Natural
    line.push(...rest.slice(0, n));
    rest = rest.slice(n);
    const say = (words: string[]) => words.map(title).join(" "), kindOf = kind.charAt(0).toUpperCase() + kind.slice(1);
    let short: string, under: string;
    if (rest.join("").length > 2) [short, under] = [say(rest), line.join(" ") || kindOf];
    else if (p.before.length > 1) [short, under] = [say(p.before), p.code];
    else [short, under] = [p.code || p.item.name, kindOf || (p.item.category ?? "")];
    return { code: p.item.code, name: p.item.name, short, line: under };
  });
  // Two items that would look the same get their full name back. A short name must never hide a difference.
  const same = (m: { short: string; line: string }) => `${m.short}|${m.line}`.toLowerCase();
  const seen = new Map<string, number>();
  for (const m of made) add(seen, same(m));
  return Object.fromEntries(made.map((m) => [m.code, (seen.get(same(m)) ?? 0) > 1 ? { short: m.name, line: "" } : { short: m.short, line: m.line }]));
}
