"""Check the Sellers, Buying and Prices pages, revenue by month and the suggested orders, against the shop's standard CSV files.

    python3 db/check_analytics.py <shop name> <folder of standard CSVs>

Works every figure out again in plain Python, straight from the files the engine wrote, without
using any of Plumb's views, then reads the same figures from the views and compares them. It prints
one line per page with how many rows match, and the first few that do not. Nothing is changed.

Two things can make a row differ that are not mistakes: a suggestion you accepted (it changes an
item's category or unit in Plumb but not in the files), and files that are newer than the last load.
"""
import csv, datetime as dt, io, math, os, subprocess, sys
from collections import defaultdict
from fractions import Fraction

SPACES = " \t\r\n\u00a0"


def supplier(r):
    """The supplier as the views name it: stray spaces off, blank as 'Not recorded'."""
    return (r.get("supplier") or "").strip(SPACES) or "Not recorded"

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from load import from_env_file

SHOWN = 5


def read(folder, name):
    path = os.path.join(folder, name)
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as f:
        return list(csv.DictReader(f))


def day(text):
    return dt.date.fromisoformat(text[:10])


def num(text):
    return float(text) if text not in (None, "") else 0.0


def query(url, sql, shop):
    out = subprocess.run(["psql", url, "-q", "-v", "ON_ERROR_STOP=1", "-v", f"shop={shop}"],
                         input=f"copy ({sql}) to stdout with (format csv, header true);\n", capture_output=True, text=True)
    if out.returncode:
        sys.exit(out.stderr.strip())
    return list(csv.DictReader(io.StringIO(out.stdout)))


def same(a, b):
    if a in (None, "") and b in (None, ""):
        return True
    try:
        return abs(float(a) - float(b)) < 0.001
    except (TypeError, ValueError):
        return str(a) == str(b)


def compare(page, mine, theirs, key, fields):
    """mine and theirs: {key: {field: value}}. Prints one line, then the first rows that differ."""
    bad = []
    for k in sorted(set(mine) | set(theirs)):
        a, b = mine.get(k), theirs.get(k)
        if a is None or b is None:
            bad.append(f"  {k}: {'only in Plumb' if a is None else 'missing from Plumb'}")
            continue
        diff = [f"{f} files={a[f]} plumb={b[f]}" for f in fields if not same(a[f], b[f])]
        if diff:
            bad.append(f"  {k}: " + ", ".join(diff))
    total = len(set(mine) | set(theirs))
    print(f"{page}: {total - len(bad)} of {total} rows match")
    for line in bad[:SHOWN]:
        print(line)
    if len(bad) > SHOWN:
        print(f"  ...and {len(bad) - SHOWN} more")
    return not bad


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    shop, folder = sys.argv[1], sys.argv[2]
    url = os.environ.get("DATABASE_URL") or from_env_file("DATABASE_URL")
    if not url:
        sys.exit("put DATABASE_URL in .env.local")

    items = {r["item_code"]: r for r in read(folder, "items.csv") if r["item_kind"] == "stock"}
    sales = [r for r in read(folder, "sales.csv") if r["item"] in items]
    purchases = [r for r in read(folder, "purchases.csv") if r["item"] in items]
    stock_rows = read(folder, "stock.csv")
    if not stock_rows:
        sys.exit(f"no stock.csv in {folder}: the pages need the stock list")
    stock_date = max(day(r["as_of"]) for r in stock_rows)
    in_stock = {r["item"]: num(r["quantity"]) for r in stock_rows if day(r["as_of"]) == stock_date}
    window = int(query(url, "select speed_window_days from plumb.shops where shop = :'shop'", shop)[0]["speed_window_days"])

    # The window ends on the last day with a sale entered, not after the stock date.
    sold_days = [day(r["date"]) for r in sales if day(r["date"]) <= stock_date]
    through = max(sold_days) if sold_days else stock_date
    start_this, start_before = through - dt.timedelta(days=window), through - dt.timedelta(days=2 * window)
    print(f"{shop}: stock as of {stock_date}, sales entered to {through}, window {window} days\n")

    def signed(r, back):
        return -num(r["quantity"]) if r["line_type"] == back else num(r["quantity"])

    # Top sellers
    top = defaultdict(lambda: {"sold_in_window": 0.0, "times": set(), "sold_since_start": 0.0, "times_all": set()})
    for r in sales:
        d = day(r["date"])
        if d > through:
            continue
        t = top[r["item"]]
        t["sold_since_start"] += signed(r, "return")
        if r["line_type"] == "sale":
            t["times_all"].add(r["document_no"])
        if start_this < d <= through:
            t["sold_in_window"] += signed(r, "return")
            if r["line_type"] == "sale":
                t["times"].add(r["document_no"])
    mine = {k: {"sold_in_window": v["sold_in_window"], "times_sold_in_window": len(v["times"]), "sold_since_start": v["sold_since_start"],
                "times_sold_since_start": len(v["times_all"])} for k, v in top.items() if v["sold_in_window"] > 0}
    theirs = {r["item"]: r for r in query(url, "select * from plumb.v_top_sellers where shop = :'shop' and sold_in_window > 0", shop)}
    ok = compare("Top sellers", mine, theirs, "item", ["sold_in_window", "times_sold_in_window", "sold_since_start", "times_sold_since_start"])

    # Sales by category, one row per category and unit
    cat = defaultdict(lambda: {"items": set(), "sold": set(), "now": 0.0, "before": 0.0, "times": set()})
    for code, it in items.items():
        cat[(it["category"] or "No category", it["unit"] or "no unit")]["items"].add(code)
    for r in sales:
        it, d = items[r["item"]], day(r["date"])
        c = cat[(it["category"] or "No category", it["unit"] or "no unit")]
        if start_this < d <= through:
            c["now"] += signed(r, "return")
            if signed(r, "return") > 0:
                c["sold"].add(r["item"])
            if r["line_type"] == "sale":
                c["times"].add(r["document_no"])
        elif start_before < d <= start_this:
            c["before"] += signed(r, "return")
    mine = {f"{k[0]} / {k[1]}": {"items": len(v["items"]), "items_sold_in_window": len(v["sold"]), "sold_in_window": v["now"],
            "times_sold_in_window": len(v["times"]), "sold_window_before": v["before"]} for k, v in cat.items()}
    theirs = {f"{r['category']} / {r['unit']}": r for r in query(url, "select * from plumb.v_category_sales where shop = :'shop'", shop)}
    ok &= compare("By category", mine, theirs, "category", ["items", "items_sold_in_window", "sold_in_window", "times_sold_in_window", "sold_window_before"])

    # Reorder history
    buy = defaultdict(lambda: {"docs": set(), "bought": 0.0, "dates": [], "suppliers": set(), "last": None})
    for r in purchases:
        b = buy[r["item"]]
        b["bought"] += signed(r, "return")
        if r["line_type"] == "purchase":
            b["suppliers"].add(supplier(r))
            b["docs"].add(r["document_no"])
            b["dates"].append(day(r["date"]))
            if b["last"] is None or (r["date"], r["document_no"]) > b["last"]:
                b["last"] = (r["date"], r["document_no"], supplier(r))
    mine = {}
    for k, b in buy.items():
        if not b["dates"]:
            continue                      # only returned, never bought: not on the page
        first, last, n = (min(b["dates"]), max(b["dates"]), len(b["docs"])) if b["dates"] else (None, None, 0)
        mine[k] = {"times_bought": n, "bought": b["bought"], "last_purchase": str(last) if last else "",
                   "days_since_last_purchase": (stock_date - last).days if last else "",
                   "days_between_purchases": int((last - first).days / (n - 1) + 0.5) if n > 1 else "",  # halves round up, as in Postgres
                   "suppliers": len(b["suppliers"]), "last_supplier": b["last"][2] if b["last"] else ""}
    theirs = {r["item"]: r for r in query(url, "select * from plumb.v_reorder_history where shop = :'shop'", shop)}
    ok &= compare("Reorder history", mine, theirs, "item",
                  ["times_bought", "bought", "last_purchase", "days_since_last_purchase", "days_between_purchases", "suppliers", "last_supplier"])

    # Suppliers
    sources = defaultdict(set)
    for r in purchases:
        if r["line_type"] == "purchase":
            sources[r["item"]].add(supplier(r))
    sup = defaultdict(lambda: {"docs": set(), "items": set(), "dates": []})
    for r in purchases:
        s = sup[supplier(r)]
        if r["line_type"] == "purchase":
            s["items"].add(r["item"])
            s["dates"].append(r["date"][:10])
            s["docs"].add(r["document_no"])
    mine = {k: {"purchases": len(v["docs"]), "items": len(v["items"]), "only_source_items": sum(1 for i in v["items"] if len(sources[i]) == 1),
                "first_purchase": min(v["dates"], default=""), "last_purchase": max(v["dates"], default="")} for k, v in sup.items() if v["docs"]}
    theirs = {r["supplier"]: r for r in query(url, "select * from plumb.v_suppliers where shop = :'shop'", shop)}
    ok &= compare("Suppliers", mine, theirs, "supplier", ["purchases", "items", "only_source_items", "first_purchase", "last_purchase"])

    # Price list
    mine = {k: {"selling_price": it["selling_price"], "in_stock": in_stock.get(k, "")} for k, it in items.items()}
    theirs = {r["item"]: r for r in query(url, "select * from plumb.v_price_list where shop = :'shop'", shop)}
    ok &= compare("Price list", mine, theirs, "item", ["selling_price", "in_stock"])

    # Revenue by month: the amounts on the sales lines, returns taken off. If even one line does not say
    # whether it includes PPN, Plumb must show no revenue at all, so the expected figure is empty.
    locked = any(r.get("amount_includes_ppn") not in ("yes", "no") for r in sales) or len({r.get("amount_includes_ppn") for r in sales}) > 1
    months = defaultdict(lambda: {"revenue": 0.0, "pieces": 0.0})
    for r in sales:
        m = months[r["date"][:7]]
        m["pieces"] += signed(r, "return")
        m["revenue"] += -num(r["amount"]) if r["line_type"] == "return" else num(r["amount"])
    mine = {k: {"revenue": "" if locked else v["revenue"], "pieces": v["pieces"]} for k, v in months.items()}
    theirs = {r["month"]: r for r in query(url, "select to_char(date, 'YYYY-MM') as month, sum(revenue) as revenue, sum(pieces) as pieces "
                                                "from plumb.v_sales_lines where shop = :'shop' group by 1", shop)}
    ok &= compare("Revenue by month" + (" (locked: tax basis not known for every line)" if locked else ""), mine, theirs, "month", ["revenue", "pieces"])

    # Suggested orders: what sells during the delivery and the days the order should last, minus the shelf, rounded up.
    s = {k: int(v) for k, v in query(url, "select delivery_days, order_covers_days, running_out_days, check_first_days from plumb.shops where shop = :'shop'", shop)[0].items()}
    sold, last_sold, docs, last_buy = defaultdict(Fraction), {}, defaultdict(lambda: defaultdict(Fraction)), {}
    for r in sales:
        d = day(r["date"])
        if d > through:
            continue
        if r["line_type"] == "sale" and num(r["quantity"]) > 0:
            last_sold[r["item"]] = max(last_sold.get(r["item"], d), d)
        if d > start_this:
            sold[r["item"]] += Fraction(r["quantity"]) * (-1 if r["line_type"] == "return" else 1)
            if r["line_type"] == "sale":
                docs[r["item"]][r["document_no"]] += Fraction(r["quantity"])
    for r in purchases:
        if r["line_type"] == "purchase":
            key = (r["date"][:10], r["document_no"])
            if r["item"] not in last_buy or key > last_buy[r["item"]][0]:
                last_buy[r["item"]] = [key, 0.0]
            if key == last_buy[r["item"]][0]:
                last_buy[r["item"]][1] += num(r["quantity"])
    mine = {}
    for r in stock_rows:
        k = r["item"]
        if k not in items or day(r["as_of"]) != stock_date:
            continue
        have, went, biggest = Fraction(r["quantity"]), sold[k], max(docs[k].values(), default=None)
        if went <= 0 or (through - last_sold[k]).days > s["check_first_days"]:
            advice = "check first"
        else:
            advice = "order" if math.floor(have * window / went) <= s["running_out_days"] else "enough for now"
        want = math.ceil(went * (s["delivery_days"] + s["order_covers_days"]) / window - max(have, 0)) if advice == "order" else 0
        mine[k] = {"advice": advice, "suggested_order": want if want > 0 else "", "at_least": "t" if advice == "order" and have <= 0 else "f",
                   "biggest_sale": "" if biggest is None else float(biggest), "one_sale_leads": "t" if biggest is not None and went > 0 and biggest * 2 > went else "f",
                   "last_order_quantity": last_buy[k][1] if k in last_buy else ""}
    theirs = {r["item"]: r for r in query(url, "select * from plumb.v_order_advice where shop = :'shop'", shop)}
    ok &= compare("Suggested orders", mine, theirs, "item", ["advice", "suggested_order", "at_least", "biggest_sale", "one_sale_leads", "last_order_quantity"])

    print("\nAll pages match the files." if ok else "\nSome rows differ: see above.")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
