"""Make demo/made_up/company_folder.zip: a made-up shop's folder as a new customer would hand it over.

    python3 demo/make_company_folder.py            make the folder again
    python3 demo/make_company_folder.py --check    sort it and compare with what was planted

Data files under meaningless names, sales split over two files, two reports in one workbook, pictures in folders,
an older copy, a list nobody needs, a letter.
"""
import csv, io, json, os, subprocess, sys, tempfile, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
MADE, OUT = os.path.join(HERE, "made_up"), os.path.join(HERE, "made_up", "company_folder.zip")
# where each part of the data is in the folder. Sales are in two files, and one workbook holds two reports.
DATA = {"export (3).csv": "items", "Accounting/movements 2026.csv": "stock_rollforward"}
PARTS = ("items", "sales", "purchases", "stock", "stock_rollforward")
SPLIT = "2026-10-01"                                                                          # the first day of the second sales file


def sheet(rows, title="Sheet", **more):
    import openpyxl
    book, out = openpyxl.Workbook(), io.BytesIO()
    book.active.title = title
    for r in rows: book.active.append(r)
    for name, rs in more.items():
        extra = book.create_sheet(name)
        for r in rs: extra.append(r)
    book.save(out)
    return out.getvalue()


def files():
    part = lambda p: open(os.path.join(MADE, f"{p}.csv"), "rb").read()
    out = {name: (part(p), "data") for name, p in DATA.items()}
    table = lambda p: list(csv.reader(io.StringIO(part(p).decode())))
    def text(rows): f = io.StringIO(); csv.writer(f, lineterminator="\n").writerows(rows); return f.getvalue().encode()
    head, *sold = table("sales")
    first, second = [r for r in sold if r[0] < SPLIT], [r for r in sold if r[0] >= SPLIT]
    out["Accounting/report1.csv"], out["Accounting/report2.csv"] = (text([head, *first]), "data"), (text([head, *second]), "data")
    out["Accounting/book.xlsx"] = (sheet(table("purchases"), "Purchases", Stock=table("stock")), "data")
    out["Accounting/old/report1 backup.csv"] = (text([head, *first[:200]]), "skip")                                # fewer rows of the same report
    out["Accounting/report1 (copy).csv"] = (text([head, *first]), "skip")                                                # the same file twice
    out["Staff/holidays.xlsx"] = (sheet([["Employee", "From", "To"], ["Person A", "3 May", "9 May"], ["Person B", "1 June", "4 June"]]), "skip")
    out["Accounting/purchase orders draft.xlsx"] = (sheet([["Purchase plan"], ["Supplier", "Product", "How many"], ["Supplier A", "Wall panel oak", 40]]), "skip")
    out["Letters/welcome.txt"] = (b"A letter to a customer.\n", "skip")
    out["Accounting/2019 stock.xls"] = (b"old Excel format", "fix")
    with zipfile.ZipFile(os.path.join(MADE, "picture_pack.zip")) as z:
        for i in z.infolist():
            if not i.is_dir() and i.filename.lower().endswith((".jpg", ".jpeg", ".png", ".pdf", ".xlsx", ".csv")): out[f"Photos/{i.filename}"] = (z.read(i), "pictures")
    return out


def make():
    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as z:
        for name, (data, _) in files().items(): z.writestr(zipfile.ZipInfo(name, (2026, 12, 5, 9, 0, 0)), data)
    print(f"{OUT}: {len(files())} files")


def check():
    planted, wrong = files(), 0
    with tempfile.TemporaryDirectory() as d:
        with zipfile.ZipFile(OUT) as z: z.extractall(os.path.join(d, "in"))
        subprocess.run([sys.executable, os.path.join(HERE, "..", "folder_sorter.py"), os.path.join(d, "in"), os.path.join(d, "out")], check=True, stdout=subprocess.DEVNULL)
        got = json.load(open(os.path.join(d, "out", "sorted.json"), encoding="utf-8"))
        for f in got["files"]:
            want = planted[f["file"].split(" › ")[0]][1]
            # Of two files that are the same, either may be the copy.
            if f["pile"] != want and not f["file"].startswith("Accounting/report1"): wrong += 1; print(f"  WRONG {f['file']}: {f['pile']}, planted as {want}. {f['why']}")
        for p in PARTS:
            a, b = (sorted(csv.reader(open(x, encoding="utf-8"))) for x in (os.path.join(MADE, f"{p}.csv"), os.path.join(d, "out", "data", f"{p}.csv")))
            if a != b: wrong += 1; print(f"  WRONG {p}: not the full file")
    if {f["file"].split(" › ")[0] for f in got["files"]} != set(planted) or got["missing"]: wrong += 1; print("  WRONG", len(got["files"]), "files seen,", got["missing"], "missing")
    print(f"{len(planted)} files sorted, {wrong} wrong"); sys.exit(bool(wrong))


if __name__ == "__main__": check() if "--check" in sys.argv else make()
