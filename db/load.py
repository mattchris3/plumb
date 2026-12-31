"""Load one shop's standard CSV files (the engine's output folder) into Postgres.

    python3 db/load.py <shop name> <folder of standard CSVs> [database url]

Loading a shop again changes only the parts that have a file in the folder. Every other shop is left alone.
- Sales and purchases: the file replaces the days it covers, and lines from all other days stay. So one day,
  one month or a whole year can be loaded, and loading the same days again corrects them instead of adding twice.
  The days are the periods the reports name (covers.csv, from the engine), or else the first to the last line.
- Stock list and stock movements: replaced, because each one describes the shop at one moment.
- Item list: items in it are added or updated. Items it leaves out are only taken off when all five parts
  arrive together, and never while a line still points at them.
With --data-only it brings in the data and leaves the tables, views and functions as they are. That is how a server
on the web loads, with a login that may not change them (db/make_logins.py).
With --check it only reads the files and says whether they can be loaded.
Needs the psql command. Without a database url it uses DATABASE_URL from the
environment, then from .env.local in the repo folder.
"""
import csv, datetime, os, re, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))

# table -> (csv file, columns to take from the csv, in table order after shop)
TABLES = {
    "items": ("items.csv", ["item_code", "item_name", "item_kind", "category", "unit", "selling_price"]),
    "sales": ("sales.csv", ["date", "document_no", "item", "line_type", "quantity", "amount",
                            "amount_includes_ppn", "channel", "_file", "_row"]),
    "purchases": ("purchases.csv", ["date", "document_no", "item", "line_type", "quantity", "supplier", "_file", "_row"]),
    "stock": ("stock.csv", ["item", "quantity", "as_of", "count_type"]),
    "stock_rollforward": ("stock_rollforward.csv", ["item", "period_from", "period_to", "opening_qty", "purchased_qty",
                                                    "sold_qty", "adjustment_qty", "closing_qty"]),
}
# Units are read from the sales and purchase lines, so an item list that comes without them has none: keep the known ones.
KEEP_KNOWN = {"unit": "unit = coalesce(excluded.unit, plumb.items.unit)"}
RENAME = {"_file": "source_file", "_row": "source_row"}
TYPES = {c: "date" for c in ("date", "as_of", "period_from", "period_to")}
TYPES.update({c: "numeric" for c in ("selling_price", "quantity", "amount", "opening_qty", "purchased_qty",
                                     "sold_qty", "adjustment_qty", "closing_qty")})
TYPES["_row"] = "integer"


def header(path):
    with open(path, newline="", encoding="utf-8-sig") as f:
        return next(csv.reader(f), [])


def real_day(text):
    """A day that exists, written as 2026-12-31, perhaps with a time after it, and not more than a year from now. A stock list of
    the year 2126 would make every other figure old."""
    if not re.fullmatch(r"\d{4}-\d\d-\d\d([T ]\d{1,2}:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d(:?\d\d)?)?)?", text, re.ASCII):
        return False
    try:
        day = datetime.date.fromisoformat(text[:10])
    except ValueError:
        return False
    return datetime.date(1990, 1, 1) <= day <= datetime.date.today() + datetime.timedelta(days=366)


def bad_periods(folder):
    """What is wrong with the periods in covers.csv, or None. The lines of these days are replaced, so they have to be right."""
    path = os.path.join(folder, "covers.csv")
    if not os.path.exists(path):
        return None
    if any(header(path).count(c) != 1 for c in ("section", "first", "last")):
        return "covers.csv needs the columns section, first and last, each once"
    with open(path, newline="", encoding="utf-8-sig") as f:
        for n, r in enumerate(csv.DictReader(f, restval=""), 2):
            for day in (r["first"], r["last"]):
                if not real_day(day):
                    return f'covers.csv, row {n}: "{day[:40]}" is not a day Plumb can use.'
            if r["first"] > r["last"]:
                return f'covers.csv, row {n}: "{r["last"][:40]}" is not a day Plumb can use.'
    return None


def bad_value(path, wanted):
    """What is wrong with the first number or day no shop can have, or None. A database takes NaN, Infinity and the year 9999
    as they are, and after that no figure works any more."""
    with open(path, newline="", encoding="utf-8-sig") as f:
        for n, row in enumerate(csv.DictReader((line.replace("\0", "") for line in f), restval=""), 2):
            for c in wanted:
                value = (row.get(c) or "").strip()
                if not value or c not in TYPES:
                    continue
                if TYPES[c] == "date":
                    fine = real_day(row.get(c))
                else:
                    try:
                        fine = abs(float(value)) < 1e15          # false for NaN and for infinity
                    except ValueError:
                        fine = False
                if not fine:
                    return f'{os.path.basename(path)}, row {n}: "{value[:40]}" is not a {"day" if TYPES[c] == "date" else "number"} Plumb can use.'
    return None


def days_covered(folder, table):
    """The stretches of days a sales or purchases file speaks for: [(first, last)]. None of them when it has no lines and names no period."""
    path = os.path.join(folder, "covers.csv")
    if os.path.exists(path):
        with open(path, newline="", encoding="utf-8-sig") as f:
            named = [(r["first"], r["last"]) for r in csv.DictReader(f) if r["section"] == table]
        if named:
            return named
    with open(os.path.join(folder, TABLES[table][0]), newline="", encoding="utf-8-sig") as f:
        days = [r["date"][:10] for r in csv.DictReader(f) if r.get("date")]
    return [(min(days), max(days))] if days else []


def before(shop):
    """Keep a copy of what matters from the shop's data as it is now, until the load is done."""
    return [f"create temp table old_items on commit drop as select item_code, item_name from plumb.items where shop = '{shop}';",
            f"create temp table old_stock on commit drop as select item, quantity, as_of from plumb.stock "
            f"where shop = '{shop}' and as_of = (select max(as_of) from plumb.stock where shop = '{shop}');",
            f"create temp table old_facts on commit drop as select "
            f"(select count(*) from plumb.sales where shop = '{shop}') as sales, (select max(date) from plumb.sales where shop = '{shop}') as sales_to, "
            f"(select count(*) from plumb.purchases where shop = '{shop}') as purchases, (select max(date) from plumb.purchases where shop = '{shop}') as purchases_to, "
            f"(select count(*) from old_items) as items;"]


def after(shop, parts):
    """One row saying what this load changed, from the copy made before it and the data now."""
    listed = "array[" + ", ".join(f"'{p}'" for p in parts) + "]::text[]"
    now_items = f"plumb.items i where i.shop = '{shop}'"
    is_new = "not exists (select 1 from old_items o where o.item_code = i.item_code)"
    now_stock = (f"plumb.stock s join plumb.items i on i.shop = s.shop and i.item_code = s.item "
                 f"join old_stock o on o.item = s.item where s.shop = '{shop}' "
                 f"and s.as_of = (select max(as_of) from plumb.stock where shop = '{shop}') and s.quantity <> o.quantity")
    return f"""insert into plumb.learned (shop, facts) select '{shop}', jsonb_build_object(
  'parts', to_jsonb({listed}),
  'first', f.items = 0,
  'items', jsonb_build_object('before', f.items, 'after', (select count(*) from {now_items}),
    'new', (select count(*) from {now_items} and {is_new}),
    'new_names', (select coalesce(jsonb_agg(x.item_name), '[]'::jsonb) from (select i.item_name from {now_items} and {is_new} order by 1 limit 8) x),
    'gone', (select count(*) from old_items o where not exists (select 1 from {now_items} and i.item_code = o.item_code)),
    'renamed', (select count(*) from {now_items} and exists (select 1 from old_items o where o.item_code = i.item_code and o.item_name <> i.item_name))),
  'sales', jsonb_build_object('before', f.sales, 'after', (select count(*) from plumb.sales where shop = '{shop}'),
    'to_before', f.sales_to, 'to_after', (select max(date) from plumb.sales where shop = '{shop}')),
  'purchases', jsonb_build_object('before', f.purchases, 'after', (select count(*) from plumb.purchases where shop = '{shop}'),
    'to_before', f.purchases_to, 'to_after', (select max(date) from plumb.purchases where shop = '{shop}')),
  'stock', jsonb_build_object('as_of_before', (select max(as_of) from old_stock), 'as_of_after', (select max(as_of) from plumb.stock where shop = '{shop}'),
    'changed', (select count(*) from {now_stock}),
    'biggest', (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from (select s.item, i.item_name as name, i.unit, o.quantity as before, s.quantity as after
       from {now_stock} order by abs(s.quantity - o.quantity) desc, s.item limit 5) x))
) from old_facts f;"""


def sql_file(name):
    """The text of a .sql file that sits beside this script."""
    with open(os.path.join(HERE, name), encoding="utf-8") as f:
        return f.read()


def from_env_file(key):
    """Read one value from .env.local (or .env) in the repo folder."""
    for name in (".env.local", ".env"):
        path = os.path.join(HERE, "..", name)
        if os.path.exists(path):
            for line in open(path, encoding="utf-8"):
                k, _, v = line.strip().partition("=")
                if k == key and v:
                    return v.strip().strip('"').strip("'")
    return None


def main():
    data_only = "--data-only" in sys.argv
    if data_only:
        sys.argv.remove("--data-only")
    check_only = "--check" in sys.argv
    if check_only:
        sys.argv.remove("--check")
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    shop, folder = sys.argv[1], sys.argv[2]
    for name, wanted in TABLES.values():
        path = os.path.join(folder, name)
        if os.path.exists(path):
            missing = [c for c in wanted if c not in header(path)]
            if missing:
                sys.exit(f"{name} has no column {missing}")
            twice = [c for c in wanted if header(path).count(c) > 1]
            if twice:
                sys.exit(f"{name} has the column {twice} twice")
            wrong = bad_value(path, wanted)
            if wrong:
                sys.exit(wrong)
    wrong = bad_periods(folder)
    if wrong:
        sys.exit(wrong)
    if check_only:
        return
    url = sys.argv[3] if len(sys.argv) > 3 else os.environ.get("DATABASE_URL") or from_env_file("DATABASE_URL")
    if not url:
        sys.exit("give a database url, or put DATABASE_URL in .env.local")
    quoted = shop.replace("'", "''")

    lines = ["\\set ON_ERROR_STOP on", "set client_min_messages = warning;", "" if data_only else sql_file("schema.sql"), "begin;",
             f"insert into plumb.shops (shop) values ('{quoted}') on conflict do nothing;"]
    # One load of a shop at a time. Two at once would each take out the old lines and then both put the new ones in.
    lines.append(f"do $$ begin perform pg_advisory_xact_lock(hashtext('plumb load ' || '{quoted}')); end $$;")
    present = [t for t, (name, _) in TABLES.items() if os.path.exists(os.path.join(folder, name))]
    whole = len(present) == len(TABLES)           # everything arrived, so items the list no longer has can go
    lines += before(quoted)                       # what the shop held just before, to compare with afterwards
    for table in reversed(present):               # children first, items last
        if table in ("sales", "purchases"):
            for days in days_covered(folder, table):
                first, last = (d.replace("'", "''") for d in days)
                lines.append(f"delete from plumb.{table} where shop = '{quoted}' and date between '{first}'::date and '{last}'::date;")
        elif table != "items":
            lines.append(f"delete from plumb.{table} where shop = '{quoted}';")
    for table, (name, wanted) in TABLES.items():
        path = os.path.join(folder, name)
        if not os.path.exists(path):
            print(f"kept {table} as it is: no {name}", flush=True)
            continue
        cols = header(path)
        # Only names this file knows go into the script. The others come from someone's file and could hold anything, even a command for psql.
        known = {*wanted, "unit_written", "_file"}
        staged = ", ".join(f'"{c if c in known else f"other_{i}"}" text' for i, c in enumerate(cols))
        select = ", ".join(f"nullif(\"{c}\", '')::{TYPES.get(c, 'text')}" for c in wanted)
        target = ", ".join(RENAME.get(c, c) for c in wanted)
        lines += [f"create temp table stage_{table} ({staged}) on commit drop;",
                  "\\copy stage_%s from '%s' with (format csv, header true)" % (table, os.path.abspath(path).replace("'", "''")),
                  f"insert into plumb.{table} (shop, {target}) "
                  f"select '{quoted}', {select} from stage_{table}"
                  + (";" if table != "items" else
                     " on conflict (shop, item_code) do update set " + ", ".join(KEEP_KNOWN.get(c, f"{c} = excluded.{c}") for c in wanted if c != "item_code") + ";"),
                  # the load history: which file, when the engine wrote it, how many rows it put in
                  f"insert into plumb.loads (shop, section, file, file_made_at, rows) "
                  f"select '{quoted}', '{table}', '{name}', to_timestamp({os.path.getmtime(path)}), count(*) from stage_{table};"]
        if "unit_written" in cols and not whole:
            # the item list came earlier, without the lines its units are read from: fill in the ones still unknown
            lines.append(f"update plumb.items i set unit = u.unit from (select item, mode() within group (order by lower(unit_written)) as unit "
                         f"from stage_{table} where unit_written <> '' group by item) u where i.shop = '{quoted}' and i.item_code = u.item and i.unit is null;")
        if "_file" in cols:
            # one row per file of the shop's own, so every file keeps the dates it was loaded on
            lines.append(f"insert into plumb.file_loads (shop, section, source_file, rows) "
                         f"select '{quoted}', '{table}', coalesce(nullif(\"_file\", ''), 'not recorded'), count(*) from stage_{table} group by 3;")
    if whole:
        used = "".join(f" and not exists (select 1 from plumb.{t} x where x.shop = i.shop and x.item = i.item_code)" for t in TABLES if t != "items")
        lines.append(f"delete from plumb.items i where i.shop = '{quoted}' and not exists (select 1 from stage_items s where s.item_code = i.item_code){used};")
    lines += [after(quoted, present), "commit;", "\\echo the new data is in"]
    if not data_only:
        lines += [sql_file("assistant.sql"), sql_file("web.sql"), sql_file("views.sql"),
              "do $$ begin perform plumb.forget_old_words(); end $$;"]   # both safe to run again, so a load always brings the database up to the code
    for table in TABLES:
        lines.append(f"select '{table}' as loaded, count(*) from plumb.{table} where shop = '{quoted}';")

    with tempfile.NamedTemporaryFile("w", suffix=".sql", delete=False) as f:
        f.write("\n".join(lines) + "\n")
    try:
        sys.exit(subprocess.call(["psql", url, "-q", "-A", "-t", "-f", f.name]))
    finally:
        os.unlink(f.name)


if __name__ == "__main__":
    main()
