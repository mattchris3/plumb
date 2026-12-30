"""Work out how a new shop's reports are laid out, and draft the recipe that reads them.

    python3 layout_learner.py <source_folder> <output_folder> [shop name] [answers.json] [recipe.yaml] [known_items.csv]
    python3 layout_learner.py --prove <source_folder> <output_folder> [known_items.csv]
    python3 layout_learner.py --save <output_folder> <recipe.yaml> <who confirmed it>

For every table in the folder: where the column names are, how the rows are built, and what each column means. A
column is judged by its name (Indonesian or English) and by what is in it, and both have to agree before it counts
as sure. Nothing is guessed silently: a column nobody is sure of is listed with a question. This program uses no AI,
sends nothing anywhere, and does not change the source files. For a column it cannot place, it prepares what an AI may
see (for_ai in draft.json): the column names and a few rows with every letter and digit masked. Asking the AI is up to
the person (assistant/src/columns.ts), and what it says comes back in answers.json as a suggestion that still has to be confirmed.

Writes to the output folder:
  draft.yaml   a recipe for folder_sorter.py and plumb_engine.py, not approved by anyone yet
  draft.json   for a person: every report, every column with what Plumb thinks it is and why, and the open questions

answers.json holds what a person said about each layout: which column is what, and the answers to the questions. With
it the same draft is made again, their word first. recipe.yaml is what this shop confirmed before: reports in it are
left alone, and new ones are added to it. --prove reads the files with the draft, exactly as an import would, and
writes proof.json. --save keeps the draft as the shop's recipe, and refuses while a question is open.
"""
import csv, datetime as dt, hashlib, json, os, re, shutil, subprocess, sys, tempfile
from collections import Counter, defaultdict

import yaml

from folder_sorter import recipe_report, sheets_of, standard_part, title_of
from plumb_engine import parse_date, parse_number

TABLES = (".xlsx", ".xls", ".csv")
TOTAL = r"(?i:grand total|sub ?total|total|jumlah)\b"

# What a column can be: (meaning, words in its name, what must be in it). The first that fits both is taken, so
# narrow meanings come before wide ones. "private" columns are never read: they hold people, not goods.
MEANINGS = [
    ("private", r"\b(telp|telepon|phone|hp|wa|whatsapp|alamat|address|e-?mail|npwp|nik|pelanggan|customer|pembeli|buyer|konsumen|client|kepada|penerima|sales ?(man|person)|kasir|cashier)\b", "any"),
    ("note", r"\b(keterangan|catatan|memo|remarks?|notes?|ket)\b", "any"),
    ("counter", r"^(no|nr|nomor|urut|no urut|#|row|s/?n)\W*$", "counter"),
    ("stock_day", r"\b(as of|(stok|stock|saldo) (per|at|on|date)|(tanggal|tgl|date) (stok|stock|opname))\b", "date"),
    ("date", r"\b(tanggal|tgl|date|waktu)\b", "date"),
    ("due", r"\b(jatuh tempo|due)\b", "any"),
    ("tax", r"\b(ppn|pajak|tax|vat)\b", "any"),
    ("discount", r"\b(disc|discount|diskon|potongan)\b", "any"),
    ("supplier", r"\b(pemasok|supplier|vendor|distributor)\b", "words"),
    ("supplier_code", r"\b(pemasok|supplier|vendor|distributor)\b", "any"),
    ("document_no", r"^(nomor|no|number)\W*$|\b(no|nomor|id|number)\W*(faktur|nota|invoice|bukti|transaksi|pesanan|dokumen|order|po|so|sj)\b|\b(faktur|nota|invoice|bukti|transaksi|pesanan|dokumen|document|doc|order|receipt|transaction|po|so)\W*(no|number|id|nomor|#)?\W*$", "code"),
    ("item_code", r"\b(kode|code|sku|plu|part no|(item|product|artikel|article)\W*(no|id|number))\b", "code"),
    ("barcode", r"\b(barcode|ean|gtin|upc)\b", "code"),
    ("cost", r"(?=.*\b(harga|hrg|price|biaya)\b).*\b(beli|modal|pokok|buy|buying|purchase)\b|\b(hpp|cost|modal)\b", "number"),
    ("price", r"\b(harga|hrg|price|tarif)\b|^@", "number"),
    ("stock_qty", r"\b(stok|stock|on hand|tersedia|available|sisa|persediaan)\b|\b(kts|kuantitas|qty|quantity)\b.*\b(gudang|gdng|warehouse|semua|all)\b|\binventory (quantity|qty)\b", "number"),
    ("quantity", r"\b(kuantitas|kts|qty|quantity|jml|banyaknya|banyak|units?( sold)?)\b", "number"),
    ("amount", r"\b(total|amount|sub ?total|nilai|penjualan|pembelian|sales|purchases?|netto?|bruto)\b", "number"),
    ("quantity", r"\bjumlah\b", "number"),
    ("unit", r"\b(satuan|unit|uom|sat)\b", "unit"),
    ("kind", r"\b(jenis|tipe|type)\b", "few"),
    ("category", r"\b(kategori|category|grup|group|golongan|kelompok|departemen|department)\b", "words"),
    ("item_name", r"\b(nama|name)\b|\b(barang|produk|product|item|artikel|article|deskripsi|description)\b", "words"),
]
# The columns of a stock movement report. "in" and "out" are a figure per item over a period.
MOVES = [
    ("opening", r"\b(awal|opening|begin\w*)\b"), ("closing", r"\b(akhir|closing|ending|end)\b"),
    ("bought", r"\b(pembelian|beli|purchase[ds]?|bought|masuk|in|received)\b"), ("sold", r"\b(penjualan|jual|sales|sold|keluar|out)\b"),
]
ADJUST = r"\b(penyesuaian|adjust\w*|koreksi|correction\w*|lain\w*|others?|produksi|production|transfer\w*|mutasi|pindah|rusak|damage\w*|hilang|lost|retur\w*|opname|selisih|differences?)\b"
VALUE = r"\b(nilai|value|harga|rp|rupiah|cost|amount)\b"
SELLS, BUYS = r"\b(penjualan|sales?|sold|terjual|omzet)\b", r"\b(pembelian|purchas\w*|pemasok|supplier|buying|bought)\b"
REPORT = r"\b(daftar|list|laporan|report|rincian|stok|stock|barang|items?|products?|produk|harga)\b"
RETURNS = r"^(SRT|PRT|RT|RTR|RET|RJ|RB|SR|PR|CN|DN)$"
SERVICE = r"(?i)^(jasa|service|svc|non.?persediaan|non.?inventory|non.?stock|ongkos|biaya)"
GOODS = r"(?i)^(persediaan|inv|inventory|stock|barang|goods|product|produk)"

# What a person can say a column is, and what has to be in it for that.
MOVED = {"opening": "opening", "closing": "closing", "bought": "bought", "sold": "sold", "adjusted": "other"}
MUST_HOLD = {**dict.fromkeys(("price", "cost", "stock_qty", "quantity", "amount", *MOVED), "number"), "date": "date", "stock_day": "date"}

# What each kind of report is read for.
FITS = {
    "items": ["item_code", "item_name", "kind", "category", "unit", "price", "stock_qty", "stock_day"], "stock": ["item_code", "item_name", "unit", "stock_qty", "stock_day"],
    "sales": ["date", "document_no", "item_code", "item_name", "quantity", "unit", "price", "amount"], "purchases": ["date", "document_no", "item_code", "item_name", "quantity", "unit", "cost", "amount", "supplier"],
    "stock_rollforward": ["item_code", "item_name", "opening", "bought", "sold", "adjusted", "closing"],
}
# What a report is poorer without, so an AI is worth asking when it is missing.
NEEDS = {"items": ["price", "category"], "stock": [], "sales": ["document_no", "amount"], "purchases": ["document_no", "supplier"], "stock_rollforward": ["bought", "sold"]}
QUESTION = {
    "date": "Is '{}' the day of the sale or purchase?", "document_no": "Is '{}' the invoice or receipt number?", "item_code": "Is '{}' the code of the item?", "item_name": "Is '{}' the name of the item?",
    "kind": "Does '{}' say which items are services, such as delivery?", "category": "Is '{}' the category of the item?", "unit": "Is '{}' the unit, such as pcs or box?", "price": "Is '{}' the selling price?",
    "stock_qty": "Is '{}' the number of pieces in stock?", "stock_day": "Is '{}' the day the stock figures are from?", "quantity": "Is '{}' the number of pieces?", "amount": "Is '{}' the money for the whole line?",
    "cost": "Is '{}' the purchase price?", "supplier": "Is '{}' the supplier?",
}
AI_SAYS = "The AI suggests this."

DAY = re.compile(r"\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[ /.-]([A-Za-z]{3,9}|\d{1,2})[ /.-]\d{4}")
FIGURE = re.compile(r"\(?-?\s*(rp\.?|idr)?\s*-?\d[\d.,]*\)?", re.I)

is_day = lambda v: isinstance(v, (dt.date, dt.datetime)) or isinstance(v, str) and bool(DAY.match(v.strip())) and len(v.strip()) < 30
is_figure = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool) or isinstance(v, str) and bool(FIGURE.fullmatch(v.strip()))
is_words = lambda v: isinstance(v, str) and not is_day(v) and not is_figure(v)
filled = lambda row: [(i, v) for i, v in enumerate(row) if v is not None and str(v).strip() != ""]
plain = lambda text: re.sub(r"\s+", " ", re.sub(r"[_\n]+", " ", re.sub(r"([a-z])([A-Z])", r"\1 \2", str(text)))).strip().lower()
name_key = lambda text: re.sub(r"\s+", "", str(text)).upper()


def looks_like(values):
    """What the values of a column are, as a set of kinds. A column can be more than one: 100121 is a figure and a code."""
    n, texts = len(values), [str(v).strip() for v in values]
    if not n: return {"empty"}
    share = lambda test: sum(map(test, values)) / n
    kinds, distinct = set(), len(set(texts))
    if share(is_day) > 0.9: return {"date"}
    if share(is_figure) > 0.95: kinds.add("number")
    whole = [int(float(t)) for t in texts if re.fullmatch(r"\d{1,6}(\.0+)?", t)]
    if len(whole) == n and n > 2 and whole == list(range(whole[0], whole[0] + n)) and whole[0] < 2: kinds.add("counter")
    if sum(bool(re.fullmatch(r"\S*\d\S*|[A-Z0-9][A-Z0-9./#-]+( [A-Z0-9./#-]+)?", t)) and "," not in t for t in texts) / n > 0.9 and not any(isinstance(v, float) and v != int(v) for v in values): kinds.add("code")
    if share(is_words) > 0.7:
        kinds.add("words")
        if distinct <= max(12, n * 0.05) and sum(len(t) <= 8 for t in texts) / n > 0.9: kinds.add("unit")
        if distinct <= 8: kinds.add("few")
    return kinds


class Table:
    """One table: the header row, the rows that hold data, and the columns with their values."""

    def __init__(self, file, sheet, rows):
        self.file, self.sheet, self.rows = file, sheet, [tuple(r) for r in rows]
        self.where = f"{file} › {sheet}" if sheet else file
        self.guessed = {}                    # columns told by their content alone: {header: (meaning, why, question)}
        self.answers = {}                    # what a person said about this layout
        self.more = []                       # other tables with the very same columns, such as the next month
        self.find_header()
        above = [str(c[0][1]).strip() for r in rows[:self.at or 0] if len(c := filled(r)) == 1 and is_words(c[0][1]) and not DAY.search(str(c[0][1]))]
        self.title = next((t for t in above if re.search(f"{SELLS}|{BUYS}|{REPORT}", plain(t))), "") or title_of(rows)
        if self.at is not None: self.find_body()

    @property
    def key(self):
        """The same for every file with these columns, so an answer is given once."""
        return hashlib.sha256(json.dumps([list(self.columns.items()), self.two, bool(document_fields(self))], ensure_ascii=False).encode()).hexdigest()[:12]

    def meaning_hits(self, texts):
        return sum(1 for t in texts if any(re.search(w, plain(t)) for _, w, _ in MEANINGS) or any(re.search(w, plain(t)) for _, w in MOVES))

    def find_header(self):
        """The first row that is only names, most of them names a report would use, with data under it."""
        best, self.at, self.two = 1.9, None, False
        for i, row in enumerate(self.rows[:60]):
            cells = filled(row)
            if len(cells) < 2 or not all(is_words(v) for _, v in cells) or any(str(v).strip() == ":" for _, v in cells): continue
            hits = self.meaning_hits({plain(v) for _, v in cells})              # "Quantity | Value | Quantity | Value" is only two names
            if hits < 2: continue
            under = [r for r in self.rows[i + 1:i + 12] if len(filled(r)) >= 2]
            if not any(is_figure(v) or is_day(v) for r in under for _, v in filled(r)): continue
            score = hits + hits / len(cells)
            if score > best + 0.01: best, self.at = score, i
        if self.at is None: return
        top, below = filled(self.rows[self.at]), filled(self.rows[self.at + 1]) if self.at + 1 < len(self.rows) else []
        # "Opening | Sales" over "Quantity | Value | Quantity | Value": the names under it repeat
        names = [str(v).strip() for _, v in below]
        self.two = len(below) >= 4 and all(is_words(v) for _, v in below) and len(set(names)) <= len(names) / 2
        self.columns = {}
        if self.two:
            up, low, group = dict(top), dict(below), None
            for c in range(max([*up, *low]) + 1):
                if c in up: group = str(up[c]).strip()
                if c in low and group: self.columns[f"{group} > {str(low[c]).strip()}"] = c
                elif c in up: self.columns[group] = c
        else:
            for c, v in top: self.columns.setdefault(str(v).strip(), c)
        self.first_name = str(top[0][1]).strip()
        # the engine finds the header by one name, so that name must not come earlier in the file
        for name in (str(v).strip() for _, v in top):
            if not any(str(v).strip() == name for r in self.rows[:self.at] for _, v in filled(r)): self.first_name = name; break

    def find_body(self):
        cols = set(self.columns.values())
        head = {str(v).strip() for _, v in filled(self.rows[self.at])}
        self.header_rows = [i for i, r in enumerate(self.rows) if head and {str(v).strip() for _, v in filled(r)} == head]
        after = [(i, r) for i, r in enumerate(self.rows) if i > self.at + self.two and i not in self.header_rows]
        count = lambda r: sum(1 for c in cols if c < len(r) and r[c] is not None and str(r[c]).strip() != "")
        sizes = Counter(count(r) for _, r in after if count(r) >= 2)
        self.body, self.single, self.totals = [], [], []
        if not sizes: return
        # Enough cells filled to be a line. The usual size counts, not the largest, because notes are often left empty.
        usual = max(sizes, key=lambda k: (sizes[k] * k))
        for i, r in after:
            cells = filled(r)
            if not cells: continue
            if len(cells) == 1 and isinstance(cells[0][1], str): self.single.append((i, cells[0][0], str(cells[0][1]).strip())); continue
            total = isinstance(cells[0][1], str) and re.match(TOTAL, str(cells[0][1]).strip())
            if total or all(isinstance(v, (int, float)) for _, v in cells) and len(cells) < usual: self.totals.append((i, r)); continue
            if count(r) >= max(2, usual * 0.55) and not any(str(v).strip() == ":" for _, v in cells): self.body.append((i, r))

    def lines(self):
        """The data rows of this table and of every other one with the same columns."""
        return [r for t in [self, *self.more] for _, r in t.body]

    def values(self, col):
        return [r[col] for r in self.lines() if col < len(r) and r[col] is not None and str(r[col]).strip() != ""]


def decimal_sign(values):
    """',' for 1.234,5 and '.' for 1,234.5, or None when the figures are real numbers or do not tell. Second: whether it is certain."""
    texts = [re.sub(r"(?i)rp\.?|idr|[\s()-]", "", v) for v in values if isinstance(v, str)]
    comma = sum(bool(re.fullmatch(r"\d{1,3}(\.\d{3})+,\d+|\d+,\d{1,2}|\d{1,3}(\.\d{3}){2,}", t)) for t in texts)
    point = sum(bool(re.fullmatch(r"\d{1,3}(,\d{3})+\.\d+|\d+\.\d{1,2}|\d+\.\d{4,}|\d{1,3}(,\d{3}){2,}", t)) for t in texts)
    if comma or point: return ("," if comma > point else "."), not (comma and point)
    dots, commas = (sum(bool(re.fullmatch(rf"\d{{1,3}}{sign}\d{{3}}", t)) for t in texts) for sign in (r"\.", ","))
    if dots or commas: return ("," if dots >= commas else "."), not (dots and commas) and dots > 0       # 1.500 is how Indonesia writes it; 1,500 could be either
    return None, True


def day_order(values):
    """'mdy' when the second number of a date goes above 12, 'dmy' when the first does. Second: whether the dates show it."""
    pairs = [(int(m[1]), int(m[2])) for v in values if isinstance(v, str) and (m := re.match(r"(\d{1,2})[/.-](\d{1,2})[/.-]\d{4}", v.strip()))]
    if not pairs: return "dmy", True
    first, second = any(a > 12 for a, _ in pairs), any(b > 12 for _, b in pairs)
    return ("mdy" if second and not first else "dmy"), first != second


# What a learned word may stand for, and only in the item list. A day, an invoice number, a supplier or a quantity says
# what kind of report it is, and which figures count. That is never left to a word from another shop.
WORD_MEANS = ("category", "unit", "price", "stock_qty")


def learned_words(path=None):
    """The words other shops use, from assistant/playbook/column-words.md: {word: meaning}. A word only counts whole.
    A missing or damaged file only means that no word is known: it never stops a file from being read."""
    path = path or os.environ.get("PLUMB_COLUMN_WORDS") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "assistant", "playbook", "column-words.md")
    try:
        with open(path, encoding="utf-8-sig", errors="replace") as f: text = re.sub(r"^\s*<!--.*?-->", "", f.read(), flags=re.S)
    except OSError: return {}
    return {bare(w): m for w, m in re.findall(r"(?m)^- (.+?) = (\w+)\s*$", text) if m in WORD_MEANS}


bare = lambda header: re.sub(r"[\W_]+$", "", plain(header))
WORDS = learned_words()
FIRM = re.compile(r"\b(cv|pt|ud|tb|toko|gudang|cabang|warung|kios|apotek|butik|grosir|bengkel|koperasi|store|shop|branch)\b", re.I)
words_of = lambda text: {w for w in re.findall(r"[^\W\d_]+", str(text).lower()) if len(w) > 1}


def new_word(header, meaning, table=None):
    """Is this a name Plumb could learn for this meaning? Only a short, plain one that says nothing to it yet, and that is
    no name of a person, a shop or a product as far as code can tell: none of its words stands in the lines of the file."""
    name = str(header).strip()
    if meaning not in WORD_MEANS or bare(name) in WORDS or len(name) > 30 or TELLS.search(name) or FIRM.search(name): return False
    if not re.fullmatch(r"[^\W\d_]{2,}((\.? |[./-])[^\W\d_]+){0,2}\.?", name): return False
    if any(re.search(words, plain(name)) for words in [w for _, w, _ in MEANINGS] + [w for _, w in MOVES] + [ADJUST]): return False
    mine = words_of(name)
    return not mine or table is None or not any(mine & words_of(v) for v in {str(v) for c in table.columns.values() for v in table.values(c) if isinstance(v, str)})


def read_columns(table, items):
    """What each column means: {meaning: header}, and for every column how sure that is and why."""
    found, notes = {}, {}
    for header, col in table.columns.items():
        values = table.values(col)
        kinds, name = looks_like(values), plain(header)
        shown = list(dict.fromkeys(str(v.date() if isinstance(v, dt.datetime) else v).strip() for v in values))[:3]
        note = notes[header] = dict(column=header, means=None, sure=False, why="", examples=shown, filled=len(values), words="words" in kinds)
        for meaning, words, need in MEANINGS:
            if not re.search(words, name): continue
            if need != "any" and need not in kinds and "empty" not in kinds: continue
            if "empty" in kinds and need != "any": note["why"] = "It is empty."; break
            if meaning in found and meaning in ("private", "note"): note.update(means=meaning, sure=True, why="Its name says so."); break       # there can be several: a name and a phone number
            if meaning in found:                                   # two columns with the same meaning: the fuller name match stays, the other is asked about
                note.update(why=f"It looks like the same thing as {found[meaning]}.", also=meaning); break
            found[meaning] = header
            note.update(means=meaning, sure=True, why="Its name and what is in it agree." if need != "any" else "Its name says so."); break
        else:
            if "empty" in kinds: note["why"] = "It is empty."
    # The item list is the best witness: a column full of its codes or names is the item, whatever it is called.
    for meaning, known in (("item_code", items["codes"]), ("item_name", items["names"])):
        if not known: continue
        for header, col in table.columns.items():
            values = [name_key(v) for v in table.values(col)]
            hits = sum(v in known for v in values) / len(values) if values else 0
            if hits > 0.6 and found.get(meaning) != header and notes[header]["means"] not in ("item_code", "item_name"):
                if found.get(meaning): notes[found[meaning]].update(means=None, sure=False, why="Another column fits the item list better.")
                if notes[header]["means"]: found.pop(notes[header]["means"], None)
                found[meaning] = header
                notes[header].update(means=meaning, sure=True, why=f"{hits:.0%} of it is in the item list.")
    figures(table, found, notes)
    by_content(table, found, notes, items)
    by_ai(table, found, notes, items)
    # a guess stays a guess, also when the item list that was made from it seems to confirm it
    for h, (meaning, why, question) in table.guessed.items():
        if h not in table.answers.get("columns", {}) and found.get(meaning) == h: notes[h].update(means=meaning, sure=False, why=why, ask=question)
    by_hand(table, found, notes)
    for n in notes.values():
        if n["means"] in ("private", "note") or not n["means"] and "date" in found and n["words"]: n["examples"] = []         # people's names are not shown, not even to ask about them
    return found, notes


def can_hold(meaning, values):
    """Could a column with these values be this at all?"""
    if not values: return False
    share, kinds = lambda test: sum(map(test, values)) / len(values), looks_like(values)
    need = MUST_HOLD.get(meaning)
    if need: return share({"number": is_figure, "date": is_day}[need]) >= 0.8
    if meaning in ("document_no", "item_code"): return "date" not in kinds and ("code" in kinds or share(is_figure) > 0.8)
    return share(is_words) >= 0.5


def by_ai(table, found, notes, items):
    """What the AI thinks a column is, where Plumb itself could not tell. It is taken only when the column can hold it and
    the figures agree, and it is always asked about."""
    taken = []
    moving = {"opening", "closing"} & {k for k, words in MOVES for h in notes if re.search(words, h.lower())}
    for h, hint in table.answers.get("ai", {}).items():
        meaning, note = hint["means"], notes.get(h)
        if meaning not in QUESTION or not note or note["means"] or h in table.answers.get("columns", {}): continue
        values = table.values(table.columns[h])
        fits = can_hold(meaning, values)
        # in sales, purchases and stock movements the item has to be one from the item list
        known = items["codes"] | items["names"]
        if fits and meaning in ("item_code", "item_name") and known and ({"date", "document_no"} & set(found) or moving): fits = sum(name_key(v) in known for v in values) > 0.3 * len(values)
        if meaning in found or not fits: note["ai_refused"] = meaning; continue
        found[meaning] = h; taken.append(h)
        table.guessed[h] = meaning, AI_SAYS, QUESTION[meaning].format(h)
    price = found.get("price") or found.get("cost")
    three = [found.get("quantity"), price, found.get("amount")]
    sign = decimal_sign([v for h in three if h for v in table.values(table.columns[h])])[0]
    def middle(h):
        got = []
        for v in table.values(table.columns[h]):
            try: got.append(abs(parse_number(v, sign)))
            except ValueError: pass
        return sorted(got)[len(got) // 2] if got else 0
    # quantity x price fits just as well the other way round, but nobody sells more pieces than one piece costs in Rupiah
    if all(three[:2]) and set(three) & set(taken) and (middle(three[0]) > middle(three[1]) or three[2] and not line_total(table, *three, sign)):
        for h in set(three) & set(taken): meaning = table.guessed.pop(h)[0]; found.pop(meaning); notes[h]["ai_refused"] = meaning; taken.remove(h)
    for h in taken: notes[h].pop("also", None); notes[h]["by_ai"] = table.answers["ai"][h]["why"]


masked = lambda v: "9999-99-99" if isinstance(v, (dt.date, dt.datetime)) else "".join("9" if c.isdigit() else "A" if c.isupper() else "a" if c.isalpha() else c for c in re.sub(r"\.0$", "", str(v)).strip())[:60]


def facts(table, header, items):
    """What can be said about a column without showing what is in it."""
    values = table.values(table.columns[header]); texts = [str(v).strip() for v in values]; n = len(values)
    if not n: return ["empty"]
    kinds, lines = looks_like(values), len(table.lines())
    pct = lambda x: f"{round(100 * x)}%"
    out = ["dates" if "date" in kinds else "figures" if sum(map(is_figure, values)) > 0.95 * n else "codes" if "code" in kinds and sum(any(c.isdigit() for c in t) for t in texts) > 0.9 * n else "words" if "words" in kinds else "mixed"]
    if n < lines: out.append(f"filled in on {pct(n / max(lines, 1))} of the lines")
    out.append(f"{len(set(texts))} different values on {n} lines")
    after = sum(a == b for a, b in zip(texts, texts[1:])) / max(n - 1, 1)
    if 0.05 < after < 1: out.append(f"the same as the line above on {pct(after)}")
    if out[0] == "figures":
        sign, got = decimal_sign(values)[0], []
        for v in values:
            try: got.append(parse_number(v, sign))
            except ValueError: pass
        if got:
            size = sorted(len(str(int(abs(x)))) for x in got if x is not None)
            out.append(f"usually {size[len(size) // 2]} digits before the decimals")
            if any(x % 1 for x in got): out.append("some have decimals")
            if any(x < 0 for x in got): out.append(f"{pct(sum(x < 0 for x in got) / len(got))} are below zero")
            if any(x == 0 for x in got): out.append(f"{pct(sum(x == 0 for x in got) / len(got))} are zero")
    elif "date" not in kinds:
        out.append(f"about {round(sum(len(t.split()) for t in texts) / n)} words each")
        firm = sum(bool(re.search(r"(?i)\b(pt|cv|ud|toko|tb|ltd|inc)\b", t)) for t in texts) / n
        if firm > 0.3: out.append(f"{pct(firm)} have a word for a company in them")
        prefix = Counter(m[0].upper() for t in texts if (m := re.match(r"[A-Za-z]{1,4}(?=\W?\d)", t)))
        if prefix and prefix.most_common(1)[0][1] > 0.5 * n: out.append("they start with the same letters")
    known = sum(name_key(v) in items["codes"] | items["names"] for v in values) / n
    if known > 0.1 and "date" not in kinds: out.append(f"{pct(known)} are in the item list")
    return out


quoted = lambda header: json.dumps(header, ensure_ascii=False)       # a name with a line break in it stays on one line
# A column name that holds a phone or account number, a price or a person. An AI is not shown it at all.
TELLS = re.compile(r"(?i)(\d\D{0,2}){5}|\b(pak|bapak|bpk|bu|ibu|sdr|sdri|mr|mrs|ms|tn|ny)\b\.? *\w|@")


def relations(table, headers):
    """Sums that hold between columns of figures. They say a lot about what the columns are."""
    out, rows = [], []
    sign = decimal_sign([v for h in headers for v in table.values(table.columns[h])])[0]
    if len(headers) < 3 or len(headers) > 7: return out
    for i, a in enumerate(headers):
        for b in headers[i + 1:]:
            for c in headers:
                if c not in (a, b) and line_total(table, a, b, c, sign): out.append(f"{quoted(a)} x {quoted(b)} gives {quoted(c)}")
    if out: return out[:4]
    for r in table.lines()[:200]:
        try: rows.append({h: parse_number(r[table.columns[h]] or 0, sign) for h in headers})
        except (ValueError, IndexError, TypeError): pass
    moving = [h for h in headers if sum(bool(r[h]) for r in rows) > 0.2 * len(rows)]
    if len(rows) < 5: return out
    for start in moving:
        for plus in moving:
            for minus in moving:
                for end in moving:
                    if len({start, plus, minus, end}) < 4: continue
                    for extra in [None, *[h for h in headers if h not in (start, plus, minus, end)]]:
                        good = sum(abs(r[start] + abs(r[plus]) - abs(r[minus]) + (r[extra] if extra else 0) - r[end]) < 0.001 for r in rows) / len(rows)
                        if good > 0.95: out.append(f"{quoted(start)} + {quoted(plus)} - {quoted(minus)}" + (f" + {quoted(extra)}" if extra else "") + f" gives {quoted(end)}")
    return out[:4]


def by_hand(table, found, notes):
    """What a person said about a column goes before everything Plumb thinks, unless the column cannot hold it."""
    for h, meaning in table.answers.get("columns", {}).items():
        if h not in notes: continue
        note, values = notes[h], table.values(table.columns[h])
        test = {"number": is_figure, "date": is_day}.get(MUST_HOLD.get(meaning))
        if test and sum(map(test, values)) < 0.8 * max(len(values), 1): note["refused"] = meaning; continue
        if found.get(note["means"]) == h: found.pop(note["means"])
        for gone in ("ask", "also"): note.pop(gone, None)
        if meaning and meaning not in MOVED:
            if found.get(meaning, h) != h: notes[found[meaning]].update(means=None, sure=False, why="You chose another column for this.")
            found[meaning] = h
        note.update(means=meaning or None, sure=True, why="You said so.", by_hand=True, **({"new_word": True} if meaning and new_word(h, meaning, table) else {}))


def ask(rep, id, about, question, *options, column=None, **v):
    """One question for a person. Each option carries what it sets in the answers. column: the answer is a column, with this meaning."""
    rep["ask"].append(dict(id=id, about=about, question=question, v=v, column=column, options=[dict(label=l, set=s) for l, s in options]))


said = lambda id, value: {"said": {id: value}}


def line_total(table, q, p, a, sign):
    """Does quantity times price give the money for the line? A discount may take something off."""
    def num(r, h):
        try: return parse_number(r[table.columns[h]], sign)
        except (ValueError, IndexError, TypeError): return None
    rows = [(num(r, q), num(r, p), num(r, a)) for r in table.lines()[:400]]
    rows = [x for x in rows if None not in x and x[2]]
    return len(rows) >= 5 and sum(abs(abs(x[0] * x[1]) - abs(x[2])) <= abs(x[0] * x[1]) * 0.35 + 1 and abs(x[2]) <= abs(x[0] * x[1]) + 1 for x in rows) / len(rows) > 0.9 \
        and sum(abs(abs(x[0] * x[1]) - abs(x[2])) < 1 for x in rows) / len(rows) > 0.4 and any(x[0] not in (1, -1) for x in rows)


def figures(table, found, notes):
    """Quantity times price gives the line total. When that holds on the lines, it says which column is which."""
    numbers = {h: c for h, c in table.columns.items() if "number" in looks_like(table.values(c)) and notes[h]["means"] in ("quantity", "price", "cost", "amount", None)}
    sign = decimal_sign([v for c in numbers.values() for v in table.values(c)])[0]
    holds = lambda q, p, a: line_total(table, q, p, a, sign)
    price = found.get("price") or found.get("cost")
    if not price or len(numbers) < 3: return
    fits = [(q, a) for q in numbers for a in numbers if len({q, a, price}) == 3 and holds(q, price, a)]
    if not fits: return
    named = lambda h, m: notes[h]["means"] == m
    q, a = max(fits, key=lambda x: (named(x[0], "quantity"), named(x[1], "amount"), "total" in plain(x[1]), list(numbers).index(x[1])))
    # both ways round fit as well (price x quantity), so the price keeps its name and the smaller figures are the quantity
    for meaning, header in (("quantity", q), ("amount", a)):
        if found.get(meaning) != header:
            old = notes[header]["means"]
            if old and found.get(old) == header: found.pop(old)
            if found.get(meaning): notes[found[meaning]].update(means=None, sure=False, why="Another column fits better.")
            found[meaning] = header
        notes[header].update(means=meaning, sure=True, why="Quantity times price gives the total, line by line.")


def by_content(table, found, notes, items):
    """A column whose name says nothing, but whose content can only be one thing. It is used, and always asked about."""
    open_ = {h: table.values(c) for h, c in table.columns.items() if not notes[h]["means"] and "also" not in notes[h] and table.values(c)}
    texts = lambda h: [str(v).strip() for v in open_[h]]
    different = lambda h: len(set(texts(h))) > 0.9 * len(open_[h]) and len(open_[h]) > 0.9 * len(table.lines())
    def guess(meaning, able, why, question):
        if meaning in found or len(able) != 1: return
        h = able[0]; open_.pop(h); found[meaning] = h
        table.guessed[h] = meaning, why, question.format(h)
    def is_code(h):
        if not {"code"} <= looks_like(open_[h]) or "counter" in looks_like(open_[h]) or not different(h): return False
        letters, longs = all(re.search(r"[A-Za-z]", t) and re.search(r"\d", t) for t in texts(h)), {len(t) for t in texts(h)}
        return letters or len(longs) == 1 and longs.pop() >= 4 and any(not t.endswith("0") for t in texts(h))
    if "document_no" in found or {"quantity", "amount"} <= set(found):
        guess("date", [h for h in open_ if looks_like(open_[h]) == {"date"}], "It is the only column with dates.", "Is '{}' the day of the sale or purchase?")
    if "date" in found:
        guess("document_no", [h for h in open_ if "code" in looks_like(open_[h]) and all(re.match(r"[A-Za-z]{1,6}\W?\d", t) for t in texts(h)) and not {name_key(t) for t in texts(h)} & items["codes"]],
              "It is the only column that looks like invoice numbers.", "Is '{}' the invoice or receipt number?")
    elif "document_no" not in found:
        guess("item_code", [h for h in open_ if is_code(h)], "Every line has its own short code here.", "Is '{}' the code of the item?")
        if "item_code" in found: guess("item_name", [h for h in open_ if "words" in looks_like(open_[h]) and different(h)], "Every line has its own words here.", "Is '{}' the name of the item?")
        guess("kind", [h for h in open_ if all(re.search(f"{SERVICE}|{GOODS[4:]}", t) for t in texts(h))], "It only says goods or service.", "Does '{}' say which items are services, such as delivery?")


def balance(table, moves, sign):
    """How many items of a stock movement report add up: opening + bought - sold + adjusted = closing."""
    def fig(r, h): return parse_number(r[table.columns[h]] or 0, sign)
    good = 0
    for _, r in table.body:
        try: good += abs(fig(r, moves["opening"][0]) + sum(abs(fig(r, h)) for h in moves["bought"][:1]) - sum(abs(fig(r, h)) for h in moves["sold"][:1]) + sum(fig(r, h) for h in moves["other"]) - fig(r, moves["closing"][0])) < 0.001
        except (ValueError, IndexError): pass
    return good


def document_fields(table):
    """Invoices one under the other: 'Date : 3 Jan' above each small table. {label: values}, or {} when it is not that."""
    if len(table.header_rows) < 2: return {}
    out = defaultdict(list)
    lines = {i for i, _ in table.body}
    for i, r in enumerate(table.rows):
        if i in lines or i in table.header_rows: continue
        cells = filled(r)
        for k, (c, v) in enumerate(cells):
            if not is_words(v) or len(str(v)) > 30: continue
            rest = [x for _, x in cells[k + 1:]]
            marked = str(v).strip().endswith(":") or bool(rest) and str(rest[0]).strip() == ":"
            after = [x for x in rest if str(x).strip() != ":"]
            if marked: out[str(v).strip()].append(after[0] if after and (not is_words(after[0]) or not str(after[0]).strip().endswith(":")) else None)
    least = max(2, len(table.header_rows) * 0.25)
    return {k: v for k, v in out.items() if len(v) >= least}


def pattern_for(values):
    """How a data row is told from the rest, by its key column: the document prefixes, digits only, or anything but a total."""
    texts = [str(v).strip() for v in values]
    if all(re.fullmatch(r"\d+", t) for t in texts): return r"^\d+$"
    starts = Counter(m[0] if (m := re.match(r"[A-Za-z]{1,6}(?=[^A-Za-z])", t)) else "" for t in texts)
    if "" not in starts and len(starts) <= 6 and all(re.search(r"\d", t) and " " not in t for t in texts):
        marks = Counter(t[len(m[0])] for t in texts if (m := re.match(r"[A-Za-z]{1,6}", t)))
        mark = re.escape(next(iter(marks))) if len(marks) == 1 and not next(iter(marks)).isdigit() else r"(?![A-Za-z])"
        return f"^({'|'.join(sorted(starts))}){mark}"
    return rf"^(?!{TOTAL}).+"


def line_type(table, doc, qty, word, decimal):
    """Which lines are returns: a document prefix whose lines are all minus, or else a minus on the quantity itself."""
    signs, mark, minus = defaultdict(list), {}, 0
    for r in table.lines():
        try: q = parse_number(r[table.columns[qty]], decimal)
        except (ValueError, IndexError, TypeError): continue
        minus += q < 0
        m = re.match(r"([A-Za-z]{1,6})([^A-Za-z])", str(r[table.columns[doc]] or "").strip()) if doc else None
        if m: signs[m[1]].append(q); mark[m[1]] = m[1] + m[2]
    back = {p for p, qs in signs.items() if all(q < 0 for q in qs) or re.match(RETURNS, p.upper())}
    if back and len(back) < len(signs) and minus == sum(q < 0 for p in back for q in signs[p]):
        # the sign after the prefix goes in the map too, so SR. is never read as SRT.
        return {"header": doc, "map_prefix": {mark[p]: "return" if p in back else word for p in sorted(signs)}}, \
            all(q < 0 for p in back for q in signs[p]), f"{', '.join(sorted(back))} documents are returns."
    return {"header": qty, "by_sign": {"plus": word, "minus": "return"}}, True, "A minus quantity is a return." if minus else "No line has a minus. If one ever has, it counts as a return."


def skip_rows(table):
    """Lines that are never data: what stands above the columns, and what comes back on every printed page."""
    out, seen = [], Counter()
    title = [str(c[0][1]).strip() for r in table.rows[:table.at] if len(c := filled(r)) == 1 and isinstance(c[0][1], str)]
    norm = lambda t: re.sub(r"\d+", "0", t)
    for r in table.rows[table.at + 1:]:
        c = filled(r)
        if c and isinstance(c[0][1], str) and len(c) <= 2: seen[norm(str(c[0][1]).strip())] += 1
    tail = [str(c[0][1]).strip() for r in table.rows[-6:] if (c := filled(r)) and isinstance(c[0][1], str) and len(c) <= 2]
    pages = len(table.header_rows)
    for text in dict.fromkeys(title + [t for t in tail if re.search(r"(?i)halaman|page|cetak|print|accounting|dibuat", t)]):
        if text in table.columns: continue
        m = re.match(r"\D{4,}(?=\d)", text)
        out.append("^" + re.escape(m[0].rstrip()).replace("\\ ", " ") if m else "^" + re.escape(text).replace("\\ ", " ") + "$")
    return list(dict.fromkeys(out))


class Learner:
    def __init__(self, tables, shop, answers=None, base=None, known=()):
        """base: the recipe this shop confirmed before. known: the items Plumb already has."""
        self.shop, self.base, self.reports = shop, base, []
        self.tables, self.unread = [t for t in tables if t.at is not None and t.body], [t for t in tables if t.at is None or not t.body]
        for t in self.tables:
            t.answers = dict((answers or {}).get(t.key) or {})
            if "ai" in t.answers:                                  # only answers of the right shape are looked at
                ai = t.answers["ai"] if isinstance(t.answers["ai"], dict) else {}
                t.answers["ai"] = {h: {"means": x["means"], "why": str(x.get("why") or "")} for h, x in ai.items() if isinstance(x, dict) and isinstance(x.get("means"), str)}
        self.items = {"codes": {name_key(i["item_code"]) for i in known}, "names": {name_key(i["item_name"]) for i in known}}

    def learn(self):
        # The item list first: it helps to recognise the item in every other report.
        lists = []
        for t in self.tables:
            if t.answers.get("leave"): continue
            found, _ = read_columns(t, self.items)
            if "item_name" in found and "date" not in found and "document_no" not in found and not self.moves(t) and not self.repeats(t, found):
                lists.append((bool("item_code" in found), len({str(v) for v in t.values(t.columns[found["item_name"]])}), t, found))
        for _, _, t, found in lists:
            self.items["names"] |= {name_key(v) for v in t.values(t.columns[found["item_name"]])}
            if "item_code" in found: self.items["codes"] |= {name_key(v) for v in t.values(t.columns[found["item_code"]])}
        alike = defaultdict(list)
        for t in self.tables: alike[tuple(t.columns.items()), t.two, bool(document_fields(t))].append(t)
        for same in alike.values():
            same[0].more = same[1:]
            self.reports.append(self.report(same[0]))
            first = self.reports[-1]
            self.reports += [{**first, "table": t, "same_as": first} for t in same[1:]]
        self.choose()
        self.by_word()
        return self

    def moves(self, t):
        """The columns of a stock movement report, or None. It must have an opening and a closing figure."""
        out, named = defaultdict(list), read_columns(t, self.items)[1]
        told, hinted = t.answers.get("columns", {}), {}
        for h, c in t.columns.items():
            if h in told and "refused" not in named[h]:
                if told[h] in MOVED: out[MOVED[told[h]]].append(h)
                continue
            if named[h]["means"] in ("item_code", "item_name", "counter", "barcode") or "number" not in looks_like(t.values(c)): continue
            group, _, sub = h.partition(" > ")
            kind = next((k for k, w in MOVES if re.search(w, plain(group))), "other")
            hint = t.answers.get("ai", {}).get(h, {}).get("means")
            if hint in MOVED and kind == "other" and not re.search(ADJUST, plain(h)): out[MOVED[hint]].append(h); hinted[h] = MOVED[hint]; continue
            out[kind + ("_value" if re.search(VALUE, plain(sub or group)) else "")].append(h)
        if not (out["opening"] or out["closing"]) or not (out["bought"] or out["sold"] or out["opening"] and out["closing"]): return None
        # A column whose name says nothing is tried as whichever part is missing. The stock has to add up with it.
        sign = decimal_sign([v for h, c in t.columns.items() for v in t.values(c) if is_figure(v)])[0]
        self.guessed, self.hinted = {**hinted}, hinted
        for h in [h for h in out["other"] if h not in told and not re.search(ADJUST, plain(h))]:
            for kind in [k for k in ("opening", "closing", "bought", "sold") if not out[k]]:
                tried = {**{k: list(v) for k, v in out.items()}, kind: [h], "other": [x for x in out["other"] if x != h]}
                for k in ("opening", "closing", "bought", "sold"): tried.setdefault(k, [])
                if tried["opening"] and tried["closing"] and balance(t, tried, sign) >= len(t.body) * 0.95:
                    out[kind], out["other"] = [h], tried["other"]; self.guessed[h] = kind; break
            else: self.guessed[h] = "other"
        return out

    def repeats(self, t, found):
        """A list names each item once. Lines of sales or purchases name the same items again and again."""
        names = [name_key(v) for v in t.values(t.columns[found.get("item_code") or found["item_name"]])]
        return len(set(names)) < 0.8 * len(names)

    # ------------------------------------------------------------ one report
    def report(self, t):
        found, notes = read_columns(t, self.items)
        rep = dict(table=t, found=found, notes=notes, sections=[], ask=[], use="", spec=None)
        told = t.answers.get("said", {})
        spec = rep["spec"] = {"sections": [], "layout": "table", "header_row": {"contains": t.first_name}, "ingredients": {}}
        if t.two: spec["header_row"]["rows"] = 2
        if t.answers.get("leave"): rep["use"] = "You left it out."; return rep
        numeric = [c for h, c in t.columns.items() if "number" in looks_like(t.values(c)) and "code" not in (notes[h]["means"] or "")]
        decimal, certain = decimal_sign([v for c in numeric for v in t.values(c)])
        example = f"1{'.' if decimal == ',' else ','}500"
        if not certain: ask(rep, "decimal", "decimal", f"Is {example} in this report one thousand five hundred?", ("yes", said("decimal", "yes")), ("no", said("decimal", "no")), example=example)
        if not certain and told.get("decimal") == "no": decimal = "." if decimal == "," else ","
        if decimal: spec["decimal"] = decimal
        self.label(t, rep)
        moves = self.moves(t)
        if moves: self.movement(t, rep, moves)
        else:
            fields = document_fields(t)
            if fields: self.fields(t, rep, fields)
            if "date" in found or rep.get("doc", {}).get("date"): self.lines(t, rep)
            elif "document_no" in found or {"quantity", "amount"} <= set(found) or ("item_name" in found or "item_code" in found) and self.repeats(t, found):
                if t.single and "item_name" not in found and "item_code" not in found: rep["use"] = "It names no items, so Plumb cannot use it."
                else: self.stop(rep, "It has no column with dates in it.", "date", "Which column says the day of each line?", "date")
            elif "item_name" in found or "item_code" in found: self.item_list(t, rep)
            else: rep["use"] = "It names no items, so Plumb cannot use it."
        for h, n in notes.items():
            use = {m for p in rep["sections"] for m in FITS[p]} - ({"price"} if "sales" in rep["sections"] else {"amount"} if "purchases" in rep["sections"] else set())
            if moves: use = {"item_code", "item_name"}             # movement() asks about the others itself
            if n.get("ask") and n["means"] in (use or QUESTION):
                ask(rep, f"guess:{h}", n["means"], n["ask"], ("yes", {"columns": {h: n["means"]}}), ("no", {"columns": {h: ""}}), header=h, means=n["means"])
                rep["ask"].insert(0, rep["ask"].pop())
        private = [h for h, n in notes.items() if n["means"] in ("private", "note")]
        if private: spec["drop"] = private
        for q in rep["ask"]:                                       # a question about a column offers every column that has no meaning yet and could be it
            if not q["column"]: continue
            able = {"number": is_figure, "date": is_day}.get(MUST_HOLD.get(q["column"]), lambda v: True)
            free = [h for h, n in notes.items() if n["means"] not in ("private", "note") and (not n["means"] or n["means"] in ("counter", "tax", "due", "discount")) and (vs := t.values(t.columns[h])) and sum(map(able, vs)) >= 0.8 * len(vs)]
            q["options"] = [dict(label=h, set={"columns": {h: q["column"]}}) for h in free] + [dict(label="none", set=said(q["id"], "none"))]
        rep["ask"] = [q for q in rep["ask"] if q["id"] not in told]
        return rep

    def stop(self, rep, use, about, question, column):
        """Left out until a person has answered."""
        rep["use"], rep["blocked"] = use, True
        ask(rep, about, about, question, column=column)

    def label(self, t, rep):
        """The line above the columns that says which days the report is about."""
        rep["covers"] = None
        for r in t.rows[:t.at]:
            for _, v in filled(r):
                if isinstance(v, str) and len(days := [m[0] for m in DAY.finditer(v)]) and len(v) < 80:
                    try: got = [parse_date(d) for d in days]
                    except (ValueError, KeyError): continue
                    start = re.match(r"\D*", v)[0].strip()
                    rep["covers"] = (got[0], got[-1]); rep["cover_text"] = "^" + re.escape(start).replace("\\ ", " ") if start else r"^\d"
                    return

    def movement(self, t, rep, moves):
        spec, ing, found = rep["spec"], rep["spec"]["ingredients"], rep["found"]
        rep["moving"] = {k: v[0] for k, v in moves.items() if v and k in ("opening", "closing", "bought", "sold")}
        item = found.get("item_code") or found.get("item_name")
        if not item or not rep["covers"]:
            rep["use"] = "It shows stock movements, but not " + ("for which item." if not item else "for which days."); return
        for part in ("opening", "closing"):
            if not moves[part]: self.stop(rep, f"It shows stock movements, but no {part} stock.", part, f"Which column has the {part} stock?", part); return
        put = lambda k, v: ing.__setitem__(f"stock_rollforward.{k}", v)
        put("item", {"header": item, "is": "item_code" if item == found.get("item_code") else "item_name"})
        put("period_from", {"from_label": "covers_from"}); put("period_to", {"from_label": "covers_to"})
        put("opening_qty", {"header": moves["opening"][0]}); put("closing_qty", {"header": moves["closing"][0]})
        if moves["sold"]: put("sold_qty", {"header": moves["sold"][0], "absolute": True})
        if moves["bought"]: put("purchased_qty", {"header": moves["bought"][0], "absolute": True})
        other = moves["other"]
        put("adjustment_qty", {"header": other, "combine": "sum"} if other else {"fixed": 0})
        for k, name in (("opening_value", "opening_value"), ("closing_value", "closing_value")):
            if moves[k]: put(name, {"header": moves[k][0], "internal": True})
        for kind, headers in moves.items():
            for h in headers:
                value = kind.endswith("_value")
                rep["notes"][h].update(means="value" if value else {"other": "adjusted"}.get(kind, kind), sure=True, why="You said so." if rep["notes"][h].get("by_hand") else "Its name says so.")
        for h, kind in self.guessed.items():
            as_ = {"other": "adjusted"}.get(kind, kind)
            rep["notes"][h].update(sure=False, why="The stock adds up with it.")
            if h in self.hinted: rep["notes"][h].update(why=AI_SAYS, by_ai=t.answers["ai"][h]["why"])
            ask(rep, f"guess:{h}", as_, f"Does '{h}' show " + {"other": "corrections to the stock", "bought": "what came in", "sold": "what was sold"}.get(kind, f"the {kind} stock") + "?",
                ("yes", {"columns": {h: as_}}), ("no", {"columns": {h: ""}}), header=h, means=as_)
        # opening + bought - sold + adjusted = closing, or the columns were read wrong
        good = balance(t, moves, spec.get("decimal"))
        rep["adds_up"] = [good, len(t.body)]
        if good < len(t.body) * 0.95: ask(rep, "movement", "movement", "The movements do not add up to the closing stock. Is one of these columns something else?", ("leave", {"leave": True}), ("keep", said("movement", "keep")), good=good, all=len(t.body))
        self.data_rows(t, rep, item)
        spec["sections"] = rep["sections"] = ["stock_rollforward"]

    def item_list(self, t, rep):
        spec, ing, found = rep["spec"], rep["spec"]["ingredients"], rep["found"]
        code, name = found.get("item_code") or found.get("item_name"), found.get("item_name") or found.get("item_code")
        count = found.get("stock_qty") or found.get("quantity")
        many = len(t.body)
        full = "item_name" in found and ("price" in found or "category" in found or "kind" in found or "unit" in found or "item_code" in found)
        if not full and not count: rep["use"] = "It names items, but nothing about them that Plumb needs."; return
        sections = []
        if full:
            sections.append("items")
            ing["items.item_code"], ing["items.item_name"] = {"header": code}, {"header": name}
            if code == name: ask(rep, "names_as_codes", "item_code", "This list has no codes. May the name be used as the code?", ("yes", said("names_as_codes", "yes")), ("no", {"leave": True}))
            seen = Counter(str(v).strip() for v in t.values(t.columns[code]))
            twice = [k for k, n in seen.items() if n > 1]
            if twice:
                ask(rep, "twice", "item_code", f"{len(twice)} codes are in the list more than once, such as {twice[0]}. Which line is right?", ("first", said("twice", "first")), ("last", said("twice", "last")), n=len(twice), example=twice[0])
                spec["one_per_item"] = t.answers.get("said", {}).get("twice", "last")
            kind = found.get("kind")
            values = sorted({str(v).strip() for v in t.values(t.columns[kind])}) if kind else []
            told = {v: t.answers.get("kinds", {}).get(v) or ("service" if re.search(SERVICE, v) else "stock" if re.search(GOODS, v) else None) for v in values}
            if kind and (any(told.values()) or rep["notes"][kind].get("by_hand")):
                ing["items.item_kind"] = {"header": kind, "map": {v: k or "stock" for v, k in told.items()}}
                for v in [v for v, k in told.items() if not k][:12]:
                    ask(rep, f"kind:{v}", "item_kind", f"Is '{v}' something you keep in stock?", ("yes", {"kinds": {v: "stock"}}), ("service", {"kinds": {v: "service"}}), value=v)
            else:
                ing["items.item_kind"] = {"fixed": "stock"}
                if kind: rep["notes"][kind].update(means=None, sure=False, why="It does not say which items are services.")
                few = [h for h, n in rep["notes"].items() if not n["means"] and "few" in looks_like(t.values(t.columns[h]))]
                ask(rep, "services", "item_kind", "Does this list have services in it, such as delivery or installation? They are not counted as stock.",
                    ("goods_only", said("services", "no")), *((h, {"columns": {h: "kind"}}) for h in few), ("services_unmarked", said("services", "unmarked")))
            if "category" in found: ing["items.category"] = {"header": found["category"]}
            elif t.single and len({x for _, _, x in t.single}) < many / 2 and self.groups(t):
                ing["items.category"] = {"from_group_row": True}; spec["group_row"] = {"gives": "items.category"}
                rep["category_rows"] = self.groups(t)
            if "price" in found: ing["items.selling_price"] = {"header": found["price"], "includes_ppn": "unknown"}
            if "unit" in found: ing["items.unit"] = {"header": found["unit"]}
            if "barcode" in found: ing["items.barcode"] = {"header": found["barcode"]}
            free = [looks_like(t.values(t.columns[h])) for h, n in rep["notes"].items() if not n["means"] and "also" not in n]
            if "price" not in found and any("number" in k for k in free): ask(rep, "price", "price", "Which column has the selling price?", column="price")
            if "category" not in found and not t.single and any("words" in k for k in free): ask(rep, "category", "category", "Which column has the category?", column="category")
        if count:
            day = {"header": found["stock_day"]} if "stock_day" in found else {"from_label": "covers_to"} if rep["covers"] else None
            if day:
                if full: ing["stock.item"] = {"same_as": "items.item_code"}
                else: ing["stock.item"] = {"header": found.get("item_code") or name, "is": "item_code" if "item_code" in found else "item_name"}
                ing.update({"stock.quantity": {"header": count}, "stock.as_of": day, "stock.count_type": {"fixed": "system"}})
                sections.append("stock")
                rep["notes"][count].update(means="stock_qty")
            else: ask(rep, "stock_day", "stock_day", "This list has stock figures, but no date. Which column says from which day they are?", column="stock_day")
        if not sections: rep["use"] = "It has stock figures without a date."; return
        if any(c == t.columns[name] for _, c, _ in t.single): spec["name_continues"] = {"header": name}
        self.data_rows(t, rep, code)
        spec["sections"] = rep["sections"] = sections

    def groups(self, t):
        """Rows with only a category name in them."""
        skip = [re.compile(p) for p in skip_rows(t)]
        inside = set(t.columns.values())
        rows = [x for _, c, x in t.single if c not in inside and not any(p.search(x) for p in skip)]
        return list(dict.fromkeys(rows)) if len(rows) >= 2 else []

    def fields(self, t, rep, fields):
        doc = rep["doc"] = {}
        for label, values in fields.items():
            values = [v for v in values if v is not None]
            if not values: continue
            kinds = looks_like(values)
            for meaning, words, need in MEANINGS:
                if meaning in ("date", "document_no", "supplier", "private", "amount") and re.search(words, plain(label)) and (need == "any" or need in kinds):
                    if meaning == "amount": doc.setdefault("totals", []).append(label)
                    else: doc.setdefault(meaning, label)
                    break
        if doc.get("document_no") and doc.get("date"): rep["spec"]["layout"] = "per_document"

    def lines(self, t, rep):
        """Sales or purchase lines: a date, a document, an item and a quantity on each."""
        spec, ing, found, doc = rep["spec"], rep["spec"]["ingredients"], rep["found"], rep.get("doc", {})
        layout, qty = spec["layout"], found.get("quantity") or found.get("stock_qty")
        item = found.get("item_code") or found.get("item_name")
        grouped = None
        if not item and layout == "table":
            # the item stands on its own row above its lines
            rows = Counter(c for _, c, x in t.single if name_key(x) in self.items["names"] or name_key(x) in self.items["codes"])
            if rows and rows.most_common(1)[0][1] >= 3: grouped = rows.most_common(1)[0][0]
        if not item and grouped is None: rep["use"] = "It has dates and amounts, but does not say which item was in each document."; return
        if not qty: self.stop(rep, "It does not say how many pieces.", "quantity", "Which column has the number of pieces?", "quantity"); return
        number = doc.get("document_no") if layout == "per_document" else found.get("document_no")
        if not number: ask(rep, "document_no", "document_no", "Which column has the invoice or receipt number?", column="document_no")
        # sold or bought: the title, then the words in the columns, then the document prefix
        text = plain(" ".join([*(str(c[0][1]) for r in t.rows[:t.at] if len(c := filled(r)) == 1), t.sheet, os.path.splitext(os.path.basename(t.file))[0]]))
        heads = plain(" ".join([*t.columns, *(v for v in doc.values() if isinstance(v, str))]))
        prefix = {m[0].upper() for v in (t.values(t.columns[number]) if layout == "table" and number else []) if (m := re.match(r"[A-Za-z]+", str(v)))}
        customer = any(n["means"] == "private" and re.search(r"pelanggan|customer|pembeli|buyer|konsumen", plain(h)) for h, n in rep["notes"].items())
        votes = [(bool(re.search(SELLS, x)) or extra_s, bool(re.search(BUYS, x)) or extra_b) for x, extra_s, extra_b in
                 ((text, False, False), (heads, customer, "supplier" in found or "supplier" in doc), ("", bool(prefix & {"SI", "INV", "SO", "SJ", "FJ"}), bool(prefix & {"PI", "PO", "PB", "FB"})))]
        side = next(("sales" if a else "purchases" for a, b in votes if a != b), None)
        rep["side_sure"] = side is not None
        if t.answers.get("side"): side = t.answers["side"]
        elif not side: side = "sales"; ask(rep, "side", "side", "Are these goods you sold, or goods you bought?", ("sold", {"side": "sales"}), ("bought", {"side": "purchases"}))
        word = "sale" if side == "sales" else "purchase"
        put = lambda k, v: ing.__setitem__(f"{side}.{k}", v)
        if layout == "per_document":
            spec["doc_fields"] = {k: doc[k] for k in ("document_no", "date", "supplier") if doc.get(k)}
            put("date", {"from_doc_field": "date"}); put("document_no", {"from_doc_field": "document_no"})
        else:
            put("date", {"header": found["date"]})
            if number: put("document_no", {"header": number})
            order, certain = day_order(t.values(t.columns[found["date"]]))
            if not certain:
                order = {"yes": "dmy", "no": "mdy"}.get(t.answers.get("said", {}).get("dates"), order)
                ask(rep, "dates", "dates", "Is 03/04/2026 in this report the 3rd of April?", ("yes", said("dates", "yes")), ("no_march", said("dates", "no")))
            if order == "mdy": spec["dates"] = "mdy"
            blank = [h for h in (found["date"], number, found.get("supplier")) if h and len(t.values(t.columns[h])) < len(t.lines()) * 0.98]
            if blank and grouped is None: spec["fill_down"] = blank
        if grouped is not None:
            spec["layout"] = "grouped_by_item"; spec["item_row"] = {"column": chr(65 + grouped)}
            in_codes = sum(name_key(x) in self.items["codes"] for _, c, x in t.single if c == grouped) > sum(name_key(x) in self.items["names"] for _, c, x in t.single if c == grouped)
            put("item", {"from_item_row": True, "is": "item_code" if in_codes else "item_name"})
        else: put("item", {"header": item, "is": "item_code" if item == found.get("item_code") else "item_name"})
        put("quantity", {"header": qty, "absolute": True})
        rep["notes"][qty].update(means="quantity")
        kind, certain, why = line_type(t, number if layout == "table" else None, qty, word, spec.get("decimal"))
        if not certain:
            ask(rep, "returns", "line_type", f"{why} Is that right?", ("yes", said("returns", "yes")), ("no_minus", said("returns", "no")), what=why.split(" documents")[0])
            if t.answers.get("said", {}).get("returns") == "no": kind, why = {"header": qty, "by_sign": {"plus": word, "minus": "return"}}, "A minus quantity is a return."
        put("line_type", kind); rep["returns"] = why
        if "unit" in found: put("unit_written", {"header": found["unit"]})
        amount, cost = found.get("amount"), found.get("cost") or (found.get("price") if side == "purchases" and not rep["notes"].get(found.get("price"), {}).get("by_hand") else None)
        if side == "sales":
            if amount:
                ppn = t.answers.get("said", {}).get("ppn", "unknown")
                put("amount", {"header": amount, "absolute": True}); put("amount_includes_ppn", {"fixed": ppn})
                ask(rep, "ppn", "amount", "Do these sales amounts include PPN?", ("yes", said("ppn", "yes")), ("no", said("ppn", "no")), ("not_known", said("ppn", "unknown")), header=amount)
            else: ask(rep, "amount", "amount", "Which column has the money for the whole line?", column="amount")
        else:
            if cost: put("unit_cost", {"header": cost, "internal": True}); rep["notes"][cost].update(means="cost")
            if layout == "per_document" and doc.get("supplier"): put("supplier", {"from_doc_field": "supplier"})
            elif "supplier" in found: put("supplier", {"header": found["supplier"]})
            if amount: rep["notes"][amount]["kept_out"] = True         # what was paid stays out of Plumb
        self.data_rows(t, rep, found.get("document_no") if grouped is not None else item)
        # subtotals printed under each item or document are the proof that no line was missed
        if spec["layout"] == "grouped_by_item" and t.totals: spec["subtotal_check"] = {"header": qty}
        if layout == "per_document" and amount and doc.get("totals"): self.document_total(t, rep, amount, doc["totals"])
        spec["sections"] = rep["sections"] = [side]

    def document_total(self, t, rep, amount, labels):
        """Which printed total equals the sum of the lines above it."""
        sums, printed, now, body = [], defaultdict(list), None, dict(t.body)
        for i, r in enumerate(t.rows):
            if i in body and now is not None:
                try: sums[now] += parse_number(r[t.columns[amount]] or 0, rep["spec"].get("decimal"))
                except (ValueError, IndexError): pass
                continue
            cells = filled(r)
            for k, (_, v) in enumerate(cells):
                if str(v).strip() == rep["doc"]["document_no"]: sums.append(0.0); now = len(sums) - 1
                elif str(v).strip() in labels and now is not None:
                    after = [x for _, x in cells[k + 1:] if is_figure(x)]
                    if after: printed[str(v).strip()].append((now, parse_number(after[0], rep["spec"].get("decimal"))))
        right = {k: sum(abs(sums[n] - x) < 1 for n, x in v) for k, v in printed.items()}
        best = max(right, key=right.get, default=None)
        if best: rep["documents"] = [right[best], len(printed[best])]
        if best and right[best] >= len(sums) * 0.9:
            rep["spec"]["doc_fields"]["total"] = best
            rep["spec"]["doc_total_check"] = {"lines": amount, "equals_doc_field": "total"}

    def data_rows(self, t, rep, key):
        values = [r[t.columns[key]] for _, r in t.body if t.columns[key] < len(r) and r[t.columns[key]] is not None]
        rep["spec"]["row_is_data"] = {"header": key, "pattern": pattern_for(values)}

    # ------------------------------------------------------------ which report feeds which part
    def choose(self):
        """One report for each part. The same layout can come in many files, and those are used together."""
        kinds = {}
        for r in self.reports:
            if r["sections"] and not r.get("same_as"): kinds[id(r)] = r
        firsts = list(kinds.values())
        lines = {id(r): len(r["table"].lines()) for r in firsts}
        wants = lambda r: len(r["spec"]["ingredients"])
        taken, self.used = {}, []
        before = {p for f in (self.base or {"files": []})["files"] for p in f["sections"]}
        for r in firsts:
            r["sections"] = r["spec"]["sections"] = [p for p in r["sections"] if p not in before]
            if not r["sections"]: r["use"] = "Plumb already knows another report of this shop for this part."
            r["spec"]["ingredients"] = {k: v for k, v in r["spec"]["ingredients"].items() if k.split(".")[0] not in before}
        firsts = [r for r in firsts if r["sections"]]
        for part in ("items", "stock_rollforward", "sales", "purchases", "stock"):
            if part in taken: continue
            able = [r for r in firsts if part in r["sections"]]
            if not able: continue
            # a list that also has dated stock, more rows and more of what Plumb needs; for lines, one row per line before invoices
            best = max(able, key=lambda r: (("stock" in r["sections"], bool(r["covers"])) if part == "items" else r["spec"]["layout"] != "per_document", lines[id(r)], wants(r)))
            for p in best["sections"]:
                if p in taken: best["spec"]["ingredients"] = {k: v for k, v in best["spec"]["ingredients"].items() if not k.startswith(p + ".")}
                else: taken[p] = best
            best["sections"] = best["spec"]["sections"] = [p for p in best["sections"] if taken[p] is best]
            self.used.append(best)
            for r in able:
                if r is not best: r["second_for"] = best
        self.taken = taken
        if (r := taken.get("purchases")) and "purchases.supplier" not in r["spec"]["ingredients"]: r["no_supplier"] = True
        # invoices can add what the purchase lines do not have: the supplier, and what was paid
        main = taken.get("purchases")
        for r in firsts:
            if main and r.get("second_for") is main and r["spec"]["layout"] == "per_document":
                have, more = {k for k in main["spec"]["ingredients"]}, r["spec"]["ingredients"]
                adds = [k for k in ("purchases.supplier", "purchases.unit_cost") if k in more and k not in have]
                if adds:
                    r["spec"].update(role="enrich", join_on=["document_no", "item_code"], ingredients={k: v for k, v in more.items() if k in ("purchases.item", "purchases.quantity", *adds)})
                    r.pop("second_for"); r["adds"] = [a.split(".")[1] for a in adds]; self.used.append(r)
                    if "purchases.supplier" in adds: main.pop("no_supplier", None)
        if main and main.get("no_supplier"): self.ask_supplier(main)

    def by_word(self):
        """A column of the item list with a name another shop taught Plumb. All it does is ask. It comes last, when Plumb
        has settled what every report and every other column is, and changes nothing until a person has said yes."""
        for rep in self.used if WORDS else []:
            if "items" not in rep["sections"] or set(rep["sections"]) - {"items", "stock"}: continue
            t, notes, asked = rep["table"], rep["notes"], {q["v"].get("header") for q in rep["ask"]}
            for h, n in notes.items():
                meaning = WORDS.get(bare(h))
                if not meaning or meaning in rep["found"] or any(o["means"] == meaning for o in notes.values()) or n["means"] or "also" in n or h in asked or h in t.answers.get("columns", {}) or not can_hold(meaning, t.values(t.columns[h])): continue
                if any(q["id"].startswith("guess:") and q["about"] == meaning for q in rep["ask"]): continue
                n["word"] = meaning
                # "Which column has the price?" comes back after a no. Until then its other candidates stand beside the yes.
                others = [o for q in rep["ask"] if q["column"] == meaning for o in q["options"] if o["label"] != h and o["label"] in notes and not notes[o["label"]]["means"]]
                rep["ask"] = [q for q in rep["ask"] if q["column"] != meaning]
                ask(rep, f"guess:{h}", meaning, QUESTION[meaning].format(h), ("yes", {"columns": {h: meaning}}), *((o["label"], o["set"]) for o in others), ("no", {"columns": {h: ""}}), header=h, means=meaning)

    def ask_supplier(self, main):
        t = main["table"]
        if "supplier" in t.answers.get("said", {}): return
        ask(main, "supplier", "supplier", "Which column has the supplier?", column="supplier")
        main["ask"][-1]["options"] = [dict(label=h, set={"columns": {h: "supplier"}}) for h, n in main["notes"].items() if not n["means"] and "words" in looks_like(t.values(t.columns[h]))] + [dict(label="none", set=said("supplier", "none"))]

    def recipe(self):
        files, skip, covers = [], [], []
        for n, r in enumerate(self.used, 1 + len(self.base["files"] if self.base else [])):
            r["spec_name"] = f"layout{n}_"
            word = re.sub(r"[^a-z0-9]+", "_", (r["table"].title or r["sections"][0]).lower()).strip("_")[:40]
            files.append({"match": f"layout{n}_{word}_*.xlsx", **r["spec"]})
            skip += skip_rows(r["table"])
            if r["covers"]: covers.append(r["cover_text"])
        answers = {t.key: a for t in self.tables if (a := {k: v for k, v in t.answers.items() if k != "ai"})}
        if self.base:
            label = json.loads(json.dumps(self.base["file_label"]))
            if covers: label["covers"]["find_text"] = "|".join(dict.fromkeys([x for x in [label["covers"]["find_text"]] if x != r"(?!)"] + covers))
            return {**self.base, "file_label": label, "approved_by": None, "approved_at": None, "skip_rows": list(dict.fromkeys(self.base["skip_rows"] + skip)),
                    "files": self.base["files"] + files, "answers": {**self.base.get("answers", {}), **answers}}
        return {
            "retailer": self.shop, "drafted_by": "layout_learner", "approved_by": None, "approved_at": None,
            "file_label": {"source_system": "manual", "business": self.shop, "charges_ppn": "unknown", "currency": "IDR", "channel": "store",
                           "printed_at": {"from_filename": r"_(\d{12})", "format": "%y%m%d%H%M%S", "without": "newest_day"},
                           "covers": {"find_text": "|".join(dict.fromkeys(covers)) or r"(?!)"}},
            "skip_rows": list(dict.fromkeys(skip)), "pick_run": "same_day_as_items", "manual_names": {}, "files": files, "answers": answers}

    def for_ai(self, r):
        """What an AI may see of a report with columns nobody can place: names, facts and masked rows. None when nothing is missing,
        when it was asked before, or when the report is not used anyway."""
        t, said_ = r["table"], r["table"].answers
        notes = {h: n for h, n in r["notes"].items() if not TELLS.search(h)}
        if r.get("same_as") or r.get("second_for") or said_.get("leave") or "ai" in said_: return None
        if self.base and not r["sections"] and r["use"].startswith("Plumb already knows"): return None
        if not r["sections"] and not r.get("blocked") and len(t.lines()) < 10: return None
        have = {n["means"] for n in notes.values() if n["means"]} | set(r.get("moving", {}))
        has_item, parts = bool(have & {"item_code", "item_name"}) or r["spec"]["layout"] == "grouped_by_item", r["sections"] or (["stock_rollforward"] if "moving" in r else [])
        may = [m for m in dict.fromkeys(m for p in parts or FITS for m in FITS[p]) if m not in have and m not in r.get("doc", {})]
        short = [m for p in parts for m in NEEDS[p] if m in may] if r["sections"] else may
        if "category" in short and r.get("category_rows"): short.remove("category")
        if "stock_qty" in have and "stock" not in r["sections"] and "stock_day" in may: short.append("stock_day")
        if r["sections"] == ["items"] and "stock_qty" in may and not any("stock" in x["sections"] for x in self.used): short.append("stock_qty")   # this could be the shop's only stock count
        if has_item and r["sections"]: short = [m for m in short if m not in ("item_code", "item_name")]
        none = {k for k, v in said_.get("said", {}).items() if v == "none"}
        open_ = [h for h, n in notes.items() if not n["means"] and n["filled"] and h not in said_.get("columns", {}) and any(can_hold(m, t.values(t.columns[h])) for m in short if m not in none)]
        if not open_: return None
        lines = t.lines(); step = max(1, len(lines) // 4)
        cell = lambda row, h: None if t.columns[h] >= len(row) or row[t.columns[h]] is None else "(hidden)" if notes[h]["means"] in ("private", "note") else masked(row[t.columns[h]])
        numbers = [h for h, n in notes.items() if n["means"] not in ("item_code", "document_no", "counter", "barcode", "private", "note") and "number" in looks_like(t.values(t.columns[h]))]
        return {"report": " and ".join(parts) or "not known", "lines": len(lines), "unknown": open_, "may_be": may,
                "columns": [{"name": h, "is": n["means"] or "", "facts": [] if n["means"] in ("private", "note") else facts(t, h, self.items)} for h, n in notes.items()],
                "sums": relations(t, numbers), "rows": [{h: cell(row, h) for h in notes} for row in lines[::step][:4]]}

    def summary(self):
        out = []
        for r in self.reports:
            t = r["table"]
            for_ai = self.for_ai(r)
            use = r["use"] or (f"The same layout as {r['same_as']['table'].where}." if r.get("same_as") else f"Plumb already takes this from {r['second_for']['table'].where}." if r.get("second_for") else "")
            out.append(dict(key=t.key, answers=t.answers, spec=r.get("spec_name", ""), adds_up=r.get("adds_up"), documents=r.get("documents"), same_as=r["same_as"]["table"].where if r.get("same_as") else "", side=r["sections"][0] if r["sections"] and r["sections"][0] in ("sales", "purchases") else "",
                            file=t.where, title=t.title, parts=r["sections"] if not use or r.get("same_as") else [], adds=r.get("adds", []), layout=r["spec"]["layout"], not_used=use, rows=len(t.body),
                            for_ai=for_ai, columns=list(r["notes"].values()), category_rows=r.get("category_rows", [])[:5], returns=r.get("returns", ""),
                            questions=r["ask"] if (not use or r.get("blocked")) and not r.get("same_as") and not r.get("second_for") else []))
        for t in self.unread: out.append(dict(file=t.where, title=t.title, parts=[], not_used="Plumb found no table with column names in it.", rows=0, columns=[], questions=[]))
        return {"shop": self.shop, "reports": out, "parts": sorted({p for r in self.used for p in r["sections"]})}


def tables_in(source, base=None):
    """Every table in the folder that Plumb cannot read yet: not its own standard files, and no report this shop confirmed before."""
    out, seen = [], set()
    for folder, _, names in os.walk(source):
        for n in sorted(names, key=lambda n: (len(n), n)):
            if not n.lower().endswith(TABLES) or n.startswith((".", "~$")): continue
            path = os.path.join(folder, n)
            with open(path, "rb") as f: mark = hashlib.sha256(f.read()).hexdigest()
            if mark in seen: continue                                      # the same file twice would count every line twice
            seen.add(mark)
            try: sheets, _, _ = sheets_of(path)
            except Exception: continue                                     # folder_sorter.py tells the owner about files that cannot be opened
            out += [Table(os.path.relpath(path, source), name if len(sheets) > 1 else "", rows) for name, rows in sheets
                    if not standard_part(rows) and not (base and recipe_report(rows, base)[0])]
    return out


read_rows = lambda path: list(csv.DictReader(open(path, encoding="utf-8", newline=""))) if path and os.path.exists(path) else []


def main(source, out, shop=None, answers=None, recipe=None, known=None):
    base = yaml.safe_load(open(recipe, encoding="utf-8")) if recipe else None
    answers = json.load(open(answers, encoding="utf-8")) if answers else {}
    learner = Learner(tables_in(source, base), shop or "new shop", answers, base, read_rows(known)).learn()
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, "draft.yaml"), "w", encoding="utf-8") as f: yaml.safe_dump(learner.recipe(), f, allow_unicode=True, sort_keys=False, width=160)
    summary = learner.summary()
    with open(os.path.join(out, "draft.json"), "w", encoding="utf-8") as f: json.dump(summary, f, ensure_ascii=False, indent=1, default=str)
    for r in summary["reports"]:
        print(f"{r['file']}: {'+'.join(r['parts']) or 'not used'}  {r['not_used']}")
        for c in r["columns"]: print(f"    {c['column']!r}: {c['means'] or '?'}{'' if c['sure'] else ' (not sure)'}. {c['why']}")
        for q in r["questions"]: print("    ASK", q["question"])


def printed_totals(tables, headers):
    """Totals printed in the report beside the sum of the lines above them: {header: [adds up, does not]}, and one example."""
    out = {}
    for t in tables:
        sign = decimal_sign([v for h in headers for v in t.values(t.columns[h]) if is_figure(v)])[0]
        def fig(r, c):
            try: return parse_number(r[c], sign)
            except (ValueError, IndexError, TypeError): return None
        for h in headers:
            c = t.columns[h]
            total = sum(x for _, r in t.body if (x := fig(r, c)) is not None)
            named = [x for _, r in t.totals if isinstance(filled(r)[0][1], str) and (x := fig(r, c)) is not None]
            if not named: continue
            right = any(abs(x - total) < 1 for x in named)
            now = out.setdefault(h, dict(ok=0, bad=0, printed=0, read=0))
            now["ok" if right else "bad"] += 1; now["printed"] += total if right else named[-1]; now["read"] += total
    return out


def prove(source, out, known=None):
    """Read the files with the draft, with the very programs an import uses, and hold the result against the report itself."""
    here, draft = os.path.dirname(os.path.abspath(__file__)), json.load(open(os.path.join(out, "draft.json"), encoding="utf-8"))
    recipe, proof = os.path.join(out, "draft.yaml"), {}
    tables = {t.where: t for t in tables_in(source)}
    with tempfile.TemporaryDirectory() as tmp:
        files, sorted_, std = (os.path.join(tmp, x) for x in ("in", "sorted", "std"))
        os.makedirs(std)
        for folder, _, names in os.walk(source):
            for n in names:
                if not n.lower().endswith(TABLES) or n.startswith((".", "~$")): continue
                to = os.path.join(files, os.path.relpath(os.path.join(folder, n), source))
                os.makedirs(os.path.dirname(to), exist_ok=True); shutil.copyfile(os.path.join(folder, n), to)
        run = lambda *a: subprocess.run([sys.executable, "-W", "ignore", *a], cwd=here, capture_output=True, text=True)
        steps = [run("folder_sorter.py", files, sorted_, recipe)]
        if not steps[0].returncode: steps.append(run("plumb_engine.py", "shopping_list.yaml", recipe, os.path.join(sorted_, "data"), std, *([known] if known else [])))
        stopped = steps[-1].returncode and (steps[-1].returncode != 3 and (steps[-1].stderr or steps[-1].stdout)[-600:] or "needs items")
        got = {p: read_rows(os.path.join(std, f"{p}.csv")) for p in ("items", "sales", "purchases", "stock", "stock_rollforward")}
        path = os.path.join(sorted_, "sorted.json")
        piles = {f["file"]: f for f in json.load(open(path, encoding="utf-8"))["files"]} if os.path.exists(path) else {}
        used, issues, lost = read_rows(os.path.join(std, "source_files.csv")), read_rows(os.path.join(std, "issues.csv")), read_rows(os.path.join(std, "unmatched.csv"))
    for r in draft["reports"]:
        if not r["spec"] or r["same_as"]: continue
        mine = [f for f in used if f["file"].startswith(r["spec"]) and f["used"] == "yes"]
        alike = [x["file"] for x in draft["reports"] if x["key"] == r["key"] and x["file"] in tables]
        aside = [piles[f] for f in alike if piles.get(f, {}).get("pile") in ("skip", "fix")]        # another run of the same days, or another branch
        whole = [tables[f] for f in alike if f not in {x["file"] for x in aside}]
        p = proof[r["file"]] = dict(parts=[], read=sum(int(f["rows_read"]) for f in mine), rejected=sum(int(f["rows_rejected"]) for f in mine), files=len(mine), lines=len({id(x) for t in whole for _, x in t.body}))
        p["aside"] = [dict(file=x["file"], why=x["why"], fix=x["pile"] == "fix") for x in aside]
        p["why_rejected"] = [f"{n} × {why}" for why, n in Counter(i["detail"] for i in issues if i["rule"] == "ROW_REJECTED" and i["file"].startswith(r["spec"])).most_common(3)]
        groups = [sum(int(f[k] or 0) for f in mine) for k in ("subtotals_ok", "subtotals_bad")]
        p["documents"] = r["documents"] or ([groups[0], sum(groups)] if sum(groups) else None)     # [groups of lines that equal the total printed under them, all]
        labels = [d for f in mine for d in (f["covers_from"], f["covers_to"]) if d]
        if labels: p["printed_days"] = [min(labels)[:10], max(labels)[:10]]
        for part in r["parts"]:
            rows = got[part] if part == "items" else [x for x in got[part] if x["_file"].startswith(r["spec"])]
            days = sorted(x["date"] for x in rows if x.get("date"))
            sign = lambda x: -1 if x["line_type"] == "return" else 1
            p["parts"].append(dict(part=part, rows=len(rows), first=days[0] if days else (rows[0].get("as_of") or "")[:10] if part == "stock" and rows else "", last=days[-1] if days else "",
                returns=sum(x["line_type"] == "return" for x in rows) if part in ("sales", "purchases") else 0,
                quantity=sum(float(x["quantity"] or 0) * (sign(x) if "line_type" in x else 1) for x in rows) if part in ("sales", "purchases", "stock") else None,
                money=sum(float(x["amount"] or 0) * sign(x) for x in rows) if part == "sales" and any(x["amount"] for x in rows) else None,
                priced=sum(bool(float(x["selling_price"] or 0)) for x in rows) if part == "items" else None,
                lost=[dict(item=x["item"], rows=int(x["rows"])) for x in lost if x["section"] == part][:20]))
        keep = [c["column"] for c in r["columns"] if c["means"] in ("quantity", "amount", "stock_qty", *MOVED)]
        p["totals"] = printed_totals(whole, [h for h in keep if whole and h in whole[0].columns]) if not p["documents"] else {}
        p["adds_up"] = r["adds_up"]
    result = {"stopped": stopped or "", "proof": proof}
    with open(os.path.join(out, "proof.json"), "w", encoding="utf-8") as f: json.dump(result, f, ensure_ascii=False, indent=1)
    print(json.dumps(result, ensure_ascii=False, indent=1))


def save(out, to, who):
    """Keep the draft as this shop's recipe. The one it had is kept beside it."""
    draft = json.load(open(os.path.join(out, "draft.json"), encoding="utf-8"))
    left = [f"{r['file']}: {q['question']}" for r in draft["reports"] for q in r["questions"]]
    if left: sys.exit("These questions are still open:\n" + "\n".join(left))
    if not draft["parts"]: sys.exit("There is nothing in this draft that Plumb can use.")
    with open(os.path.join(out, "draft.yaml"), encoding="utf-8") as f: recipe = yaml.safe_load(f)
    recipe.update(approved_by=who, approved_at=dt.datetime.now().isoformat(timespec="seconds"))
    os.makedirs(os.path.dirname(os.path.abspath(to)), exist_ok=True)
    if os.path.exists(to): shutil.copyfile(to, f"{os.path.splitext(to)[0]}.before-{dt.datetime.now():%y%m%d%H%M%S}.yaml")
    with open(to + ".new", "w", encoding="utf-8") as f: yaml.safe_dump(recipe, f, allow_unicode=True, sort_keys=False, width=160)
    os.replace(to + ".new", to)
    print(f"Saved. Plumb reads these reports by itself from now on: {to}")


if __name__ == "__main__":
    args = [a or None for a in sys.argv[1:]]
    if args[:1] == ["--prove"] and len(args) in (3, 4): prove(*args[1:])
    elif args[:1] == ["--save"] and len(args) == 4: save(*args[1:])
    elif 2 <= len(args) <= 6 and not str(args[0]).startswith("--"): main(*args)
    else: sys.exit(__doc__)
