"""Picture engine: read a shop's product pictures, match each one to an item, and say what is missing or wrong.

    python3 picture_engine.py <items.csv> <source_folder> <output_folder> [saved_folder]
    python3 picture_engine.py --save <output_folder> <saved_folder> ['{"accept": {"1": "200106"}, "replace": false}']

The first line only reads and reports. The second keeps the matched pictures in the shop's private folder,
data/<shop>/, with the unsure ones a person accepted. An item that already has a picture keeps it unless
"replace" is true, and a replaced picture is moved to pictures/replaced, not thrown away.

The item list is Plumb's standard items.csv (item_code, item_name, category, item_kind). The source folder
may hold any mix of:
  pictures      .jpg .png .webp ..., named by item code, model code or item name, in folders or a .zip
  picture list  .csv or .xlsx saying which picture file belongs to which item
  item sheet    .xlsx with the pictures pasted into the rows
  catalogue     .pdf with the name or model code printed beside each picture, as text or as part of the picture

How a picture is matched, strongest first: the item code; the model code in the item's name (AC-08 is the same
as "A C - 0 8"); every word of the name. A match is only made when exactly one item fits. Anything less is
"unsure" and waits for a person. The engine never puts a picture on a guessed item.

Names that are part of a picture are read by a text reader (rapidocr) that runs on this computer. No page is
sent anywhere. A name it could not read clearly is always "unsure".

It writes, in the output folder:
  matched/<item_code>.jpg   unsure/<number>.jpg
  pictures.csv    one row per item: its picture, how it was matched, where it came from
  problems.csv    what is missing, what may be wrong, what to fix, and how
  result.json     the same, for the web app
"""
import csv, datetime as dt, difflib, io, json, math, os, re, shutil, sys, zipfile
from collections import Counter, defaultdict

try:
    from PIL import Image, ImageDraw, ImageFont, ImageOps
except ImportError:
    sys.exit("Pictures need one more Python package. Run: pip3 install pillow pypdfium2 rapidocr onnxruntime")

PICTURES = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".tif", ".tiff"}
PHONE = {".heic", ".heif"}                 # iPhone photos: Pillow cannot open these
SMALL = 300                                # a picture whose longest side is under this looks blurry on a screen
LONGEST = 1200                             # saved pictures are no larger than this
CLEAR = 0.9                                # how sure the text reader must be (0 to 1) before a name counts as read
UNPACKED_LIMIT = 1_500_000_000             # a zip may not unpack to more than this many bytes
Image.MAX_IMAGE_PIXELS = 120_000_000


# ---------------------------------------------------------------- words and codes
SIZE = re.compile(r"\d+(?:[.,]\d+)?\s*(?:mm|cm|m2|m|gr|g|kg|v|w|a)?(?:\s*[x*/]\s*\d+(?:[.,]\d+)?\s*(?:mm|cm|m2|m|gr|g|kg|v|w|a|d|lbr|pcs)?)+(?:/[a-z]+)?"
                  r"|\b\d+(?:[.,]\d+)?\s*(?:mm|cm|m2|gr|kg|lbr|pcs)\b|\b\d+[.,]\d+\s*m?\b|\b\d+m\b|/d\b", re.I)
CODE = re.compile(r"\b(?:[a-z]{1,5}[- ]?(?:[a-z][- ])?\d[a-z0-9]*(?:-[a-z0-9]+)*|\d+-[a-z]+\d+)\b", re.I)

def clean(text):
    """'A C - 0 9' was printed with wide letters: close the gaps. Underscores in file names are spaces."""
    text = re.sub(r"[_\s]+", " ", str(text)).strip()
    parts = text.split(" ")
    return "".join(parts) if len(parts) > 3 and all(len(p) == 1 for p in parts) else text

def code_key(code):
    """One spelling for a model code: UV-037, 'uv 37' and UV037 are the same; 25-1 and 2-51 are not."""
    groups = re.findall(r"[a-z]+|\d+", code.lower())
    out = ""
    for g in groups:
        if g.isdigit():
            g = g.lstrip("0") or "0"
            if out and out[-1].isdigit(): out += "."
        out += g
    return out

def sizes(text):
    return {re.sub(r"\s+", "", m).lower().replace(",", ".") for m in re.findall(r"\b\d+(?:[.,]\d+)?\s*cm\b", text, re.I)}

def codes(text):
    return [code_key(m) for m in CODE.findall(SIZE.sub(" ", clean(text)))]

def words(text):
    text = CODE.sub(" ", SIZE.sub(" ", clean(text)))
    return [w for w in re.findall(r"[a-z]+", text.lower()) if len(w) > 1]

def same_name(text):
    return re.sub(r"[^a-z0-9]", "", str(text).lower())


SEVERAL, NO_CODE = "several items fit this name", "the name fits, but the picture does not show the item's model code"

class Items:
    def __init__(self, path):
        with open(path, encoding="utf-8-sig", newline="") as f:
            rows = [r for r in csv.DictReader(f) if (r.get("item_code") or "").strip()]
        self.all = {r["item_code"].strip(): r for r in rows}
        self.stock = {c: r for c, r in self.all.items() if (r.get("item_kind") or "stock") == "stock"}
        self.by_name, self.by_code, self.words, self.codes = defaultdict(set), defaultdict(set), {}, {}
        for c, r in self.stock.items():
            self.by_name[same_name(r["item_name"])].add(c)
            self.words[c], self.codes[c] = set(words(r["item_name"])), codes(r["item_name"])
            for k in self.codes[c]: self.by_code[k].add(c)
        # A word that describes the kind of product ("panel", "marble") says little about which one it is.
        seen = Counter(w for ws in self.words.values() for w in ws)
        kinds = {w for r in self.stock.values() for w in words(r.get("category") or "")}
        self.common = {w for w, n in seen.items() if n > max(5, 0.04 * len(self.stock))} | kinds
        self.sizes = {c: sizes(r["item_name"]) for c, r in self.stock.items()}
        self.all_sizes = set().union(*self.sizes.values()) if self.sizes else set()

    def name(self, code): return self.all[code]["item_name"]

    def holding(self, some): return sum(some <= ws for ws in self.words.values())

    def match(self, label, around="", twice=False):
        """Which items could this label mean? -> (codes, how sure, why). 'around' is the text near the
        label: a page heading, the folder or the file's own name. It can confirm a match, never make one.
        'twice': the same label is printed more than once around here, so the text around cannot decide."""
        label = clean(label)
        if not label: return [], None, ""
        for token in [label] + re.findall(r"[A-Za-z0-9.-]+", label):
            if token in self.stock: return [token], "exact", "the item code"
        found = self.by_name.get(same_name(label))
        if found: return sorted(found), "exact" if len(found) == 1 else "unsure", "the full name" if len(found) == 1 else "two items have this same name"
        own, near = set(words(label)), set(words(around))
        run_on = "".join(re.findall("[a-z]+", around.lower()))                     # 'story board' is printed STORYBOARD
        nearby = lambda w: w in near or (len(w) > 3 and w in run_on)
        label_sizes = sizes(label) or sizes(around) & self.all_sizes
        fits = lambda c: not (label_sizes and self.sizes[c]) or bool(label_sizes & self.sizes[c])
        # The model code.
        for k in codes(label):
            found = [c for c in self.by_code.get(k, ()) if fits(c)]
            if len(found) > 1:                      # one code, several colours: the words must decide
                best = [c for c in found if own & self.words[c] and all(w in own for w in self.words[c] - self.common if not nearby(w))]
                most = max((len(own & self.words[c]) for c in best), default=0)
                best = [c for c in best if len(own & self.words[c]) == most]
                found = best or found
            if len(found) == 1: return found, "exact", "the model code"
            if found: return sorted(found), "unsure", f"{len(found)} items share this model code"
            close = [c for c in self.stock for o in self.codes[c] if o != k and (o.rstrip("abcdefghijklmnopqrstuvwxyz") == k or k.rstrip("abcdefghijklmnopqrstuvwxyz") == o)]
            if len(set(close)) == 1: return close[:1], "unsure", f"the picture says {label[:40]}, one letter different from the item's code"
        if codes(label): return [], None, ""
        # The name. Every word on the label must be in the item's name, and every telling word of the item's
        # name must be on the label or near it.
        if len(own) < 2 and not own - self.common: return [], None, ""
        full, close, uncoded, longer = [], [], [], []
        for c, ws in self.words.items():
            if not fits(c): continue
            missing = own - ws
            left = {w for w in ws - own if len(w) > 2}
            if len(missing) != 1 and not all(nearby(w) for w in left - self.common): continue
            # 'Neoboard' alone is the product line, not a product: the label must be the part that tells items apart.
            if left and 2 * self.holding(left - self.common or left) < self.holding(own): continue
            # A model code that is not printed, or only everyday words in common: the kind of product must be named nearby.
            kind = [w for w in words(self.all[c].get("category") or "") if len(w) > 2]
            if (self.codes[c] or not own - self.common) and not (left - self.common and all(nearby(w) for w in left - self.common)) and not any(nearby(w) for w in kind): continue
            # The item has a model code, the picture shows none, and no product line is named: a common name
            # like 'Natural Oak' is in every supplier's catalogue.
            if not missing and self.codes[c] and not left - self.common: uncoded.append(c)
            elif not missing: full.append(c)
            elif own & ws and len(own) > 1 and len(missing) <= 1:
                # One word spelled differently or shortened ('nt' for 'natural').
                spelled = lambda a, b: difflib.SequenceMatcher(None, a, b).ratio() >= 0.8 or (len(b) in (2, 3) and a[0] == b[0] and re.search(".*".join(b), a))
                telling = left - self.common
                if own & ws and telling and not self.codes[c] and all(nearby(w) for w in telling): longer.append(c)
                if all(any(spelled(w, o) for o in ws - own) for w in missing) and all(nearby(w) or any(spelled(m, w) for m in missing) for w in left - self.common):
                    if missing: close.append(c)
        if len(full) > 1 and not twice:             # the same colour in two product lines: the text around must decide
            score = {c: sum(nearby(w) for w in self.words[c]) for c in full}
            full = [c for c in full if score[c] == max(score.values())]
        if len(full) == 1: return full, "exact", "every word of the name"
        if full: return sorted(full), "unsure", SEVERAL
        if len(close) == 1: return close, "unsure", f"the picture says {label[:40]}, spelled differently"
        if len(longer) == 1 and not close: return longer, "unsure", f"the picture says {label[:40]}, which has one word more than the item's name"
        if uncoded: return sorted(uncoded), "unsure", NO_CODE
        return [], None, ""


# ---------------------------------------------------------------- reading the files
class Reader:
    """Collects candidates: a picture, the words that name it, and where it came from."""
    def __init__(self, source, items, tell=lambda **now: None):
        """tell: called as the work goes on, so the web app can show how far it is."""
        self.source, self.items, self.problems, self.tell = source, items, [], tell
        self.files, self.found, self.read, self.printed, self.named = {}, [], [], {}, {}

    def problem(self, group, kind, what, fix, file="", code=""):
        self.problems.append({"group": group, "kind": kind, "item_code": code, "item_name": self.items.name(code) if code else "", "file": file, "what": what, "fix": fix})

    def collect(self):
        for folder, _, names in os.walk(self.source):
            for n in sorted(names):
                if n.startswith(".") or n.startswith("~$"): continue
                path = os.path.join(folder, n)
                self.files[os.path.relpath(path, self.source)] = (lambda p=path: open(p, "rb").read())
        for name in [f for f in self.files if f.lower().endswith(".zip")]:
            try:
                z = zipfile.ZipFile(os.path.join(self.source, name))
                inside = [i for i in z.infolist() if not i.is_dir() and not os.path.basename(i.filename).startswith(".") and "__MACOSX" not in i.filename]
                if sum(i.file_size for i in inside) > UNPACKED_LIMIT: raise ValueError("too large")
                for i in inside: self.files[i.filename] = (lambda z=z, i=i: z.read(i))    # read in memory, never unpacked to disk
                self.read.append({"file": name, "what": f"zip with {len(inside)} files"})
            except Exception:
                self.problem("fix", "unreadable", "This zip could not be opened.", "Zip the pictures again, or send them as a folder.", name)
            del self.files[name]
        kind = lambda f: os.path.splitext(f)[1].lower()
        pictures = {f: r for f, r in self.files.items() if kind(f) in PICTURES}
        for f in self.files:
            if kind(f) in PHONE: self.problem("fix", "unreadable", "This is an iPhone photo (HEIC), which Plumb cannot open.", "Export it as JPG and send it again.", f)
        named = set()
        for f in sorted(self.files):
            if kind(f) in (".csv", ".xlsx"): named |= self.sheet(f, pictures)
        for f, load in sorted(pictures.items()):
            if f in named: continue
            label, around = os.path.splitext(os.path.basename(f))[0], os.path.dirname(f).replace("/", " ")
            label = re.sub(r"\s*\(\d+\)$", "", label)                                 # 'name (1).jpg' is a second copy
            self.add(label, around, f, None, load)
        if pictures: self.read.append({"file": "", "what": f"{len(pictures)} picture files"})
        catalogues = [f for f in sorted(self.files) if kind(f) == ".pdf"]
        for i, f in enumerate(catalogues, 1): self.catalogue(f, i, len(catalogues))

    def add(self, label, around, file, page, load, said=None, room=False, clear=None):
        """said: what a picture list says about this picture. room: a large photo in a catalogue, usually of a room.
        clear: how clearly a name inside a picture was read, 0 to 1. None when the name was real text."""
        self.found.append({"label": clean(label), "around": around, "file": file, "page": page, "load": load, "said": said, "room": room, "clear": clear})

    def sheet(self, f, pictures):
        """A list of pictures, or a sheet with the pictures pasted in. Returns the picture files it names."""
        sheets = []
        try:
            if f.lower().endswith(".csv"):
                text = self.files[f]().decode("utf-8-sig", "replace")
                first = text.split("\n", 1)[0]
                sheets.append((list(csv.reader(io.StringIO(text), delimiter=";" if first.count(";") > first.count(",") else ",")), []))
            else:
                import openpyxl
                for ws in openpyxl.load_workbook(io.BytesIO(self.files[f]()), data_only=True).worksheets:
                    sheets.append(([list(r) for r in ws.iter_rows(values_only=True)], list(ws._images)))
        except Exception:
            self.problem("fix", "unreadable", "This list could not be opened.", "Save it again as .xlsx or .csv.", f)
            return set()
        by_file = {os.path.basename(p).lower(): p for p in pictures}
        used, pasted, listed = set(), 0, 0
        for rows, images in sheets:
            text = [["" if v is None else str(v).strip() for v in r] for r in rows]
            by_row = defaultdict(list)
            for im in images: by_row[im.anchor._from.row].append(im)
            for i, row in enumerate(text):
                files = [v for v in row if os.path.splitext(v)[1].lower() in PICTURES | PHONE]
                if not files and i not in by_row: continue
                others = [re.sub(r"\.0$", "", v) for v in row if v and v not in files]
                codes_here = [v for v in others if v in self.items.all]
                # Without a known item code, the longest text in the row is the name.
                name = max((v for v in others if v not in codes_here and re.search("[A-Za-z]{2}", v)), key=len, default="")
                unknown = next((v for v in others if v not in codes_here and re.fullmatch(r"[A-Za-z]{0,3}\d{3,}", v)), "")
                said = {"code": codes_here[0] if codes_here else "", "name": name, "unknown": "" if codes_here else unknown, "list": f, "row": i + 1}
                for v in files:
                    listed += 1
                    p = by_file.get(os.path.basename(v.replace("\\", "/")).lower())
                    if p: used.add(p); self.add(said["code"] or name, "", p, None, pictures[p], said)
                    else: self.problem("missing", "not_sent", f"Row {i + 1} names the picture {v}, but that picture was not sent.", "Send the picture, or correct its name in the list.", f, said["code"] if said["code"] in self.items.stock else "")
                for im in by_row.get(i, ()):
                    pasted += 1
                    self.add(said["code"] or name, "", f, i + 1, im._data, said)
        if listed or pasted: self.read.append({"file": f, "what": f"{pasted} pictures pasted in rows" if pasted else f"picture list with {listed} rows"})
        else: self.problem("fix", "nothing", "No picture names or pasted pictures were found in this list.", "Check it is the right file. It needs one column with the picture's file name.", f)
        return used

    def catalogue(self, f, number=1, of=1):
        try:
            import pypdfium2 as pdfium
            import pypdfium2.raw as raw
        except ImportError:
            return self.problem("fix", "unreadable", "Reading PDF catalogues needs one more Python package.", "Run: pip3 install pypdfium2", f)
        try: pdf = pdfium.PdfDocument(self.files[f]())
        except Exception: return self.problem("fix", "unreadable", "This PDF could not be opened.", "Check it is not password protected, and send it again.", f)
        blank, hits, looked = 0, 0, 0
        title = re.sub(r"[-_]", " ", os.path.splitext(os.path.basename(f))[0])
        # The cover often names the product line only as a logo, and the file may be called 'PDF (3)'. Only the
        # cover: the pages after it list every line in the catalogue, and would confirm the wrong one.
        if len(pdf): title += " " + " ".join(t for t, _, _ in words_in_picture(pdf[0]))
        for n in range(len(pdf)):
            self.tell(file=os.path.basename(f), number=number, of=of, page=n + 1, pages=len(pdf))
            page = pdf[n]
            w, h = page.get_size()
            lines, clear = text_lines(page, raw), {}
            if not lines:                                       # the names are part of the picture
                seen = words_in_picture(page)
                if not seen: blank += 1; continue
                looked += 1
                lines, clear = [(t, box) for t, box, _ in seen], {box: sure for _, box, sure in seen}
            around = " ".join([title] + [t for t, _ in lines])
            for t, _ in lines:
                for m in CODE.findall(t): self.printed.setdefault(code_key(m), m.upper())
            labels, printed = [], Counter(t.lower() for t, _ in lines)
            for text, box in lines + joined(lines):
                got, sure, why = self.items.match(text, around, printed[text.lower()] > 1)
                # A catalogue is full of words. A name that fits several items there says nothing.
                if got and why not in (SEVERAL, NO_CODE): labels.append((text, box, tuple(got), sure))
            # A label and a longer one holding it can both fit: keep the longer.
            labels = [a for a in labels if not any(b is not a and b[2] == a[2] and inside(a[1], b[1]) and len(b[0]) > len(a[0]) for b in labels)]
            if not labels: continue
            boxes = pictures_on(page, raw, w, h)
            if clear: boxes = parts_of(page, boxes, lines, w, h)
            for _, _, got, sure in labels:
                if sure == "exact" and not clear: self.named.setdefault(got[0], f"{f}, page {n + 1}")
            for (text, box, got, sure), spot in pair(labels, boxes, [x for x in lines if words(x[0]) or codes(x[0])], w, h):
                hits += 1
                self.add(text, around, f, n + 1, (lambda pdf=pdf, n=n, spot=spot: crop(pdf[n], spot)),
                         room=(spot[2] - spot[0]) * (spot[3] - spot[1]) > 0.2 * w * h,
                         clear=None if not clear else min((s for b, s in clear.items() if inside(b, box)), default=0) if read_twice(page, text, box) else 0)
        if blank > len(pdf) / 2:
            if text_reader(): self.problem("fix", "no_text", f"Plumb found no words on {blank} of {len(pdf)} pages.", "Send the pictures as files named by code, or a picture list for this catalogue.", f)
            else: self.problem("fix", "no_text", f"On {blank} of {len(pdf)} pages the names are part of the picture, and the text reader is not installed on this computer.", "Run: pip3 install rapidocr onnxruntime", f)
        self.read.append({"file": f, "what": f"catalogue, {len(pdf)} pages, {hits} pictures beside an item's name" + (f", {looked} pages read from the picture" if looked else "")})


# ---------------------------------------------------------------- catalogue pages
def text_lines(page, raw):
    """The page's text as short pieces with their place: letters on one line, split where the gap is wide."""
    tp = page.get_textpage()
    lines, space = [], False
    for i in range(tp.count_chars()):
        ch = chr(raw.FPDFText_GetUnicode(tp, i))
        if not ch.strip(): space = True; continue
        l, b, r, t = tp.get_charbox(i, loose=True)
        if r <= l: continue
        size = max(t - b, 1)
        if lines:
            last = lines[-1]
            ll, lb, lr, lt = last[1]
            gap = l - last[2]
            if lb <= (b + t) / 2 <= lt and -size < gap < 1.1 * size:
                last[0] += (" " if space or gap > 0.3 * size else "") + ch
                last[1], last[2], space = (min(ll, l), min(lb, b), max(lr, r), max(lt, t)), r, False
                continue
        lines.append([ch, (l, b, r, t), r]); space = False
    return [(clean(x[0]), x[1]) for x in lines]

def joined(lines):
    """Names printed on two lines ('Textured' above 'Concrete')."""
    out = []
    for i, (a, (al, ab, ar, at)) in enumerate(lines):
        for b, (bl, bb, br, bt) in lines[i + 1:i + 4]:
            size = min(at - ab, bt - bb)
            if -0.3 * size < ab - bt < 0.8 * size and (abs(al - bl) < size or abs((al + ar) - (bl + br)) < 2 * size):
                out.append((f"{a} {b}", (min(al, bl), min(ab, bb), max(ar, br), max(at, bt))))
    return out

_reader = None
def text_reader():
    """The text reader, started once and only when needed. False when it is not installed."""
    global _reader
    if _reader is None:
        try:
            import logging
            from rapidocr import RapidOCR
            logging.disable(logging.WARNING)
            _reader = RapidOCR()
        except ImportError: _reader = False
    return _reader

def words_in_picture(page, part=None):
    """Words that are part of the picture, as [text, place on the page, how clearly it was read].
    part: read only this place on the page, much larger."""
    read = text_reader()
    if not read: return []
    import numpy as np
    w, h = page.get_size()
    l, b, r, t = part or (0, 0, w, h)
    scale = min(1600 / max(r - l, t - b), 8)
    page_picture = page.render(scale=scale, crop=(l, b, w - r, h - t)).to_pil().convert("RGB")
    # The reader overlooks a small name that is alone on a page. With other words in view it finds it, so a strip
    # of sample words is added under the page, and what it reads there is thrown away.
    tall = page_picture.height
    sheet = Image.new("RGB", (page_picture.width, tall + 240), "white")
    sheet.paste(page_picture, (0, 0))
    for y in range(3): ImageDraw.Draw(sheet).text((40, tall + 60 + 60 * y), "sample words", fill="black", font=ImageFont.load_default(size=28))
    got = read(np.array(sheet)[:, :, ::-1])
    out = []
    for corners, text, sure in zip(got.boxes if got.boxes is not None else [], got.txts or [], got.scores or []):
        if min(float(c[1]) for c in corners) >= tall: continue
        xs, ys = [l + float(c[0]) / scale for c in corners], [t - float(c[1]) / scale for c in corners]
        if clean(text): out.append((clean(text), (min(xs), min(ys), max(xs), max(ys)), float(sure)))
    return out

def read_twice(page, text, box):
    """Read one name again, close up. Two readings that differ mean it was not read for certain: a 3 taken for
    an 8 is another product."""
    w, h = page.get_size()
    e = box[3] - box[1]
    near = (max(box[0] - 2 * e, 0), max(box[1] - e, 0), min(box[2] + 2 * e, w), min(box[3] + e, h))
    again = same_name(" ".join(t for t, _, _ in words_in_picture(page, near)))
    return all(same_name(word) in again for word in text.split())

def parts_of(page, boxes, lines, w, h):
    """A page saved as one large picture: find the separate pictures in it. Whatever is not the page's own
    background colour, once the words are taken out, is a picture."""
    whole = [b for b in boxes if any(middle(box, b) for _, box in lines)]
    if not whole: return boxes
    import cv2, numpy as np
    scale = 1000 / max(w, h)
    im = np.array(page.render(scale=scale).to_pil().convert("RGB")).astype(np.int16)
    tall, wide = im.shape[:2]
    shades, many = np.unique((im // 12).reshape(-1, 3), axis=0, return_counts=True)
    near = np.abs(im - (shades[many.argmax()] * 12 + 6)).max(axis=2) <= 12
    paper = np.median(im[near], axis=0)
    ink = (np.abs(im - paper).max(axis=2) > 14).astype(np.uint8)
    place = lambda b: (int(max(b[0] * scale, 0)), int(max((h - b[3]) * scale, 0)), int(b[2] * scale) + 1, int((h - b[1]) * scale) + 1)
    for _, box in lines:
        l, t, r, b = place(box); ink[t:b, l:r] = 0
    ink = cv2.morphologyEx(ink, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))                    # hairlines and arrows
    ink = cv2.morphologyEx(ink, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))                   # a pale panel keeps its middle
    out = [b for b in boxes if b not in whole]
    for x, y, pw, ph, _ in cv2.connectedComponentsWithStats(ink)[2][1:].tolist():
        part = (x / scale, h - (y + ph) / scale, (x + pw) / scale, h - y / scale)
        # A name printed on the picture's own label strip: keep the side of it that shows the product.
        for _, box in lines:
            if not middle(box, part): continue
            edge = 0.8 * (box[3] - box[1])
            above, below = (part[0], box[3] + edge, part[2], part[3]), (part[0], part[1], part[2], box[1] - edge)
            part = max(above, below, key=lambda p: p[3] - p[1])
        pw, ph = part[2] - part[0], part[3] - part[1]
        if pw > 0.03 * w and ph > 0.02 * h and max(pw, ph) < 10 * min(pw, ph) and pw * ph < 0.7 * w * h: out.append(part)
    return out

def inside(a, b): return a[0] >= b[0] - 1 and a[1] >= b[1] - 1 and a[2] <= b[2] + 1 and a[3] <= b[3] + 1

def middle(a, b): return b[0] < (a[0] + a[2]) / 2 < b[2] and b[1] < (a[1] + a[3]) / 2 < b[3]

def pictures_on(page, raw, w, h):
    """Where the pictures on a page are, without backgrounds, logos and hairlines."""
    from ctypes import byref, c_float
    def shown(o):
        """The part of an object that its mask lets through. Designers place a large photo behind a small window."""
        l, b, r, t = o.get_bounds()
        clip = raw.FPDFPageObj_GetClipPath(o)
        for i in range(max(raw.FPDFClipPath_CountPaths(clip), 0) if clip else 0):
            xs, ys = [], []
            for j in range(max(raw.FPDFClipPath_CountPathSegments(clip, i), 0)):
                x, y = c_float(), c_float()
                if raw.FPDFPathSegment_GetPoint(raw.FPDFClipPath_GetPathSegment(clip, i, j), byref(x), byref(y)): xs.append(x.value); ys.append(y.value)
            if xs: l, b, r, t = max(l, min(xs)), max(b, min(ys)), min(r, max(xs)), min(t, max(ys))
        return l, b, r, t
    boxes = set()
    for o in page.get_objects(filter=[raw.FPDF_PAGEOBJ_IMAGE], max_depth=8):
        l, b, r, t = shown(o)
        l, b, r, t = max(l, 0), max(b, 0), min(r, w), min(t, h)
        if r - l > 0.03 * w and t - b > 0.02 * h and max(r - l, t - b) < 10 * min(r - l, t - b): boxes.add((round(l, 1), round(b, 1), round(r, 1), round(t, 1)))
    small = [x for x in sorted(boxes) if (x[2] - x[0]) * (x[3] - x[1]) < 0.7 * w * h]
    return small or sorted(boxes)

def pair(labels, boxes, lines, w, h):
    """Give each label its nearest picture, and no picture to two labels. A picture far from the name, or one
    with another name printed on it, is not its picture."""
    options = []
    for i, (_, (l, b, r, t), _, _) in enumerate(labels):
        for j, (pl, pb, pr, pt) in enumerate(boxes):
            away = math.hypot(max(pl - r, l - pr, 0), max(pb - t, b - pt, 0))
            if away > max(3 * (t - b), 0.04 * h): continue
            if any(middle(box, (pl, pb, pr, pt)) and not inside(box, (l, b, r, t)) for _, box in lines): continue
            area = (pr - pl) * (pt - pb) / (w * h)
            off = abs((l + r) / 2 - (pl + pr) / 2) * 0.15
            options.append((away + off + 0.5 * max(area - 0.15, 0) * math.hypot(w, h), i, j))       # a large photo is usually a room, not the product
    out, done_l, done_p = [], set(), set()
    for _, i, j in sorted(options):
        if i in done_l or j in done_p: continue
        done_l.add(i); done_p.add(j)
        out.append((labels[i], boxes[j]))
    return out

def crop(page, box):
    w, h = page.get_size()
    l, b, r, t = box
    scale = min(4, max(1, 900 / max(r - l, t - b)))
    e = 0.012 * min(r - l, t - b)                                         # a hair inside the edge, so no page shows
    im = page.render(scale=scale, crop=(l + e, b + e, w - r + e, h - t + e)).to_pil().convert("RGB")
    out = io.BytesIO(); im.save(out, "PNG")
    return out.getvalue()


# ---------------------------------------------------------------- matching and reporting
def fingerprint(im):
    """The same picture saved twice, at another size or quality, gives the same fingerprint."""
    g = im.convert("L").resize((17, 16), Image.BILINEAR)
    px = list(g.tobytes())
    bits = "".join("1" if px[y * 17 + x] > px[y * 17 + x + 1] else "0" for y in range(16) for x in range(16))
    return int(bits, 2), im.convert("RGB").resize((1, 1), Image.BOX).getpixel((0, 0))

def alike(a, b):
    return bin(a[0] ^ b[0]).count("1") <= 28 and max(abs(x - y) for x, y in zip(a[1], b[1])) <= 6

def saved_codes(saved):
    folder = os.path.join(saved, "pictures") if saved else ""
    return {f[:-4] for f in os.listdir(folder) if f.endswith(".jpg")} if os.path.isdir(folder) else set()

def main(items_path, source, out, saved=None):
    items, have = Items(items_path), saved_codes(saved)
    os.makedirs(out, exist_ok=True)
    def tell(**now):
        path = os.path.join(out, "progress.json")
        with open(path + ".new", "w", encoding="utf-8") as f: json.dump(now, f)
        os.replace(path + ".new", path)                                   # never half written when it is read
    reader = Reader(source, items, tell)
    reader.collect()
    P = reader.problem
    os.makedirs(os.path.join(out, "matched"), exist_ok=True); os.makedirs(os.path.join(out, "unsure"), exist_ok=True)
    chosen, unsure, spare = defaultdict(list), [], 0
    for c in reader.found:
        said = c["said"]
        got, sure, why = items.match(c["label"], c["around"])
        if said and said["code"] and said["code"] not in items.stock:
            P("fix", "service", f"Row {said['row']} gives a picture to {items.name(said['code'])}, which is a service.", "Remove the row, or correct the code.", said["list"]); continue
        if said and got and sure == "exact" and said["code"] and said["name"]:
            # The list gives a code and a name: they must mean the same item.
            by_name, name_sure, _ = items.match(said["name"])
            if by_name and name_sure == "exact" and by_name != got:
                got, sure, why = sorted(set(got + by_name)), "unsure", f"row {said['row']} has the code of {items.name(got[0])} but the name {said['name']}"
        if said and said["unknown"] and got:
            sure, why = "unsure", f"row {said['row']} has the code {said['unknown']}, which is not in the item list; the name fits this item"
        if got and c["clear"] is not None:                       # the name was read from inside a picture
            if c["clear"] < CLEAR and sure == "exact": sure, why = "unsure", f"the name inside the picture was hard to read; it looks like {c['label'][:40]}"
            elif sure == "exact": why += ", read inside the picture"
        where = c["file"] + (f", {'row' if said else 'page'} {c['page']}" if c["page"] else "")
        if not got:
            spare += 1
            P("fix", "no_item", f"This picture is named {c['label'] or 'nothing'}, which fits no item in the list.", "Rename it to the item code, or add the item to the item list.", where); continue
        try:
            im = Image.open(io.BytesIO(c["load"]()))
            im = ImageOps.exif_transpose(im)
            if im.mode in ("RGBA", "LA", "P"):
                im = im.convert("RGBA"); back = Image.new("RGBA", im.size, "white"); im = Image.alpha_composite(back, im)
            im = im.convert("RGB")
        except Exception:
            P("fix", "unreadable", "This picture is damaged and could not be opened.", "Send it again.", where, got[0] if sure == "exact" else ""); continue
        side = max(im.size)
        im.thumbnail((LONGEST, LONGEST))
        entry = {"im": im, "side": side, "print": fingerprint(im), "where": where, "file": c["file"], "page": c["page"], "why": why, "items": got, "room": c["room"]}
        if sure == "exact": chosen[got[0]].append(entry)
        else: unsure.append(entry)

    # One picture for each item. Two different ones are kept apart for a person to see.
    pictures = {}
    for code, entries in sorted(chosen.items()):
        entries.sort(key=lambda e: (e["room"], -min(e["side"], 900)))
        best = entries[0]
        # A catalogue shows one product several times. Only the same name twice on one page is worth a question there.
        others = [e for e in entries[1:] if not alike(e["print"], best["print"]) and (e["where"] == best["where"] or not (e["page"] or best["page"]))]
        if others:
            P("check", "two_pictures", f"{len(others) + 1} different pictures are named for this item. Plumb took the largest, from {best['where']}.", "Check the right one was taken. Also found: " + "; ".join(e["where"] for e in others[:4]) + ".", best["where"], code)
        if best["side"] < SMALL: P("fix", "small", f"The picture is only {best['side']} pixels wide or tall, so it will look blurry.", "Send a larger picture or a photo.", best["where"], code)
        pictures[code] = best
        best["im"].save(os.path.join(out, "matched", f"{code}.jpg"), quality=90)
    # The same picture on two items: one of them is probably wrong.
    codes_done = sorted(pictures)
    groups = []
    for code in codes_done:
        for g in groups:
            if alike(pictures[g[0]]["print"], pictures[code]["print"]): g.append(code); break
        else: groups.append([code])
    for g in [g for g in groups if len(g) > 1]:
        for code in g:
            P("check", "same_picture", "The same picture is used for " + ", ".join(items.name(o) for o in g if o != code) + ".", "Check whether they really look the same. If not, send the right picture.", pictures[code]["where"], code)
    # Unsure ones, unless the item already has a sure picture.
    ask = []
    for e in sorted(unsure, key=lambda e: -min(e["side"], 900)):
        open_items = [c for c in e["items"] if c not in pictures and c not in have]
        if not open_items: continue
        if any(a["items"] == open_items for a in ask): continue
        ask.append({**e, "items": open_items})
    for n, e in enumerate(ask, 1):
        e["im"].save(os.path.join(out, "unsure", f"{n}.jpg"), quality=90)
    waiting = {c for e in ask for c in e["items"]}

    # What is missing, with the nearest thing seen, so the owner knows what to look for.
    for f in reader.found:
        for m in CODE.findall(f["label"]): reader.printed.setdefault(code_key(m), m.upper())
    for code, row in items.stock.items():
        if code in pictures or code in waiting or code in have: continue
        near = [reader.printed[k] for k in sorted(reader.printed) for o in items.codes[code] if k != o and re.sub(r"\D", "", k) == re.sub(r"\D", "", o) and 0 < abs(len(k) - len(o)) == 1 and k[:2] == o[:2]]
        hint = f" The files show {near[0]}, which is close but not the same code." if near else ""
        if code in reader.named: hint = f" Its name is printed in {reader.named[code]}, but no separate picture could be cut out beside it."
        P("missing", "no_picture", "No picture was found for this item." + hint, "Ask the supplier for one, or take a photo in the shop.", "", code)
    # Two items with one name would share pictures by mistake.
    for name, same in items.by_name.items():
        if len(same) > 1:
            for code in sorted(same): P("check", "same_name", "Another item has this same name: " + ", ".join(sorted(same - {code})) + ".", "Check whether it is one item entered twice.", "", code)

    with open(os.path.join(out, "pictures.csv"), "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f); w.writerow(["item_code", "item_name", "category", "picture", "match", "why", "source", "page"])
        for code, row in items.stock.items():
            e = pictures.get(code)
            w.writerow([code, row["item_name"], row.get("category", ""), f"{code}.jpg" if e else "", "matched" if e else "unsure" if code in waiting else "none", e["why"] if e else "", e["file"] if e else "", (e["page"] or "") if e else ""])
    order = {"missing": 0, "check": 1, "fix": 2}
    problems = sorted(reader.problems, key=lambda p: (order[p["group"]], p["kind"], p["item_name"].lower()))
    with open(os.path.join(out, "problems.csv"), "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, ["group", "kind", "item_code", "item_name", "file", "what", "fix"]); w.writeheader(); w.writerows(problems)
    with open(os.path.join(out, "result.json"), "w", encoding="utf-8") as f:
        json.dump({
            "items": len(items.stock), "saved": len(have & set(items.stock)), "read": reader.read,
            "matched": [{"code": c, "name": items.name(c), "why": e["why"], "where": e["where"], "saved": c in have} for c, e in pictures.items()],
            "unsure": [{"id": n, "items": [{"code": c, "name": items.name(c)} for c in e["items"]], "why": e["why"], "where": e["where"]} for n, e in enumerate(ask, 1)],
            "problems": problems}, f, ensure_ascii=False)
    count = Counter(p["group"] for p in problems)
    print(f"{len(items.stock)} items in the list. {len(pictures)} have a picture, {len(ask)} pictures are unsure, {count['missing']} things are missing, {count['check']} to check, {count['fix']} to fix.")
    for r in reader.read: print(f"  {r['file'] or 'Pictures'}: {r['what']}")


COLUMNS = ["item_code", "item_name", "category", "picture", "match", "why", "source", "page"]

def save(out, saved, choices="{}"):
    choices = json.loads(choices)
    with open(os.path.join(out, "result.json"), encoding="utf-8") as f: result = json.load(f)
    with open(os.path.join(out, "pictures.csv"), encoding="utf-8", newline="") as f: rows = {r["item_code"]: r for r in csv.DictReader(f)}
    folder, have = os.path.join(saved, "pictures"), saved_codes(saved)
    os.makedirs(folder, exist_ok=True)
    listing = os.path.join(saved, "pictures.csv")
    if os.path.exists(listing):
        with open(listing, encoding="utf-8-sig", newline="") as f:
            for r in csv.DictReader(f):
                if r.get("item_code") in have or r.get("item_code") not in rows: rows[r["item_code"]] = {**{c: "" for c in COLUMNS}, **{c: r.get(c) or "" for c in COLUMNS}}
    fresh = {}
    with open(os.path.join(out, "pictures.csv"), encoding="utf-8", newline="") as f: fresh = {r["item_code"]: r for r in csv.DictReader(f)}
    wanted = [(m["code"], os.path.join(out, "matched", m["code"] + ".jpg"), None) for m in result["matched"]]
    for u in result["unsure"]:
        code = (choices.get("accept") or {}).get(str(u["id"]))
        if not code: continue
        if code not in [i["code"] for i in u["items"]]: sys.exit(f"Picture {u['id']} was not offered for item {code}.")
        wanted.append((code, os.path.join(out, "unsure", f"{u['id']}.jpg"), u))
    added = replaced = kept = 0
    for code, path, asked in wanted:
        target = os.path.join(folder, f"{code}.jpg")
        if os.path.exists(target):
            if not choices.get("replace"): kept += 1; continue
            old = os.path.join(folder, "replaced", dt.datetime.now().strftime("%Y-%m-%d-%H%M%S"))
            os.makedirs(old, exist_ok=True); shutil.move(target, os.path.join(old, f"{code}.jpg")); replaced += 1
        else: added += 1
        shutil.copyfile(path, target)
        rows[code] = {**fresh[code], "picture": f"{code}.jpg", "match": "accepted" if asked else "matched"}
        if asked: rows[code].update(why=asked["why"], source=asked["where"], page="")
    for name, r in rows.items():
        if r["match"] == "unsure" and not r["picture"]: r["match"] = "none"
    with open(listing, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, COLUMNS, extrasaction="ignore"); w.writeheader(); w.writerows(rows.values())
    shutil.copyfile(os.path.join(out, "problems.csv"), os.path.join(saved, "picture-problems.csv"))
    print(json.dumps({"added": added, "replaced": replaced, "kept": kept}))


if __name__ == "__main__":
    if sys.argv[1:2] == ["--save"] and len(sys.argv) in (4, 5): save(*sys.argv[2:])
    elif len(sys.argv) in (4, 5): main(*sys.argv[1:])
    else: sys.exit(__doc__)
