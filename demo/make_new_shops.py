"""Three made-up shops whose reports look like nothing Plumb has a recipe for, to test layout_learner.py.

    python3 demo/make_new_shops.py <folder>     write the three shops' files, to look at or to try in Plumb
    python3 demo/make_new_shops.py --check      learn each shop's layouts, import with them, compare with the truth
    python3 demo/make_new_shops.py --confirm    the same with column names that say nothing, and a person who corrects the draft
                                                (about 5 minutes; name shops or columns after it for only those, such as: --confirm receipts)

The goods and sales are the made-up shop in demo/made_up, written the way three different shops would write them:
  notebook   a hand-kept Indonesian workbook: a sheet per month, the receipt number only on its first line, totals
  till       English exports of a till: US dates in one file, figures as text, phone numbers, refunds as a minus
  receipts   receipts one under the other, each with its own small table and total
"""
import csv, itertools, json, os, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
from collections import defaultdict

import openpyxl

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..")
rows_of = lambda part: list(csv.DictReader(open(os.path.join(HERE, "made_up", f"{part}.csv"), encoding="utf-8")))
MONTHS = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"]


def workbook(path, **sheets):
    book = openpyxl.Workbook(); book.remove(book.active)
    for name, rows in sheets.items():
        ws = book.create_sheet(name)
        for r in rows: ws.append(r)
    book.save(path)


def table(path, rows, delimiter=","):
    with open(path, "w", newline="", encoding="utf-8") as f: csv.writer(f, delimiter=delimiter).writerows(rows)


def data():
    d = {p: rows_of(p) for p in ("items", "sales", "purchases", "stock", "stock_rollforward")}
    # the made-up shop writes one line per receipt; here every fourth one goes on the receipt before it, as in a real shop
    for n, (above, line) in enumerate(zip(d["sales"], d["sales"][1:])):
        if n % 4 == 0 and above["date"] == line["date"] and above["line_type"] == line["line_type"]: line["document_no"] = above["document_no"]
    d["name"] = {i["item_code"]: i["item_name"] for i in d["items"]}
    d["cost"] = {i["item_code"]: round(float(i["selling_price"] or 0) * 0.6, -2) for i in d["items"]}
    d["have"] = {s["item"]: float(s["quantity"]) for s in d["stock"]}
    return d


day = lambda iso, form: form.format(y=iso[:4], m=iso[5:7], d=iso[8:10])
less = lambda line: -1 if line["line_type"] == "return" else 1
rupiah = lambda n: f"{n:,.0f}".replace(",", ".") + ",00"


def notebook(d, to):
    items = [["TOKO MAJU MUNDUR"], ["Daftar harga dan stok per 05/12/2026"], [],
             ["No", "Nama Produk", "Kode", "Kelompok", "Sat.", "Harga Jual", "Modal", "Sisa Stok", "Ket"]]
    for n, i in enumerate(d["items"], 1):
        c = i["item_code"]
        items.append([n, i["item_name"], c, i["category"], i["unit"] or None, float(i["selling_price"] or 0), d["cost"][c], d["have"].get(c, 0), None])
    workbook(os.path.join(to, "harga.xlsx"), Sheet1=items)
    months, seen = defaultdict(list), None
    for s in sorted(d["sales"], key=lambda s: (s["date"], s["document_no"])):
        m, first, q, a = int(s["date"][5:7]) - 1, s["document_no"] != seen, float(s["quantity"]) * less(s), float(s["amount"]) * less(s)
        seen = s["document_no"]
        months[m].append([day(s["date"], "{d}/{m}/{y}") if first else None, s["document_no"] if first else None, "Pak Budi" if first else None, d["name"][s["item"]], q, a / q, a])
    sheets = {}
    for m, lines in sorted(months.items()):
        sheets[MONTHS[m]] = [[f"Penjualan bulan {MONTHS[m]} 2026"], [], ["Tgl", "No Nota", "Pembeli", "Nama Barang", "Jml", "Harga", "Jumlah"], *lines, ["TOTAL", None, None, None, None, None, sum(l[6] for l in lines)]]
    workbook(os.path.join(to, "buku 2026.xlsx"), **sheets)
    table(os.path.join(to, "belanja.csv"), [["Tanggal", "Supplier", "No Faktur", "Barang", "Banyak", "Harga Beli", "Total"]] + [
        [day(p["date"], "{d}/{m}/{y}"), p["supplier"], p["document_no"], d["name"][p["item"]], f"{float(p['quantity']) * less(p):g}", rupiah(d["cost"][p["item"]]), rupiah(d["cost"][p["item"]] * float(p["quantity"]) * less(p))] for p in d["purchases"]], ";")
    return {"items", "sales", "purchases", "stock"}


def till(d, to):
    money = lambda n: f"{n:,.2f}"
    table(os.path.join(to, "products_export.csv"), [["SKU", "Product Name", "Type", "Category", "UOM", "Retail Price", "Cost Price", "In Stock"]] + [
        [i["item_code"], i["item_name"], "Service" if i["item_kind"] == "service" else "Goods", i["category"], i["unit"], money(float(i["selling_price"] or 0)), money(d["cost"][i["item_code"]]), f"{d['have'].get(i['item_code'], 0):g}"] for i in d["items"]])
    table(os.path.join(to, "orders_export.csv"), [["Order ID", "Order Date", "Customer Name", "Phone", "SKU", "Item", "Units", "Unit Price", "Line Total", "Paid with"]] + [
        [s["document_no"].replace("SRT", "SI"), s["date"] + " 14:05", "A. Person", "0812000111", s["item"], d["name"][s["item"]], f"{float(s['quantity']) * less(s):g}", money(float(s["amount"]) / float(s["quantity"])), money(float(s["amount"]) * less(s)), "Cash"] for s in d["sales"]])
    table(os.path.join(to, "po_lines.csv"), [["PO Number", "Date", "Vendor", "SKU", "Quantity", "Unit Cost", "Amount"]] + [
        [p["document_no"], day(p["date"], "{m}/{d}/{y}"), p["supplier"], p["item"], f"{float(p['quantity']) * less(p):g}", money(d["cost"][p["item"]]), money(d["cost"][p["item"]] * float(p["quantity"]) * less(p))] for p in d["purchases"]])
    table(os.path.join(to, "movement.csv"), [["Stock movement 2026-01-01 to 2026-12-05"], ["SKU", "Product", "Opening", "In", "Out", "Adjustment", "Closing"]] + [
        [r["item"], d["name"][r["item"]], *(f"{float(r[k]):g}" for k in ("opening_qty", "purchased_qty", "sold_qty", "adjustment_qty", "closing_qty"))] for r in d["stock_rollforward"]])
    return {"items", "sales", "purchases", "stock_rollforward"}


def receipts(d, to):
    workbook(os.path.join(to, "barang.xlsx"), Barang=[["Kode Barang", "Nama Barang", "Jenis", "Satuan", "Harga"]] + [
        [i["item_code"], i["item_name"], "Jasa" if i["item_kind"] == "service" else "Barang", i["unit"] or None, float(i["selling_price"] or 0)] for i in d["items"]])
    notes = defaultdict(list)
    for s in d["sales"]: notes[(s["date"], s["document_no"])].append(s)
    out = [["Laporan Nota Penjualan"], ["Periode 01 Jan 2026 - 05 Des 2026"], []]
    for (date, number), lines in sorted(notes.items()):
        out += [["No. Nota", ":", number, None, "Pelanggan", ":", "Bu Ani"], ["Tanggal", ":", day(date, "{d}-{m}-{y}")], ["Kode", "Nama", None, "Qty", "Harga", None, "Subtotal"]]
        out += [[s["item"], d["name"][s["item"]], None, float(s["quantity"]) * less(s), float(s["amount"]) / float(s["quantity"]), None, float(s["amount"]) * less(s)] for s in lines]
        out += [[None, None, None, None, "Total", ":", sum(float(s["amount"]) * less(s) for s in lines)], []]
    workbook(os.path.join(to, "nota.xlsx"), Nota=out)
    return {"items", "sales"}


SHOPS = {"notebook": notebook, "till": till, "receipts": receipts}
COMPARE = {"items": ["item_code", "item_name", "item_kind", "category", "selling_price"], "sales": ["date", "document_no", "item", "line_type", "quantity", "amount"],
           "purchases": ["date", "document_no", "item", "line_type", "quantity", "supplier"], "stock": ["item", "quantity", "as_of"],
           "stock_rollforward": ["item", "period_from", "period_to", "opening_qty", "purchased_qty", "sold_qty", "adjustment_qty", "closing_qty"]}


def figure(v):
    try: return f"{float(v):.2f}"
    except ValueError: return v.strip()


def rename(folder, names):
    """Give columns a name that says nothing, in every file."""
    for f in os.listdir(folder):
        path = os.path.join(folder, f)
        if f.endswith(".csv"):
            with open(path, encoding="utf-8", newline="") as h: text = h.read()
            sign = ";" if text.split("\n")[0].count(";") > text.split("\n")[0].count(",") else ","
            table(path, [[names.get(v, v) if n < 2 else v for v in r] for n, r in enumerate(csv.reader(text.splitlines(), delimiter=sign))], sign)
            continue
        book = openpyxl.load_workbook(path)
        for sheet in book:
            for row in sheet.iter_rows():
                for c in row:
                    if isinstance(c.value, str) and c.value in names: c.value = names[c.value]
        book.save(path)


def person(source, out, shop, truth, run):
    """Someone who knows what every column is: corrects the draft and answers its questions, the way the confirm screen does.
    truth: {file: {column: meaning}}. Returns how many things they had to say."""
    answers, said_ = {}, 0
    path = out + ".answers.json"
    for _ in range(40):
        with open(path, "w", encoding="utf-8") as f: json.dump(answers, f)
        step = run("layout_learner.py", source, out, shop, path)
        if step.returncode: return step.stderr[-500:]
        with open(os.path.join(out, "draft.json"), encoding="utf-8") as f: draft = json.load(f)
        give = None
        for r in draft["reports"]:
            real = truth.get(r["file"], {})
            if r["same_as"] or not (r["parts"] or r["questions"]): continue
            wrong = [(c["column"], real[c["column"]]) for c in r["columns"] if c["means"] != real.get(c["column"]) and real.get(c["column"]) in SAYS and c["column"] not in answers.get(r["key"], {}).get("columns", {})]
            if wrong: give = r["key"], {"columns": dict(wrong[:1])}; break
            if r["questions"]:
                q = r["questions"][0]
                right = next((o for o in q["options"] for h, m in o["set"].get("columns", {}).items() if m and real.get(h) == m), None)
                plain = {"ppn": "not_known", "services": "goods_only"}.get(q["id"])
                give = r["key"], (right or next((o for o in q["options"] if o["label"] in (plain, "none") or plain is None and q["id"].startswith("guess:") and o["label"] == "no"), q["options"][0]))["set"]; break
        if not give: return said_
        said_ += 1
        mine = answers.setdefault(give[0], {})
        for k, v in give[1].items(): mine[k] = {**mine.get(k, {}), **v} if isinstance(v, dict) else v
    return "the questions never end"


# What the confirm screen lets a person choose.
SAYS = {"item_code", "item_name", "kind", "category", "unit", "price", "stock_qty", "stock_day", "date", "document_no", "quantity", "amount", "cost", "supplier", "opening", "bought", "sold", "adjusted", "closing"}


def check(shop, d, hide=None, means=None):
    """hide: columns whose names say nothing, put right by a person who knows the truth."""
    say = []
    with tempfile.TemporaryDirectory() as t:
        source, learned, sorted_, std = (os.path.join(t, x) for x in ("in", "learned", "sorted", "std"))
        os.makedirs(source); os.makedirs(std)
        parts = SHOPS[shop](d, source)
        run = lambda *a: subprocess.run([sys.executable, "-W", "ignore", *a], cwd=ROOT, capture_output=True, text=True)
        if hide:
            names = {h: f"Kolom {chr(65 + n)}" for n, h in enumerate(hide)}
            rename(source, names)
            took = person(source, learned, shop, {f: {names.get(c, c): m for c, m in cols.items()} for f, cols in means.items()}, run)
            if isinstance(took, str): return [f"  STOPPED {took}"]
            say.append(f"  {took} things said")
        steps = [*([] if hide else [run("layout_learner.py", source, learned, shop)]), run("folder_sorter.py", source, sorted_, os.path.join(learned, "draft.yaml")),
                 run("plumb_engine.py", "shopping_list.yaml", os.path.join(learned, "draft.yaml"), os.path.join(sorted_, "data"), std)]
        for s in steps:
            if s.returncode: say.append("  STOPPED " + (s.stderr or s.stdout)[-700:]); break
        for part in COMPARE:
            path = os.path.join(std, f"{part}.csv")
            got = list(csv.DictReader(open(path, encoding="utf-8"))) if os.path.exists(path) else []
            if part not in parts:
                if got: say.append(f"  WRONG {part}: {len(got)} lines, but this shop has no such report")
                continue
            # a till gives a refund the number of its order, a hand-kept list may leave the kind of item out
            truth = [dict(r) for r in d[part]]
            if shop == "till" and part == "sales":
                for r in truth: r["document_no"] = r["document_no"].replace("SRT", "SI")
            for r in truth:
                if part == "items" and shop == "notebook": r["item_kind"] = "stock"
                if part == "items" and shop == "receipts": r["category"] = ""
                if part == "stock" and shop == "notebook": r["as_of"] = "2026-12-05"
            if part == "stock" and shop == "notebook":
                have = {r["item"] for r in truth}
                truth += [dict(item=i["item_code"], quantity="0", as_of="2026-12-05") for i in d["items"] if i["item_code"] not in have]
            key = lambda rows, cols: sorted(tuple(figure(r.get(c) or "") for c in cols) for r in rows)
            wrong = [c for c in COMPARE[part] if key(truth, [c]) != key(got, [c])]
            same = key(truth, COMPARE[part]) == key(got, COMPARE[part])
            say.append(f"  {'ok   ' if same else 'WRONG'} {part}: {len(got)} of {len(truth)} lines" + ("" if same else f", differs in {', '.join(wrong) or 'how the columns go together'}"))
        path = os.path.join(learned, "draft.json")
        if os.path.exists(path): say += [f"  asks  {r['file']}: {q['question']}" for r in json.load(open(path, encoding="utf-8"))["reports"] for q in r["questions"]]
        if means is None and os.path.exists(path):
            with open(path, encoding="utf-8") as f: say.append({r["file"]: {c["column"]: c["means"] for c in r["columns"]} for r in json.load(f)["reports"]})
    return say


def check_ai():
    """What an AI says about a column is a question to a person or nothing, and what it is shown holds nothing private."""
    sys.path.insert(0, ROOT)
    from layout_learner import Learner, Table
    names = [f"Lampu Meja {c}" for c in "ABCDEFGHIJKLMNOPQRST"]
    moves = lambda *more: [["Mutasi 01/11/2026 - 30/11/2026"], ["Lokasi", "Uraian", "Stok Awal", "Masuk", "Keluar", "Stok Akhir", *more]] + [[f"Rak {'ABCD'[n % 4]}", x, 20 + n, 5, n % 4, 25 + n - n % 4, *[7 + n] * len(more)] for n, x in enumerate(names)]
    items = [["Kode Barang", "Nama Barang", "Harga Jual", "Kategori"]] + [[f"L{n:03}", x, 5000 + n, "Lampu"] for n, x in enumerate(names)]
    def one(rows, ai=None, items=None):
        tables = [Table("mutasi.csv", "", rows)] + ([Table("items.csv", "", items)] if items else [])
        return next(r for r in Learner(tables, "x", {tables[0].key: {"ai": ai}} if ai is not None else {}).learn().summary()["reports"] if r["file"] == "mutasi.csv")
    asks = lambda r, h: any(q["v"].get("header") == h for q in r["questions"])
    means = lambda r, h: next(c["means"] for c in r["columns"] if c["column"] == h)
    says = lambda h, m: {h: {"means": m, "why": "x"}}
    packet = json.dumps(one(moves("Ibu Ani 0812-3456-7890", "Rek 5271234567", "Pak Budi"))["for_ai"] or {})
    tests = {
        "the item of a stock movement report is asked about": asks(one(moves(), says("Uraian", "item_name")), "Uraian") and asks(one(moves(), says("Lokasi", "item_name")), "Lokasi"),
        "a shelf is not taken for the item when there is an item list": means(one(moves(), says("Lokasi", "item_name"), items), "Lokasi") is None,
        "answers of the wrong shape are passed over": all(one(moves(), x)["file"] for x in ({"Uraian": None}, {"Uraian": {"means": ["a"]}}, ["a"], {"Nope": {"means": "price"}}, {})),
        "the AI is shown no item, person, phone or account number": len(packet) > 100 and not any(x in packet for x in ("Lampu", "Rak A", "Ani", "Budi", "0812", "5271")),
    }
    return [("  ok    " if good else "  WRONG ") + what for what, good in tests.items()]


if __name__ == "__main__":
    if len(sys.argv) != 2 and sys.argv[1:2] != ["--confirm"]: sys.exit(__doc__)
    d = data()
    if sys.argv[1] not in ("--check", "--confirm"):
        for shop, make in SHOPS.items(): os.makedirs(os.path.join(sys.argv[1], shop), exist_ok=True); make(d, os.path.join(sys.argv[1], shop))
        sys.exit()
    with ThreadPoolExecutor(4) as pool:
        plain = dict(zip(SHOPS, pool.map(lambda shop: check(shop, d), SHOPS)))
        truths = {shop: lines.pop() for shop, lines in plain.items()}
        if sys.argv[1] == "--check":
            plain["what the AI may do"] = check_ai()
            for shop, lines in plain.items(): print(shop, *lines, sep="\n")
            sys.exit(any("WRONG" in line or "STOPPED" in line for lines in plain.values() for line in lines))
        # every column that Plumb uses once, and every pair that stands in one report
        tries = []
        for shop, files in truths.items():
            for cols in {json.dumps(c, sort_keys=True) for c in files.values()}:
                useful = [c for c, m in json.loads(cols).items() if m in SAYS]
                tries += [(shop, h) for n in (1, 2) for h in itertools.combinations(useful, n) if n == 1 or sum(map(ord, "".join(h))) % 4 == 0]
        tries = sorted(x for x in set(tries) if not sys.argv[2:] or x[0] in sys.argv[2:] or set(x[1]) & set(sys.argv[2:]))
        results = list(pool.map(lambda x: check(x[0], d, x[1], truths[x[0]]), tries))
    bad = [(x, lines) for x, lines in zip(tries, results) if any("WRONG" in l or "STOPPED" in l for l in lines)]
    for (shop, hidden), lines in bad: print(shop, "with", " and ".join(hidden), "hidden", *lines, sep="\n  ")
    print(f"{len(tries)} tries with one or two column names hidden: after a person confirmed, {len(tries) - len(bad)} gave the true figures and {len(bad)} did not")
    sys.exit(bool(bad))
