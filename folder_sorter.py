"""Sort a folder of mixed company files: which hold data, which hold pictures, which are not needed, and why.

    python3 folder_sorter.py <source_folder> <output_folder> [recipe.yaml] [leave_out.json]

Files are recognised by what is inside them, never by their name alone. A report counts as one the shop's
recipe knows when it has that report's own column headers and its rows look the way the recipe says. Every sheet
of a workbook is looked at, and one with several sheets is listed sheet by sheet ("Book.xlsx › Sales"). Several
files of one sales or purchase report are used together, each for its own days. leave_out.json is a list of files
the owner does not want used. Everything runs on this computer. Nothing in the source folder is changed.

Writes to the output folder:
  sorted.json     every file with its pile (data, pictures, skip, fix), what it is and why it went there, and for
                  each part of the data which files it comes from and the days they cover
  progress.json   how far the reading is, for the loading screen
  data/           copies of the data files Plumb will use, named so that plumb_engine.py finds them
  pictures/       copies of the picture files, in their own folders
"""
import csv, datetime as dt, fnmatch, hashlib, io, json, os, re, shutil, sys, warnings, zipfile

import openpyxl, yaml

from plumb_engine import BY_DAY, MONTHS, Run, parse_date, share_days

warnings.filterwarnings("ignore", module="openpyxl")
PICTURES = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".tif", ".tiff", ".heic", ".heif"}
UNPACKED_LIMIT, UNPACKED_FILES = 1_000_000_000, 3000
PARTS = ("items", "sales", "purchases", "stock", "stock_rollforward")
# Plumb's own standard files, told apart by the columns only they have.
STANDARD = {
    "stock_rollforward": {"item", "opening_qty", "sold_qty", "closing_qty"},
    "items": {"item_code", "item_name", "item_kind"},
    "sales": {"date", "document_no", "item", "line_type", "quantity", "amount"},
    "purchases": {"date", "document_no", "item", "line_type", "quantity", "supplier"},
    "stock": {"item", "quantity", "as_of"},
}
# Words that hint at what an unknown table holds, tried in order. Only used to explain a file, never to load it.
HINTS = [
    ("purchases", r"pembelian|purchas|pemasok|supplier"),
    ("sales", r"penjualan|\bsales?\b|\bsold\b|terjual"),
    ("stock", r"\bstok|\bstock|\bkts\b|persediaan"),
    ("items", r"daftar.barang|kode.barang|nama.barang|item.(code|name)|\bsku\b|product.name"),
]


class NeedsPackage(Exception): pass


def old_excel(raw):
    """Every sheet of an .xls file, with dates and whole numbers as they would be in an .xlsx file."""
    try: import xlrd
    except ImportError: raise NeedsPackage("Reading old Excel files needs one more Python package. Run: pip3 install xlrd")
    book = xlrd.open_workbook(file_contents=raw, logfile=io.StringIO())
    def value(c):
        if c.ctype == xlrd.XL_CELL_DATE: return xlrd.xldate_as_datetime(c.value, book.datemode)
        if c.ctype == xlrd.XL_CELL_NUMBER: return int(c.value) if c.value == int(c.value) else c.value
        if c.ctype == xlrd.XL_CELL_BOOLEAN: return bool(c.value)
        return c.value if c.ctype == xlrd.XL_CELL_TEXT and c.value != "" else None
    return [(s.name, [tuple(value(c) for c in s.row(i)) for i in range(s.nrows)]) for s in book.sheets()]


def sheets_of(path):
    """[(sheet name, rows)] for every sheet with something in it, how many pictures are pasted in the file, and
    whether the engine can read the file as it is. The kind of file is read from its first bytes, not its name."""
    with open(path, "rb") as f: raw = f.read()
    if path.lower().endswith(".csv"):
        try: text = raw.decode("utf-8-sig")
        except UnicodeDecodeError: text = raw.decode("cp1252", "replace")
        first = text.split("\n", 1)[0]
        return [("", list(csv.reader(io.StringIO(text), delimiter=";" if first.count(";") > first.count(",") else ",")))], 0, True
    if raw.startswith(b"\xd0\xcf\x11\xe0"): sheets, pasted, ready = old_excel(raw), 0, False
    else:
        book = openpyxl.load_workbook(io.BytesIO(raw), data_only=True)
        sheets, pasted = [(ws.title, list(ws.iter_rows(values_only=True))) for ws in book.worksheets], sum(len(ws._images) for ws in book.worksheets)
        ready = path.lower().endswith(".xlsx") and len(sheets) == 1
    return [(name, rows) for name, rows in sheets if any(v not in (None, "") for r in rows for v in r)], pasted, ready


def one_sheet(rows, to):
    """One sheet as an .xlsx file of its own, row for row, so 'row 812' still means row 812 of the original."""
    book = openpyxl.Workbook()
    for n, r in enumerate(rows, 1):
        for c, v in enumerate(r, 1):
            if v is None: continue
            cell = book.active.cell(n, c, openpyxl.cell.cell.ILLEGAL_CHARACTERS_RE.sub("", v) if isinstance(v, str) else v)
            if isinstance(v, str): cell.data_type = "s"                         # text that starts with "=" stays text
    book.save(to)


def standard_part(rows):
    head = {str(v).strip().lower() for v in (rows[0] if rows else []) if v is not None}
    return next((part for part, need in STANDARD.items() if need <= head), None)


def recipe_report(rows, recipe):
    """The one report in the recipe this table is: it has every column the recipe reads, and rows of that kind."""
    reader, best = Run({}, recipe, "", ""), None
    for spec in recipe["files"]:
        try: at, cols = reader.header_map(rows, spec)
        except (ValueError, IndexError): continue
        need = {spec["row_is_data"]["header"]}
        for ing in spec["ingredients"].values():
            h = ing.get("header")
            if h: need |= set(h if isinstance(h, list) else [h])
        if not need <= set(cols): continue
        texts = {str(v).strip() for r in rows for v in r if isinstance(v, str)} if spec.get("doc_fields") else set()
        if not set((spec.get("doc_fields") or {}).values()) <= texts: continue
        key, pattern = cols[spec["row_is_data"]["header"]], re.compile(spec["row_is_data"]["pattern"])
        hits = sum(1 for r in rows if key < len(r) and r[key] is not None and pattern.search(str(r[key]).strip()))
        # A known report for days on which nothing happened: its columns are there, and no figures under them.
        if not hits and any(isinstance(v, (int, float)) for r in rows[at + 1:] for v in r): continue
        if (best is None or (hits > 0, len(need)) > (best[2] > 0, best[1])): best = (spec, len(need), hits)
    return (best[0], best[2]) if best else (None, 0)


def printed_at(rows):
    """'Tercetak pada 7 December 2026 - 18:31', near the end of an Accurate report. Two days in one cell are its period."""
    for r in reversed(rows):
        for v in r:
            m = isinstance(v, str) and re.search(r"(\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4})(?:\D+(\d{1,2}):(\d{2}))?", v)
            if m and m[2].lower() in MONTHS and len(re.findall(r"\d{1,2} [A-Za-z]{3,9} \d{4}", v)) == 1: return dt.datetime(int(m[3]), MONTHS[m[2].lower()], int(m[1]), int(m[4] or 0), int(m[5] or 0))
    return None


def newest_day(rows):
    """For reports that never say when they were made: the last day in them. A list with no days at all counts as the oldest."""
    days, now = [], dt.datetime.now()
    for r in rows:
        for v in r:
            if isinstance(v, dt.datetime): days.append(v)
            elif isinstance(v, str) and re.search(r"\d{4}", v) and len(v) < 60:
                for part in re.findall(r"\d{4}-\d{2}-\d{2}|\d{1,2}[ /.-](?:\d{1,2}|[A-Za-z]{3,9})[ /.-]\d{4}", v):
                    try: days.append(dt.datetime.combine(parse_date(part), dt.time()))
                    except (ValueError, KeyError): pass
    return max((d for d in days if d <= now), default=dt.datetime(2000, 1, 1))


def name_for_engine(path, sheet, rows, spec, recipe, used):
    """The engine picks files by the name a report normally has and the print time in it. A renamed file gets
    such a name back, with its own name kept inside, so 'Your files' still says where a row came from."""
    name, stamp = os.path.basename(path), recipe["file_label"]["printed_at"]
    if not (fnmatch.fnmatch(name, spec["match"]) and re.search(stamp["from_filename"], name)):
        when = printed_at(rows) or (newest_day(rows) if stamp.get("without") == "newest_day" else None)
        if not when: return None
        stem = re.sub(r"[^\w-]+", "_", os.path.splitext(name)[0] + (f"_{sheet}" if sheet else ""))
        name = spec["match"].replace("*", f"{stem}_{when.strftime(stamp['format'])}")
    stem, end = os.path.splitext(name)
    return next(n for n in (f"{stem}{f' ({i})' if i else ''}{end}" for i in range(9999)) if n not in used)


def title_of(rows):
    """What the file calls itself: the first lines that hold one piece of text and nothing else."""
    lone = [str(c[0]).strip() for r in rows[:4] if len(c := [v for v in r if v not in (None, "")]) == 1 and isinstance(c[0], str)]
    return lone[1] if len(lone) > 1 else lone[0] if lone else ""


def guess(rows):
    text = " ".join(str(v) for r in rows[:12] for v in r if isinstance(v, str)).lower()
    title = title_of(rows).lower()
    if not title and re.search(r"kode|code|sku", text) and re.search(r"nama|name", text) and not re.search(r"tanggal|\bdate\b", text):
        return "stock" if re.search(r"\bstok|\bstock", text) else "items"            # a plain list of items, one per row
    return next((part for where in (title, text) for part, words in HINTS if re.search(words, where)), None)


def pictures_in_pdf(path):
    """(pages, pages that hold a real picture). A logo or a line of a table does not count."""
    import pypdfium2 as pdfium
    import pypdfium2.raw as raw
    pdf = pdfium.PdfDocument(path)
    found = 0
    for page in pdf:
        w, h = page.get_size()
        for o in page.get_objects(filter=[raw.FPDF_PAGEOBJ_IMAGE], max_depth=5):
            l, b, r, t = o.get_bounds()
            if (r - l) * (t - b) > 0.01 * w * h: found += 1; break
    return len(pdf), found


def unpack(source, tell):
    """Zips are opened next to the other files, so what is inside them is sorted too."""
    bad = []
    for folder, _, names in list(os.walk(source)):
        for n in names:
            if not n.lower().endswith(".zip"): continue
            path = os.path.join(folder, n)
            tell(file=n)
            try:
                with zipfile.ZipFile(path) as z:
                    inside = [i for i in z.infolist() if not i.is_dir() and "__MACOSX" not in i.filename and not os.path.basename(i.filename).startswith(".")]
                    if len(inside) > UNPACKED_FILES or sum(i.file_size for i in inside) > UNPACKED_LIMIT: raise ValueError("too large")
                    home = os.path.realpath(path[:-4] + " (zip)")
                    for i in inside:
                        to = os.path.realpath(os.path.join(home, i.filename))
                        if not to.startswith(home + os.sep): raise ValueError("a file that points outside the zip")
                        os.makedirs(os.path.dirname(to), exist_ok=True)
                        with z.open(i) as a, open(to, "wb") as b: shutil.copyfileobj(a, b)
                os.remove(path)
            except Exception:
                bad.append(os.path.relpath(path, source))
    return bad


def main(source, out, recipe_path=None, leave_path=None):
    recipe = yaml.safe_load(open(recipe_path, encoding="utf-8")) if recipe_path else None
    leave = set(json.load(open(leave_path, encoding="utf-8"))) if leave_path else set()
    os.makedirs(out, exist_ok=True)
    def tell(**state):
        with open(os.path.join(out, "progress.new"), "w", encoding="utf-8") as f: json.dump(state, f)
        os.replace(os.path.join(out, "progress.new"), os.path.join(out, "progress.json"))
    for d in ("data", "pictures"):
        shutil.rmtree(os.path.join(out, d), ignore_errors=True); os.makedirs(os.path.join(out, d))
    broken_zips = unpack(source, tell)

    files, seen, reports, standards = [], {}, [], {}
    def put(path, pile, what, why, **more):
        if path in leave and pile in ("data", "pictures"): pile, why = "skip", "You left it out."
        files.append({"file": path, "pile": pile, "what": what, "why": why, "parts": [], **more}); return files[-1]
    paths = sorted(os.path.relpath(os.path.join(d, n), source) for d, _, names in os.walk(source) for n in names if not n.startswith((".", "~$")))
    paths.sort(key=lambda p: (len(os.path.basename(p)), p))        # of two files that are the same, keep the plainer name
    for i, path in enumerate(paths, 1):
        tell(file=os.path.basename(path), number=i, of=len(paths))
        full, end = os.path.join(source, path), os.path.splitext(path)[1].lower()
        if path in broken_zips: put(path, "fix", "Zip", "It could not be opened. Zip it again, or send the folder itself."); continue
        with open(full, "rb") as f: mark = hashlib.sha256(f.read()).hexdigest()
        if mark in seen: put(path, "skip", "Copy", f"The same file as {seen[mark]}."); continue
        seen[mark] = path
        if end in PICTURES: put(path, "pictures", "Picture", ""); continue
        if end == ".pdf":
            try: pages, found = pictures_in_pdf(full)
            except ImportError: put(path, "fix", "PDF", "Reading PDFs needs one more Python package. Run: pip3 install pypdfium2"); continue
            except Exception: put(path, "fix", "PDF", "It could not be opened. Check it is not password protected."); continue
            size = f"{pages} {'page' if pages == 1 else 'pages'}"
            if found: put(path, "pictures", f"Catalogue, {size}", f"Pictures on {found} of its {size}.")
            else: put(path, "skip", f"PDF, {size}", "It has no product pictures, and Plumb reads figures from Excel or CSV files only.")
            continue
        if end not in (".xlsx", ".xls", ".csv"): put(path, "skip", f"{end[1:].upper() or 'Unknown'} file", "Plumb does not read this kind of file."); continue
        try: sheets, pasted, ready = sheets_of(full)
        except NeedsPackage as e: put(path, "fix", "Old Excel file", str(e)); continue
        except Exception: put(path, "fix", "Table", "It could not be opened. Check it has no password, or save it again as .xlsx."); continue
        if not sheets: put(path, "skip", "Empty file", "There is nothing in it."); continue
        unknown, several = [], len(sheets) > 1
        for sheet, rows in sheets:
            name = f"{path} › {sheet}" if several else path
            part = standard_part(rows)
            if part:
                f = put(name, "data", "Plumb's standard file", "", rows=len([r for r in rows[1:] if any(v not in (None, "") for v in r)]))
                f["parts"] = [part]
                if f["pile"] == "data": standards.setdefault(part, []).append((f, rows, full))
                continue
            spec, hits = recipe_report(rows, recipe) if recipe else (None, 0)
            if not spec: unknown.append((name, rows)); continue
            title = title_of(rows) or "Report"
            if not hits: put(name, "skip", title, "There are no lines in it."); continue
            as_ = name_for_engine(path, sheet if several else "", rows, spec, recipe, {n for _, _, n in reports})
            if not as_: put(name, "fix", title, "It does not say when it was printed, so Plumb cannot tell which version is the newest. Export it again."); continue
            f = put(name, "data", title, "", rows=hits)
            f["parts"] = list(spec["sections"])
            if f["pile"] != "data": continue
            if ready and end == ".xlsx": shutil.copyfile(full, os.path.join(out, "data", as_))
            else: one_sheet(rows, os.path.join(out, "data", as_))
            reports.append((spec, f, as_))
        if pasted or sum(1 for _, rows in unknown for r in rows for v in r if isinstance(v, str) and os.path.splitext(v.strip())[1].lower() in PICTURES) >= 2:
            put(path, "pictures", "Picture list", "It says which picture belongs to which item."); continue
        for name, rows in unknown: put(name, "unknown", title_of(rows) or "Table", "", guess=guess(rows))

    # Several files of one report: the engine's own rules choose, so what is shown here is what will be loaded.
    data, parts = os.path.join(out, "data"), {}
    base = lambda f: os.path.basename(f["file"])
    def from_days(f, days, others, only_here):
        """What a file adds when each file gives its own days."""
        if not days: f.update(pile="skip", why=f"Every day in it is already in {base(others[0]) if len(others) == 1 else 'the other files of this report'}.")
        elif others: f["why"] = "Used together with the other files of this report, each for its own days."
        if only_here: f["why"] += f" It also has {only_here} {'document' if only_here == 1 else 'documents'} for days read from another file. Those are left out."
    if reports:
        by_name = {name: f for _, f, name in reports}
        run, day = Run(yaml.safe_load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "shopping_list.yaml"), encoding="utf-8")), recipe, data, ""), None
        for spec in sorted(recipe["files"], key=lambda s: "items" not in s["sections"]):
            mine = [f for s, f, _ in reports if s is spec]
            if not mine: continue
            if set(spec["sections"]) <= set(BY_DAY) and spec.get("role") != "enrich":
                try: shares, stretches = run.gather(spec, day)
                except Exception:
                    for _, f, name in reports:
                        if f in mine: f.update(pile="fix", why="Its columns are known, but its rows could not be read. Export it again."); os.remove(os.path.join(data, name))
                    continue
                for entry, out_ in sorted(shares, key=lambda x: not x[0].get("other_shop")):
                    f = by_name[entry["file"]]
                    if len(mine) > 1: f["rows"] = len(out_)
                    if entry.get("other_shop"): f.update(pile="fix", why=f"It covers the same days as another file but holds {entry['only_here']} other documents. If it is from another branch, import that branch on its own.")
                    else: from_days(f, entry.get("days_given"), [x for x in mine if x is not f and x["pile"] == "data"], entry.get("only_here"))
                parts[spec["sections"][0]] = {"files": [f["file"] for f in mine if f["pile"] == "data"], "rows": sum(len(o) for _, o in shares), "days": stretches}
                for _, f, name in reports:
                    if f in mine and f["pile"] != "data": os.remove(os.path.join(data, name))
                continue
            if spec.get("role") == "enrich": continue                        # every invoice report is read, for the documents in it
            chosen = run.pick(spec, day)
            if "items" in spec["sections"]: day = re.search(recipe["file_label"]["printed_at"]["from_filename"], chosen)[1][:6]
            keep = by_name[os.path.basename(chosen)]
            for s, f, name in reports:
                if s is not spec or f is keep: continue
                os.remove(os.path.join(data, name))
                f.update(pile="skip", why=f"Another run of the same report. Plumb uses {base(keep)}, " +
                         ("the newest one." if "items" in spec["sections"] else "the one that fits the item list best."))
            for part in spec["sections"]: parts[part] = {"files": [keep["file"]], "rows": keep["rows"], "days": []}
        # The engine reads the shop's own reports or the standard files, not a mix.
        for same in standards.values():
            for f, _, _ in same: f.update(pile="skip", why="The shop's own reports are used instead.")
    else:
        covers = []
        for part, same in standards.items():
            same.sort(key=lambda x: -x[0]["rows"])
            (best, rows, full), rest, stretches = same[0], [f for f, _, _ in same[1:]], []
            table = lambda rows: (lambda head: [dict(zip(head, r)) for r in rows[1:] if any(v not in (None, "") for v in r)])([str(v or "").strip().lower() for v in rows[0]])
            joined = None
            if part in BY_DAY:
                try:
                    tables = [table(r) for _, r, _ in same]
                    lines = [[(dt.date.fromisoformat(str(x["date"])[:10]), x["document_no"]) for x in t] for t in tables]
                    shares, stretches = share_days([(min(d for d, _ in l), max(d for d, _ in l), l) for l in lines])
                    joined = [[t[i] for i in s["keep"]] for t, s in zip(tables, shares)]
                    for (f, _, _), s in zip(same, shares):
                        f["rows"] = len(s["keep"])
                        if s["only_here"] * 2 > s["others"] > 0: f.update(pile="fix", why=f"It covers the same days as {base(best)} but holds {s['only_here']} other documents. If it is from another branch, import that branch on its own.")
                        else: from_days(f, s["days"], [x for x, _, _ in same if x is not f and x["pile"] != "fix"], s["only_here"])
                except ValueError: joined, stretches = None, []             # a date that cannot be read: use the fullest file only
            to, used = os.path.join(data, f"{part}.csv"), [f for f, _, _ in same if f["pile"] == "data"]
            if joined and len(used) > 1:
                head = list(dict.fromkeys(k for t in joined for x in t for k in x))
                with open(to, "w", newline="", encoding="utf-8") as f:
                    w = csv.DictWriter(f, head); w.writeheader(); w.writerows(x for t in joined for x in t)
                covers += [(part, a, b) for a, b in stretches]
            else:
                if not joined:
                    for f in rest: f.update(pile="skip", why=f"A second file for the same part. Plumb uses {base(best)}, which has more rows.")
                if full.lower().endswith(".csv"): shutil.copyfile(full, to)
                else:
                    with open(to, "w", newline="", encoding="utf-8") as f: csv.writer(f).writerows(rows)
            parts[part] = {"files": [f["file"] for f, _, _ in same if f["pile"] == "data"], "rows": sum(f["rows"] for f, _, _ in same if f["pile"] == "data"), "days": stretches}
        if covers:
            with open(os.path.join(data, "covers.csv"), "w", newline="", encoding="utf-8") as f: csv.writer(f).writerows([("section", "first", "last"), *covers])
    names = {"items": "an item list", "sales": "sales", "purchases": "purchases", "stock": "stock"}
    for f in files:
        if f["pile"] != "unknown": continue
        part = f.pop("guess")
        f["unlearned"] = part not in parts                 # layout_learner.py may be able to work out its columns
        if part in parts: f.update(pile="skip", why=f"It looks like {names[part]}. Plumb already takes that from {os.path.basename(parts[part]['files'][0])}.")
        elif part: f.update(pile="fix", why=f"It looks like {names[part]}, but Plumb has not learned this layout for your shop yet.")
        else: f.update(pile="skip", why="Plumb does not recognise this table, so it will not use it.")
    for f in files:
        if f["pile"] != "pictures": continue
        to = os.path.join(out, "pictures", f["file"])
        os.makedirs(os.path.dirname(to), exist_ok=True); shutil.copyfile(os.path.join(source, f["file"]), to)
    files.sort(key=lambda f: f["file"].lower())
    result = {"files": files, "parts": parts, "found": [p for p in PARTS if p in parts], "missing": [p for p in PARTS if p not in parts], "recipe": bool(recipe)}
    with open(os.path.join(out, "sorted.json"), "w", encoding="utf-8") as f: json.dump(result, f, ensure_ascii=False, indent=1, default=str)
    count = {p: sum(f["pile"] == p for f in files) for p in ("data", "pictures", "skip", "fix")}
    print(f"{len(files)} files: {count['data']} data, {count['pictures']} pictures, {count['skip']} not needed, {count['fix']} to fix")
    for f in files: print(f"  {f['pile']:9} {f['file']}  ({f['what']}) {f['why']}")


if __name__ == "__main__":
    if len(sys.argv) not in (3, 4, 5): sys.exit(__doc__)
    main(*[a or None for a in sys.argv[1:]])
