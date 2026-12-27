"""Draw a made-up picture pack for the made-up shop, to try Plumb's picture import.

    python3 demo/make_picture_pack.py            writes demo/made_up/picture_pack.zip
    python3 demo/make_picture_pack.py --check    runs the picture engine on it and compares with what should come out

The pack is what a shop's pictures look like in practice: some files named by item code, some by name, some
only explained by a list, some pasted into a sheet, some in a supplier's PDF, some in a scanned PDF where even the names are part of the picture, and mistakes in between. Every
mistake is planted, so the right answer is known. Nothing in it belongs to a real shop or supplier.
"""
import csv, io, json, os, random, subprocess, sys, tempfile, zipfile
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
PACK, ITEMS = os.path.join(HERE, "made_up", "picture_pack.zip"), os.path.join(HERE, "made_up", "items.csv")
COLOURS = {"walnut": (92, 64, 45), "mahogany": (110, 48, 36), "oak": (186, 146, 98), "grey": (140, 140, 142), "white": (232, 230, 224), "black": (44, 43, 45),
           "plain": (222, 220, 214), "premium": (205, 190, 168), "woodgrain": (160, 118, 80), "marble": (214, 212, 210), "gold": (196, 160, 82), "silver": (182, 184, 188),
           "onyx": (70, 92, 84), "sand": (208, 188, 156), "bronze": (150, 104, 70), "clear": (200, 214, 218), "round": (176, 190, 196)}


def picture(seed, colour, w=900, h=700):
    """A panel with its own grain, so no two items look the same."""
    rnd = random.Random(seed)
    im = Image.new("RGB", (w, h), COLOURS[colour]); d = ImageDraw.Draw(im)
    x = 0
    while x < w:
        step, shade = rnd.randint(w // 40, w // 9), rnd.randint(-26, 26)
        d.rectangle([x, 0, x + step, h], fill=tuple(max(0, min(255, c + shade)) for c in COLOURS[colour]))
        x += step
    for _ in range(60):
        y, shade = rnd.randint(0, h), rnd.randint(-34, 34)
        points = [(i * w // 12, y + rnd.randint(-h // 25, h // 25)) for i in range(13)]
        d.line(points, fill=tuple(max(0, min(255, c + shade)) for c in COLOURS[colour]), width=rnd.randint(1, 4))
    return im

def as_bytes(im, kind="JPEG"):
    out = io.BytesIO(); im.save(out, kind, quality=85); return out.getvalue()

def sheet(rows, pictures):
    """An item list with the pictures pasted into the rows."""
    import openpyxl
    from openpyxl.drawing.image import Image as Pasted
    wb = openpyxl.Workbook(); ws = wb.active
    ws.append(["Item code", "Name", "Picture"])
    for i, row in enumerate(rows, 2):
        ws.append(row)
        p = Pasted(io.BytesIO(as_bytes(pictures[i - 2], "PNG"))); p.width, p.height = 90, 70
        ws.add_image(p, f"C{i}"); ws.row_dimensions[i].height = 60
    out = io.BytesIO(); wb.save(out); return out.getvalue()

def catalogue(title, products):
    """A two-column supplier catalogue, written by hand so it needs no extra package."""
    objects, content, names = [], [f"BT /F1 22 Tf 50 780 Td ({title}) Tj ET"], []
    for i, (name, im) in enumerate(products):
        x, y = 50 + (i % 2) * 260, 540 - (i // 2) * 240
        content += [f"q 230 0 0 180 {x} {y} cm /P{i} Do Q", f"BT /F1 13 Tf {x + 60} {y - 20} Td ({name}) Tj ET"]
        data = as_bytes(im); names.append(f"/P{i} {6 + i} 0 R")
        objects.append(f"<< /Type /XObject /Subtype /Image /Width {im.width} /Height {im.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {len(data)} >>\nstream\n".encode() + data + b"\nendstream")
    text = "\n".join(content).encode()
    head = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /XObject << {' '.join(names)} >> >> >>".encode(),
            f"<< /Length {len(text)} >>\nstream\n".encode() + text + b"\nendstream", b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out, places = b"%PDF-1.4\n", []
    for n, o in enumerate(head + objects, 1): places.append(len(out)); out += f"{n} 0 obj\n".encode() + o + b"\nendobj\n"
    start = len(out)
    out += f"xref\n0 {len(places) + 1}\n0000000000 65535 f \n".encode() + b"".join(f"{p:010d} 00000 n \n".encode() for p in places)
    return out + f"trailer << /Size {len(places) + 1} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF".encode()


def scanned(pages):
    """A PDF whose pages are pictures, so no name in it is real text. Each page is (heading, products)."""
    out = []
    for heading, products in pages:
        page = Image.new("RGB", (1240, 1000), (236, 233, 226)); d = ImageDraw.Draw(page)
        d.text((80, 60), heading, fill=(30, 30, 30), font=ImageFont.load_default(size=46))
        for i, (name, im) in enumerate(products):
            x = 80 + i * 580
            page.paste(im.resize((500, 390)), (x, 220))
            d.text((x, 638), name, fill=(30, 30, 30), font=ImageFont.load_default(size=36))
        out.append(page)
    data = io.BytesIO(); out[0].save(data, "PDF", save_all=True, append_images=out[1:], resolution=150); return data.getvalue()


def make():
    p = {code: picture(code, colour) for code, colour in [(101, "walnut"), (102, "mahogany"), (103, "oak"), (104, "grey"), (105, "white"), (106, "black"), (107, "plain"), (108, "premium"),
         (109, "woodgrain"), (111, "gold"), (112, "black"), (113, "silver"), (114, "grey"), (115, "white"), (116, "onyx"), (117, "white"), (118, "sand"), (120, "bronze"), (121, "clear"), (122, "round"), (123, "sand")]}
    rows = [["file", "code", "name"],
            ["IMG_0107.jpg", "200107", "Ceiling board plain"], ["IMG_0108.jpg", "200108", "Ceiling board premium"],
            ["IMG_0109.jpg", "200109", "Ceiling board marble"],        # the code says woodgrain, the name says marble
            ["IMG_0111.jpg", "200123", "Adhesive 320 g"],              # this picture was never sent
            ["IMG_0999.jpg", "209999", "Garden lamp"]]                 # the shop has no such item
    listing = io.StringIO(); csv.writer(listing, lineterminator="\n").writerows(rows)
    files = {
        "by code/200101.jpg": as_bytes(p[101]), "by code/200102.jpg": as_bytes(p[102]), "by code/200103 oak panel.jpg": as_bytes(p[103]),
        "by name/Wall panel grey.jpg": as_bytes(p[104]), "by name/wall_panel_white.png": as_bytes(p[105], "PNG"),
        "by name/Wall panel blak.jpg": as_bytes(p[106]),               # a spelling slip
        "by list/picture list.csv": listing.getvalue().encode(),
        "by list/IMG_0107.jpg": as_bytes(p[107]), "by list/IMG_0108.jpg": as_bytes(p[108]), "by list/IMG_0109.jpg": as_bytes(p[109]), "by list/IMG_0999.jpg": as_bytes(picture(999, "gold")),
        "trims with pictures.xlsx": sheet([["200111", "Trim profile gold"], ["200112", "Trim profile black"], ["200113", "Trim profile silver"]],
                                          [p[111], p[112], p[113].resize((160, 124))]),                                # the silver one is tiny
        "supplier catalogue.pdf": catalogue("Marble sheet and wallboard, 2026", [("Marble sheet grey", p[114]), ("Marble sheet white", p[115]), ("Marble sheet onyx", p[116]), ("Garden stone moss", picture(998, "onyx")), ("Wallboard white", p[117]), ("Wallboard sand", p[118])]),
        # Saved with a name that says nothing, and every word in it is part of the picture. The supplier spells the mirror its own way.
        "PDF (3).pdf": scanned([("Adhesive and mirrors 2026", [("Adhesive 320 g", p[123]), ("Mirror bevel cleer", p[121])]), ("Garden range 2026", [("Garden bench teak", picture(996, "bronze"))])]),
        "mirrors/200119.jpg": as_bytes(p[118].resize((640, 498))),     # wallboard stone was sent the sand picture
        "mirrors/200120.jpg": as_bytes(p[120]), "mirrors/Mirror bevel bronze.jpg": as_bytes(picture(997, "clear")),    # two pictures, one mirror
        "mirrors/200121.jpg": as_bytes(p[121])[:900],                  # cut off half way
        "mirrors/200122.heic": b"an iPhone photo that was never converted",
    }
    with zipfile.ZipFile(PACK, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in files.items(): z.writestr(zipfile.ZipInfo(name, (2026, 12, 23, 9, 0, 0)), data)
    print(f"{PACK}: {len(files)} files, {os.path.getsize(PACK) // 1000} KB")


# What should come out. Kept beside the pack, so changing one means changing the other.
MATCHED = {"200101", "200102", "200103", "200104", "200105", "200107", "200108", "200111", "200112", "200113", "200114", "200115", "200116", "200117", "200118", "200119", "200120", "200123"}
UNSURE = {("200106",), ("200109", "200110"), ("200121",)}
PROBLEMS = {("missing", "no_picture", "200122"), ("missing", "no_picture", "200124"), ("missing", "not_sent", "200123"),
            ("check", "same_picture", "200118"), ("check", "same_picture", "200119"), ("check", "two_pictures", "200120"),
            ("fix", "small", "200113"), ("fix", "no_item", ""), ("fix", "unreadable", "200121"), ("fix", "unreadable", "")}

def check():
    with tempfile.TemporaryDirectory() as t:
        os.mkdir(f"{t}/in"); os.mkdir(f"{t}/out")
        with open(PACK, "rb") as a, open(f"{t}/in/picture_pack.zip", "wb") as b: b.write(a.read())
        run = subprocess.run([sys.executable, os.path.join(HERE, "..", "picture_engine.py"), ITEMS, f"{t}/in", f"{t}/out"], capture_output=True, text=True)
        if run.returncode: sys.exit(run.stdout + run.stderr)
        with open(f"{t}/out/result.json", encoding="utf-8") as f: got = json.load(f)
    print(run.stdout)
    right = True
    for what, want, have in [("matched", MATCHED, {m["code"] for m in got["matched"]}), ("unsure", UNSURE, {tuple(i["code"] for i in u["items"]) for u in got["unsure"]}),
                             ("problems", PROBLEMS, {(p["group"], p["kind"], p["item_code"]) for p in got["problems"]})]:
        ok = want == have; right &= ok
        print(f"{'ok  ' if ok else 'FAIL'} {what}: {len(have)} found, {len(want)} expected" + ("" if ok else f"\n     not found: {sorted(want - have)}\n     not expected: {sorted(have - want)}"))
    sys.exit(0 if right else 1)


if __name__ == "__main__":
    check() if "--check" in sys.argv else make()
