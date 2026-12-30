"""Does the AI place more columns than Plumb does by itself? Measured on made-up shops whose column names are swapped.

    python3 evals/columns.py <shop name>          the AI that answers for this shop (assistant/src/ai.ts) does the test
    python3 evals/columns.py --dry                only what Plumb places by itself, and what it would ask the AI. No AI is called

Each try takes a report of demo/make_new_shops.py, gives one column, or several at once, a name another program or a hurried
shop would use, and lets layout_learner.py say what every column is. Then the AI is asked about what is left, exactly as the
confirm screen does it: column names, facts and masked rows. A renamed column is right, left open, or wrong.

Two groups of names, because the second says less: "software" names stand in the help pages of Shopify, Loyverse and Square or
in published Indonesian stock report templates. "shorthand" names were made up for this test by the one who built the engine.
The goods are made up as well, so this is a sign, not a proof. The proof is a real shop's files.
"""
import datetime as dt, json, os, random, subprocess, sys, tempfile, time
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(HERE)
sys.path[:0] = [ROOT, os.path.join(ROOT, "demo")]
import layout_learner
import make_new_shops as shops
from layout_learner import FITS, Learner, Table, tables_in

NAMES = {
    "item_code": (["Handle", "Lineitem sku", "Kode Bahan", "Token"], ["Ref", "Art.", "KB", "ID"]),
    "item_name": (["Title", "Lineitem name", "Nama Bahan"], ["Uraian", "Brg", "Particulars", "Model"]),
    "kind": (["Item Type", "Jenis Transaksi"], ["Gol", "B/J"]),
    "category": (["Collection", "Tags", "Reporting category"], ["Rak", "Lini", "Klp", "Dept"]),
    "price": (["Default price", "Compare-at price", "Lineitem price"], ["Bandrol", "Rate", "HJ", "Jual"]),
    "stock_qty": (["Inventory quantity", "In stock", "New Quantity", "Stok Fisik", "Stok Saat ini"], ["Ada", "Bal", "Fisik"]),
    "date": (["Created at", "Paid at", "Tanggal Transaksi", "Periode"], ["Tg", "Hari", "When"]),
    "document_no": (["Name", "Referensi Dokumen", "Payment Reference"], ["Bon", "Struk", "Bill", "Slip"]),
    "quantity": (["Lineitem quantity", "Barang Keluar"], ["Byk", "Pcs", "Laku", "Vol"]),
    "amount": (["Subtotal", "Net sales", "Gross sales"], ["Rp", "Nominal", "Bayar", "Nett"]),
    "supplier": (["Vendor"], ["Dari", "PT", "Asal", "From"]),
    "opening": (["Stok Awal"], ["Bal fwd", "S.Awal", "Start"]), "closing": (["Stok Akhir", "Stok Catatan"], ["Sisa", "Bal", "Fin"]),
    "bought": (["Barang Masuk", "Total Masuk"], ["Terima", "GRN", "Dtg"]), "sold": (["Barang Keluar", "Total Keluar"], ["Laku", "Issue", "Kirim"]),
    "adjusted": (["Selisih"], ["Opn", "Beda"]),
}
LINES = 500            # of each report; more would only make it slow
SOURCE = {}            # shop: the rows of its reports
learned = {}           # (shop, file): what its columns are when they keep their names


def load():
    d = shops.data()
    d["sales"] = d["sales"][:LINES]
    for shop, make in shops.SHOPS.items():
        with tempfile.TemporaryDirectory() as t:
            make(d, t)
            # one month is enough: the other sheets have the very same columns
            SOURCE[shop] = [(x.file, x.sheet, x.rows) for x in tables_in(t) if x.sheet in ("", "Januari", "Sheet1", "Nota", "Barang")]


def read(shop, file, names, ai=None):
    """All of a shop's reports as Plumb reads them, with new names in one of them, and that one report."""
    tables = [Table(f, s, [[names.get(v, v) if isinstance(v, str) else v for v in r] for r in rows] if f == file else rows) for f, s, rows in SOURCE[shop]]
    key = next(t for t in tables if t.file == file)
    done = Learner(tables, shop, {key.key: {"ai": ai}} if ai is not None and key.at is not None else {}).learn().summary()
    return done["reports"], next(r for r in done["reports"] if r["file"].split(" › ")[0] == file)


def learn(*what):
    """What Plumb says every column of one report is, after giving some a new name. ai: what an AI said about it."""
    return told(read(*what)[1])


def told(rep):
    asked = {q["v"].get("header") for q in rep["questions"]} if rep["parts"] else None
    unasked = [c["column"] for c in rep["columns"] if "by_ai" in c and asked is not None and c["column"] not in asked and c["means"] in rep_uses(rep)]
    return {c["column"]: c["means"] or "" for c in rep["columns"]}, rep.get("for_ai"), unasked


def rep_uses(rep): return {m for p in rep["parts"] for m in FITS[p]} - ({"price"} if "sales" in rep["parts"] else {"amount"} if "purchases" in rep["parts"] else set())


def job(x): return learn(*x)


def job_with(x):
    """The same, with other learned words than the ones in assistant/playbook. Also says which columns Plumb took without asking."""
    layout_learner.WORDS = x[0]
    all_, rep = read(*x[1])
    found, _, silent = told(rep)
    asked = {q["v"]["header"]: q["v"]["means"] for q in rep["questions"] if q["id"].startswith("guess:")}
    # a learned word only asks, so what it suggests counts as what Plumb says about that column
    silent += [c["column"] for c in rep["columns"] if "word" in c and asked.get(c["column"]) != c["word"]]
    found.update({c["column"]: c["word"] for c in rep["columns"] if "word" in c and not found[c["column"]]})
    return found, silent, [(r["file"], r["parts"], r["not_used"]) for r in all_]


def try_word(word, means, before, after):
    """The word on every column of every report, one at a time: once with the other columns as they are, and twice with half
    of them renamed as well. before, after: the learned words. Returns (aimed, elsewhere): what happened where the column
    does mean this, and where it means something else. Each is a dict per try: where, is_, before, after, and lost: columns
    that were right or open without the word and wrong with it, a wrong meaning that nobody was asked about, or any report
    of the shop that is taken for something else."""
    tries(); dice = random.Random(7); jobs = []
    for (s, f), truth in learned.items():
        lines = {"date", "document_no"} & set(truth.values())
        for c, m in truth.items():
            if word in truth: continue
            if m == means and lines: continue                       # a learned word is only for lists of items
            others = [o for o in truth if o != c and truth[o] in NAMES]
            for half in range(3):
                new = {c: word}
                for o in dice.sample(others, len(others) // 2) if half else []:
                    free = [n for g in NAMES[truth[o]] for n in g if n not in truth and n not in new.values()]
                    if free: new[o] = dice.choice(free)
                jobs.append((s, f, new, c, m))
    with ProcessPoolExecutor(min(8, os.cpu_count() or 4)) as pool:
        got = list(pool.map(job_with, [(w, j[:3]) for w in (before, after) for j in jobs], chunksize=8))
    aimed, elsewhere = [], []
    for n, (s, f, new, c, m) in enumerate(jobs):
        (was, _, kinds), (now, silent, kinds_now) = got[n], got[len(jobs) + n]
        real = {new.get(h, h): x for h, x in learned[s, f].items()}
        lost = [(h, real[h], was.get(h, ""), now.get(h, "")) for h in real if h != word and was.get(h, "") != now.get(h, "") and now.get(h, "") != real[h]]
        if word in silent or now.get(word, "") != was.get(word, "") and was.get(word) == real[word]: lost.append((word, real[word], was.get(word, ""), now.get(word, "")))
        lost += [(k[0], " and ".join(k[1]) or "not used", " and ".join(k[1]) or "not used", " and ".join(x[1]) or "not used") for k, x in zip(kinds, kinds_now) if k != x and not (m == means and set(k[1]) <= set(x[1]))]
        (aimed if m == means else elsewhere).append(dict(where=f"{s}, {f}: '{c}'" + (f" with {len(new) - 1} others renamed" if len(new) > 1 else ""), is_=m, before=was.get(word, ""), after=now.get(word, ""), lost=lost))
    return aimed, elsewhere


def tries():
    out = []
    dice = random.Random(5)
    for shop, reports in SOURCE.items():
        for file in dict.fromkeys(f for f, _, _ in reports):
            truth = learned[shop, file] = learn(shop, file, {})[0]
            # A price beside an amount is not needed, and what the shop paid never is, so nobody is asked about those.
            can = {c: m for c, m in truth.items() if m in NAMES and not (m == "price" and "amount" in truth.values())}
            for group in (0, 1):
                name = lambda c, taken=(): next((n for n in dice.sample(NAMES[can[c]][group], len(NAMES[can[c]][group])) if n not in truth and n not in taken), None)
                for c in can:
                    for n in NAMES[can[c]][group]:
                        if n not in truth: out.append((shop, file, {c: n}, {n: can[c]}, group, "one"))
                for _ in range(6):                                     # half of the columns at once
                    new = {}
                    for c in dice.sample(list(can), max(2, len(can) // 2)):
                        if (n := name(c, new.values())): new[c] = n
                    out.append((shop, file, new, {n: can[c] for c, n in new.items()}, group, "several"))
    return out


def main():
    if len(sys.argv) != 2: sys.exit(__doc__)
    started, who = time.time(), sys.argv[1]
    all_ = tries()
    with ProcessPoolExecutor(4) as pool:
        plain = list(pool.map(job, [(s, f, new) for s, f, new, *_ in all_], chunksize=8))
        asks = [n for n, (_, packet, _) in enumerate(plain) if packet]
        print(f"{len(all_)} tries, {sum(len(t[3]) for t in all_)} renamed columns. For {len(asks)} there is something to ask the AI.", flush=True)
        second, model, failed = {}, None, []
        if who != "--dry":
            done = subprocess.run(["npx", "tsx", "src/columns.ts", who], cwd=os.path.join(ROOT, "assistant"), input=json.dumps([plain[n][1] for n in asks]), stdout=subprocess.PIPE, text=True)
            if done.returncode: sys.exit("The AI could not be asked. See the message above.")
            said = json.loads(done.stdout); model = said["model"]
            print()
            failed = [a["error"] for a in said["answers"] if "error" in a]
            if len(failed) > len(asks) * 0.05: sys.exit(f"The AI gave no answer in {len(failed)} of {len(asks)} tries, so nothing is measured. The first: {failed[0]}")
            good = [(n, a["hints"]) for n, a in zip(asks, said["answers"]) if "hints" in a]
            second = dict(zip([n for n, _ in good], pool.map(job, [(*all_[n][:3], h) for n, h in good], chunksize=8)))
            tokens = [a["usage"] for a in said["answers"] if "usage" in a]
    count, wrong = defaultdict(Counter), []
    for n, (shop, file, new, truth, group, size) in enumerate(all_):
        for name, means in truth.items():
            for way, found in [("Plumb alone", plain[n][0])] + ([("with the AI", second.get(n, plain[n])[0])] if model else []):
                got = found.get(name, "")
                result = "right" if got == means else "wrong" if got else "open"
                count[group, size][way, result] += 1
                if result == "wrong": wrong.append((way, f"{shop}, {file}: '{name}' is {means}, not {got}"))
    # columns that kept their name, and that the AI gave a meaning they do not have
    others, unasked = [], []
    for n, (found, _, silent) in second.items():
        shop, file, new, truth = all_[n][:4]
        real = learned[shop, file]
        others += [f"{shop}, {file}: '{c}' is {real.get(c) or 'nothing Plumb needs'}, not {m}" for c, m in found.items() if c not in truth and m and m != plain[n][0].get(c) and m != real.get(c)]
        unasked += [f"{shop}, {file}: '{c}'" for c in silent]
    ways = ["Plumb alone"] + (["with the AI"] if model else [])
    lines = [f"{'':34}{'':14}right   left open   wrong"]
    total = Counter()
    for (group, size), c in sorted(count.items()):
        for way in ways:
            all_of = sum(c[way, r] for r in ("right", "open", "wrong"))
            lines.append(f"{('software' if group == 0 else 'shorthand') + ' names, ' + ('one renamed' if size == 'one' else 'half renamed'):34}{way:14}{c[way, 'right']:5}{c[way, 'open']:12}{c[way, 'wrong']:8}   of {all_of}")
        total.update(c)
    lines.append("")
    for way in ways: lines.append(f"{'All':34}{way:14}{total[way, 'right']:5}{total[way, 'open']:12}{total[way, 'wrong']:8}")
    if model:
        more, worse = total["with the AI", "right"] - total["Plumb alone", "right"], total["with the AI", "wrong"] - total["Plumb alone", "wrong"] + len(others)
        lines += ["", f"With {model}, {more} more columns are right and {max(worse, 0)} more are wrong. " + ("It is worth keeping." if more > 0 and more >= 10 * max(worse, 0) else "Look at the wrong ones before keeping it." if more > 0 else "It does not help."),
                  f"{len(others)} of those are columns that had kept their own name.",
                  "Every suggestion that is used is a question to a person on the confirm screen." if not unasked else f"FAULT: {len(unasked)} suggestions are used without a question to a person: {', '.join(unasked[:5])}",
                  f"{len(asks)} questions to the AI, on average {sum(t['tokens_in'] for t in tokens) // max(len(tokens), 1)} tokens in and {sum(t['tokens_out'] for t in tokens) // max(len(tokens), 1)} out. {len(failed)} got no answer."]
    print("\n".join(lines))
    print(f"\n{time.time() - started:.0f} seconds")
    bad = [f"- {way}: {what}" for way, what in sorted(set(wrong) | {("with the AI", x) for x in others})]
    for x in bad[:12]: print(x)
    if len(bad) > 12: print(f"and {len(bad) - 12} more")
    if model:
        os.makedirs(os.path.join(HERE, "reports"), exist_ok=True)
        path = os.path.join(HERE, "reports", f"columns-{dt.datetime.now():%Y-%m-%d-%H%M}.md")
        with open(path, "w", encoding="utf-8") as f: f.write("\n".join([f"# Columns, with and without {model}", "", "```", *lines, "```", "", "## Wrong", "", *bad, ""]))
        print(f"Full report: {path}")


load()              # here, so that every worker has the reports too
if __name__ == "__main__": main()
