"""Write made-up data for a shop that does not exist, in Plumb's standard shape.

    python3 demo/make_demo_data.py

Every name and number is invented. The same seed gives the same files each time.
Built in on purpose: three items written off by hand, one item whose books do not add up,
several items that stopped selling, one service that is not stock, and three slips in the item list
for Plumb's suggestions to find: a category typed two ways, a name with stray spaces, and a ceiling
board filed under wall panels.
"""
import csv, datetime as dt, os, random

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "made_up")
SHOP, AS_OF, START, LAST_SALE = "toko contoh", dt.date(2026, 12, 5), dt.date(2026, 1, 1), dt.date(2026, 11, 28)
rnd = random.Random(7)

KINDS = [("Wall panel", "pcs", ["walnut", "mahogany", "oak", "grey", "white", "black"], 185000),
         ("Ceiling board", "pcs", ["plain", "premium", "woodgrain", "marble"], 98000),
         ("Trim profile", "roll", ["gold", "black", "silver"], 52000),
         ("Marble sheet", "pcs", ["grey", "white", "onyx"], 240000),
         ("Wallboard", "pcs", ["white", "sand", "stone"], 165000),
         ("Mirror", "pcs", ["bevel bronze", "bevel clear", "round"], 310000),
         ("Adhesive", "tube", ["320 g", "600 g"], 85000)]


def write(name, cols, rows):
    with open(os.path.join(OUT, name), "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(cols)
        w.writerows(rows)


def main():
    os.makedirs(OUT, exist_ok=True)
    items, code = [], 200100
    for cat, unit, variants, price in KINDS:
        for v in variants:
            code += 1
            items.append([str(code), f"{cat} {v}", "stock", cat, unit, price + rnd.randrange(0, 9) * 2500])
    items.append(["200900", "Fitting service", "service", "Service", "job", 150000])

    days = (LAST_SALE - START).days
    sales, purchases, stock, roll = [], [], [], []
    stopped = set(rnd.sample([i[0] for i in items[:-1]], 5))      # stopped selling in the first half of the year
    written_off = dict(zip(rnd.sample([i[0] for i in items[:-1] if i[0] not in stopped], 3), (40, 12, 3)))
    broken = next(i[0] for i in items[:-1] if i[0] not in stopped and i[0] not in written_off)
    counters = {}

    def doc(prefix, day):
        key = (prefix, day.year, day.month)
        counters[key] = counters.get(key, 0) + 1
        return f"{prefix}.{day.year}.{day.month:02d}.{counters[key]:05d}"

    for code, name, kind, cat, unit, price in items:
        if kind == "service":
            for _ in range(20):
                day = START + dt.timedelta(days=rnd.randrange(days + 1))
                sales.append([day.isoformat(), doc("SI", day), code, "sale", 1, price, "unknown", "store", "made_up", 0])
            continue
        weekly = rnd.choice([0.5, 1, 2, 4, 8, 15, 30])
        opening = rnd.randrange(0, 60)
        sold = bought = 0
        last = rnd.randrange(40, 150) if code in stopped else days
        n_lines = int(weekly * last / 7 / 2) + 1
        for _ in range(n_lines):
            day = START + dt.timedelta(days=rnd.randrange(last + 1))
            qty = rnd.randrange(1, 5)
            sales.append([day.isoformat(), doc("SI", day), code, "sale", qty, qty * price, "unknown", "store", "made_up", 0])
            sold += qty
        if rnd.random() < 0.15 and sold > 2:
            day = START + dt.timedelta(days=rnd.randrange(last + 1))
            sales.append([day.isoformat(), doc("SR", day), code, "return", 1, price, "unknown", "store", "made_up", 0])
            sold -= 1
        adj = -written_off.get(code, 0)
        need = max(0, sold - adj - opening) + rnd.randrange(5, 80)
        for part in range(rnd.randrange(1, 4)):
            day = START + dt.timedelta(days=rnd.randrange(0, 60) + part * 90)
            qty = need // 3 + 1 + rnd.randrange(0, 20)
            purchases.append([day.isoformat(), doc("PI", day), code, "purchase", qty, rnd.choice(["Supplier A", "Supplier B", "Supplier C"]), "made_up", 0])
            bought += qty
        closing = opening + bought - sold + adj
        if closing < 0:                                   # never show negative stock: buy enough to cover
            purchases.append([START.isoformat(), doc("PI", START), code, "purchase", -closing + 5, "Supplier A", "made_up", 0])
            bought += -closing + 5
            closing = 5
        roll.append([code, START.isoformat(), AS_OF.isoformat(), opening, bought, sold, adj, closing])
        on_list = closing - 7 if code == broken else closing    # the one item whose books do not add up
        stock.append([code, max(on_list, 0), AS_OF.isoformat(), "system"])

    # Slips of the kind a real item list has. Applied last, so the sales and stock above do not change.
    for row in items:
        if row[0] == "200103": row[3] = "WALL PANEL"            # same category, typed differently
        if row[0] == "200112": row[1] = "Trim profile  black "  # stray spaces
        if row[0] == "200108": row[3] = "Wall panel"            # a ceiling board filed under wall panels

    sales.sort(); purchases.sort()
    write("items.csv", ["item_code", "item_name", "item_kind", "category", "unit", "selling_price"], items)
    write("sales.csv", ["date", "document_no", "item", "line_type", "quantity", "amount", "amount_includes_ppn", "channel", "_file", "_row"], sales)
    write("purchases.csv", ["date", "document_no", "item", "line_type", "quantity", "supplier", "_file", "_row"], purchases)
    write("stock.csv", ["item", "quantity", "as_of", "count_type"], stock)
    write("stock_rollforward.csv", ["item", "period_from", "period_to", "opening_qty", "purchased_qty", "sold_qty", "adjustment_qty", "closing_qty"], roll)
    print(f"{len(items)} items, {len(sales)} sales lines, {len(purchases)} purchase lines written to {OUT}")


if __name__ == "__main__":
    main()
