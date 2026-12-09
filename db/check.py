"""Print a short health report for one shop from the database views.

    python3 db/check.py <shop name> [database url]
"""
import os, subprocess, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from load import from_env_file

QUERIES = [
    ("Data is good to", "select data_date from plumb.v_data_date where shop = :'shop'"),
    ("Stock check", "select result, count(*) as items from plumb.v_stock_check where shop = :'shop' group by 1 order by 2 desc"),
    ("Pieces sold: by day, by week, by month, and in the roll-forward (stock items; all four should match)",
     "select (select sum(pieces) from plumb.v_sales_by_day where shop = :'shop') as by_day,"
     " (select sum(pieces) from plumb.v_sales_by_week where shop = :'shop') as by_week,"
     " (select sum(pieces) from plumb.v_sales_by_month where shop = :'shop') as by_month,"
     " (select sum(sold_qty) from plumb.stock_rollforward where shop = :'shop') as roll_forward"),
    ("Running out", "select count(*) as items from plumb.v_running_out where shop = :'shop'"),
    ("Not selling", "select count(*) as items from plumb.v_not_selling where shop = :'shop'"),
    ("Public API roles that can reach the plumb schema (should be 0)",
     "select count(*) as roles from pg_roles where rolname in ('anon', 'authenticated')"
     " and has_schema_privilege(rolname, 'plumb', 'usage')"),
    ("Audit log: entries, and the first altered entry (empty means intact). Skipped until make_reader.py has run",
     "select (select count(*) from plumb.audit_log) as entries, (select first_bad_id from plumb.verify_audit_log()) as first_altered_entry"),
    ("Row level security on every table",
     "select bool_and(relrowsecurity) as all_on from pg_class where relnamespace = 'plumb'::regnamespace and relkind = 'r'"),
]


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    url = sys.argv[2] if len(sys.argv) > 2 else os.environ.get("DATABASE_URL") or from_env_file("DATABASE_URL")
    if not url:
        sys.exit("give a database url, or put DATABASE_URL in .env.local")
    for title, sql in QUERIES:
        print(f"\n{title}", flush=True)
        subprocess.run(["psql", url, "-q", "-v", f"shop={sys.argv[1]}"], input=sql + ";\n", text=True)


if __name__ == "__main__":
    main()
