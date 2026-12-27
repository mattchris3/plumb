"""Show or change how one shop's figures are worked out.

    python3 db/settings.py <shop name>                         show the settings
    python3 db/settings.py <shop name> delivery_days=30 running_out_days=45     change one or more
    python3 db/settings.py <shop name> prices_include_ppn=yes                   what the owner said about the price list

speed_window_days   how many days back Plumb looks to judge how fast an item sells
delivery_days       how long a reorder takes to arrive; an item with fewer days of stock
                    than this runs out before a reorder placed today could land
running_out_days    the warning line: an item is listed at or below this many days of stock;
                    set it to the delivery time plus a safety margin
check_first_days    an item with no sale for longer than this is marked "check first",
                    so the owner finds out why before reordering
order_covers_days   how many days an order should last after it arrives; a suggested order is what the
                    item sells during the delivery and these days, minus what is on the shelf
prices_include_ppn  yes, no or unknown: whether the selling prices in the item list include PPN.
                    Only the owner can say. While unknown, the price list says so.
"""
import os, subprocess, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from load import from_env_file

ALLOWED = ("speed_window_days", "running_out_days", "delivery_days", "check_first_days", "order_covers_days")


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    shop = sys.argv[1]
    url = os.environ.get("DATABASE_URL") or from_env_file("DATABASE_URL")
    if not url:
        sys.exit("put DATABASE_URL in .env.local")
    sql = ""
    for pair in sys.argv[2:]:
        key, _, value = pair.partition("=")
        if key == "prices_include_ppn" and value in ("yes", "no", "unknown"):
            sql += f"update plumb.shops set prices_include_ppn = '{value}' where shop = :'shop';\n"
            continue
        if key not in ALLOWED or not value.isdigit() or not 1 <= int(value) <= 730:
            sys.exit(f"cannot set {pair}: use one of {ALLOWED} with a whole number of days from 1 to 730")
        sql += f"update plumb.shops set {key} = {int(value)} where shop = :'shop';\n"
    sql += "select shop, speed_window_days, delivery_days, running_out_days, check_first_days, order_covers_days, prices_include_ppn from plumb.shops where shop = :'shop';\n"
    subprocess.run(["psql", url, "-q", "-v", f"shop={shop}"], input=sql, text=True)


if __name__ == "__main__":
    main()
