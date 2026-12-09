"""Load one shop's standard CSV files (the engine's output folder) into Postgres.

    python3 db/load.py <shop name> <folder of standard CSVs> [database url]

Loading a shop again replaces that shop's rows and leaves every other shop alone.
Needs the psql command. Without a database url it uses DATABASE_URL from the
environment, then from .env.local in the repo folder.
"""
import os, subprocess, sys, tempfile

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
RENAME = {"_file": "source_file", "_row": "source_row"}
TYPES = {c: "date" for c in ("date", "as_of", "period_from", "period_to")}
TYPES.update({c: "numeric" for c in ("selling_price", "quantity", "amount", "opening_qty", "purchased_qty",
                                     "sold_qty", "adjustment_qty", "closing_qty")})
TYPES["_row"] = "integer"


def header(path):
    with open(path, encoding="utf-8") as f:
        return f.readline().strip().split(",")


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
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    shop, folder = sys.argv[1], sys.argv[2]
    url = sys.argv[3] if len(sys.argv) > 3 else os.environ.get("DATABASE_URL") or from_env_file("DATABASE_URL")
    if not url:
        sys.exit("give a database url, or put DATABASE_URL in .env.local")
    quoted = shop.replace("'", "''")

    lines = ["\\set ON_ERROR_STOP on", "set client_min_messages = warning;", sql_file("schema.sql"), "begin;",
             f"insert into plumb.shops (shop) values ('{quoted}') on conflict do nothing;"]
    for table in reversed(list(TABLES)):          # children first, items last
        lines.append(f"delete from plumb.{table} where shop = '{quoted}';")
    for table, (name, wanted) in TABLES.items():
        path = os.path.join(folder, name)
        if not os.path.exists(path):
            print(f"skipped {table}: no {name}")
            continue
        cols = header(path)
        missing = [c for c in wanted if c not in cols]
        if missing:
            sys.exit(f"{name} has no column {missing}")
        staged = ", ".join(f'"{c}" text' for c in cols)
        select = ", ".join(f"nullif(\"{c}\", '')::{TYPES.get(c, 'text')}" for c in wanted)
        target = ", ".join(RENAME.get(c, c) for c in wanted)
        lines += [f"create temp table stage_{table} ({staged}) on commit drop;",
                  "\\copy stage_%s from '%s' with (format csv, header true)" % (table, os.path.abspath(path).replace("'", "''")),
                  f"insert into plumb.{table} (shop, {target}) "
                  f"select '{quoted}', {select} from stage_{table};"]
    lines += ["commit;", sql_file("views.sql")]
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
