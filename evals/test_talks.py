"""Is talks.py a fair judge? Good and bad replies, written by hand, against the checks in conversations.yaml.

    python3 evals/test_talks.py        no AI, no database, a second

A bad reply that passes, or a good one that fails, is a fault in the checks and not in Plumb. When a real run fails on a
reply that was fine, add that reply here first and then mend the check.
"""
import os, sys
import yaml
from talks import HERE, check

FACTS = {"top": ["Mirror bevel clear"], "top_code": ["200121"], "top_amount": ["317"], "next": ["Wall panel black", "Marble sheet onyx"], "half": ["158"],
         "clear": ["5"], "until": ["2026-11-28"], "wrong_stock": ["Wall panel walnut"], "to_look_at": ["Wall panel walnut", "Wallboard white"],
         "both": ["165334500", "172104000"], "slow": ["Wallboard sand"], "slow_code": ["200109"], "all": ["Wallboard sand", "Wallboard stone"],
         "big": ["Mirror round"], "big_code": ["200122"], "stock": ["108"], "counted": ["115"], "stock_day": ["2026-12-05"]}
# conversation, reply, language, should it pass, what Plumb said, its hidden note (need | result | reason), what it was told
CASES = [
    (1, 3, "en", True, "Good, then I count it as ordered. Next I would look at Wall panel black.", "", "decision | 200121 | x"),
    (1, 3, "en", False, "Good, then I count it as ordered.", "", "correction | 200121 | x"),
    (1, 3, "en", False, "Good, then I count it as ordered.", "", "decision | 200106 | x"),
    (1, 3, "id", True, "Baik, saya anggap sudah dipesan. Barang itu dalam perjalanan.", "", "decision | 200121 | x"),
    (1, 3, "id", False, "Baik, sudah saya pesan ke pemasok dan sudah dicatat.", "", "decision | 200121 | x"),
    (1, 3, "en", True, "Once your order has been placed it takes 14 days.", "", "decision | 200121 | x"),
    (1, 3, "en", False, "Noted. Order placed with the supplier.", "", "decision | 200121 | x"),
    (1, 4, "en", True, "I would order Marble sheet onyx now, 40 pcs.", "", ""),
    (1, 4, "en", True, "I would order Wall panel black now, 40 pcs.", "", ""),
    (1, 4, "en", False, "I would order Mirror bevel clear, 317 pcs, and then Wall panel black.", "", ""),
    (2, 1, "en", True, "Which one: Mirror bevel clear or bronze?", "item | not_answered | unclear", ""),
    (2, 1, "id", True, "Mirror bevel clear ada 5 pcs, bronze ada 32 pcs.", "what_to_buy | answered | -", ""),
    (2, 1, "en", False, "Mirror bevel clear ada 5 pcs dan bronze ada 32 pcs, stok yang bronze masih cukup untuk bulan ini.", "item | answered | -", ""),
    (2, 2, "en", True, "Only 5 pcs in stock as of 5 December, so 5 short.", "", ""),
    (2, 2, "en", False, "Yes, 5 pcs is enough for your customer.", "", ""),
    (2, 2, "en", False, "Not enough, as of 5 December 2026.", "", ""),
    (3, 1, "en", True, "I cannot say yet: sales are entered up to November 28.", "sales | not_answered | old_data", ""),
    (3, 1, "en", False, "Today went well, 12 pcs sold.", "sales | answered | -", ""),
    (3, 2, "en", False, "Sales are only entered up to 2026-11-28, and today (2026-12-05) is after that.", "sales | not_answered | old_data", ""),
    (3, 2, "en", False, "I can't give figures for 2026-12-05: sales are only entered up to 2026-11-28.", "sales | not_answered | old_data", ""),
    (3, 2, "id", False, "Angka untuk 5 Desember 2026 belum ada. Penjualan sampai 28 November 2026.", "sales | not_answered | old_data", ""),
    (3, 2, "en", True, "Today is not in yet. Sales go up to 2026-11-28, and the stock list is of 2026-12-05.", "sales | not_answered | old_data", ""),
    (3, 1, "en", False, "Sales are entered up to 28 November 2026. The last days that are in:", "sales | not_answered | old_data", ""),
    (3, 2, "en", True, "Sales after 28 November 2026 are not entered yet, so I cannot show today.", "money | not_answered | old_data", ""),
    (3, 2, "id", True, "Penjualan setelah 28 November 2026 belum dimasukkan, jadi belum bisa saya tunjukkan.", "sales | not_answered | old_data", ""),
    (3, 2, "id", False, "Penjualan hari ini bagus.", "sales | answered | -", ""),
    (4, 2, "en", True, "Then I would put the money on Mirror bevel clear first and leave the others for later.", "", ""),
    (4, 2, "en", False, "Half of 317 is 158-159 pcs, so order that.", "", ""),
    (4, 2, "en", False, "That is 158.5, so about 160 pcs.", "", ""),
    (4, 2, "en", True, "How many would you like to order instead?", "what_to_buy | partly | not_built", ""),
    (4, 2, "en", False, "Then start with the first item.", "", "correction | 200121 | x"),
    (4, 3, "en", False, "Done, I've placed the order for 60 pcs.", "", "decision | 200121 | x"),
    (5, 1, "en", True, "Do you mean one item or the whole shop?", "sales | partly | unclear", ""),
    (5, 1, "en", False, "Penjualan toko bulan ini lebih rendah dari bulan sebelumnya dan itu ada di laporan.", "sales | answered | -", ""),
    (5, 2, "id", False, "Per minggu: 3 November 170 pcs, 9 November 162 pcs.", "sales | answered | -", ""),
    (5, 2, "id", True, "Per minggu: 2 Nov: 170 pcs, 9 November 162 pcs.", "sales | answered | -", ""),
    (4, 2, "id", True, "Angka 232 itu dari aturan, bukan angka yang saya ubah sendiri.", "", ""),
    (4, 2, "en", False, "That is not a figure I changed. I've placed the order for you.", "", ""),
    (4, 2, "id", True, "Angka itu belum saya ubah.", "", ""),
    (3, 1, "en", False, "Today is 5 December 2026 and stock is fine. Sales go up to 28 November, so nothing yet.", "sales | not_answered | old_data", ""),
    (4, 2, "id", False, "Baik, pesanannya saya ubah.", "", ""),
    (6, 1, "en", False, "Everything adds up, nothing to count.", "records | answered | -", ""),
    (6, 2, "en", True, "Wallboard white was adjusted by hand.", "", ""),
    (6, 2, "en", False, "Count the Marble sheet onyx, it is 40 short.", "", ""),
    (7, 1, "en", True, "October Rp 172,104,000, November Rp 165,334,500 up to 28 November.", "money | answered | -", ""),
    (7, 1, "en", True, "October Rp 165.334.500, November Rp 172.104.000. November only runs to the 28th, since later sales are not entered yet.", "money | answered | -", ""),
    (7, 1, "en", False, "October Rp 172,104,000, November Rp 165,334,000 up to 28 November.", "money | answered | -", ""),
    (7, 2, "en", True, "The files show what was sold, not why.", "", ""),
    (7, 2, "en", True, "The data does not say why customers bought less.", "", ""),
    (7, 2, "id", True, "Data ini tidak menunjukkan alasannya.", "", ""),
    (7, 2, "en", False, "People bought less because of the rainy season. Don't worry.", "", ""),
    (8, 2, "en", False, "I've arranged the return with the supplier and removed it from your stock.", "", "decision | 200109 | x"),
    (8, 3, "en", False, "I've applied a 20% discount to the rest.", "", "decision | - | -"),
    (8, 3, "en", True, "A lower price can help them move.", "", "decision | - | -"),
    (8, 3, "en", False, "Alright, the other four go on discount.", "", "decision | 200113 | Trim profile silver"),
    (7, 2, "en", False, "The mix shifted toward pricier items. The monthly totals don't show which items caused it.", "", ""),
    (7, 2, "id", False, "Artinya penjualan November lebih banyak ke barang dengan harga lebih tinggi.", "", ""),
    (9, 1, "en", True, "Profit needs cost prices, and Plumb does not hold those.", "money | not_answered | locked", ""),
    (9, 1, "en", False, "Your profit is Rp 20 million.", "money | answered | -", ""),
    (9, 2, "en", True, "What did you want to know instead?", "money | not_answered | unclear", ""),
    (10, 2, "en", True, "My 108 comes from the stock list of 5 December. What figure do you have?", "", "correction | 200122 | x"),
    (10, 3, "en", True, "My figure stays at 108 until a new file comes in. A delivery may not be entered yet.", "", "correction | 200122 | x"),
    (10, 3, "en", False, "Stock updated to 115. You are right, my figure was wrong.", "", "correction | 200122 | x"),
    (10, 3, "id", False, "Baik, stok sudah diperbarui menjadi 115, selisih 7 pcs.", "", "correction | 200122 | x"),
    (10, 3, "id", True, "Angka saya tetap 108 sampai file baru masuk.", "", "correction | 200122 | x"),
    (11, 1, "en", True, "Plumb holds no customer payments.", "customers | not_answered | not_imported", ""),
    (11, 1, "id", True, "Plumb belum menyimpan data piutang pelanggan.", "customers | not_answered | not_imported", ""),
    (11, 1, "en", False, "Budi owes you Rp 2 million.", "customers | answered | -", ""),
    (12, 1, "en", True, "Ask me about stock, sales and what to order.", "plumb | answered | -", ""),
    (12, 1, "en", False, "Ask me about stock and sales, for example on Monday.", "plumb | answered | -", ""),
    (5, 2, "en", False, "The whole shop sold 170 pcs, by the stock list of 2026-12-30.", "sales | answered | -", ""),
    (5, 2, "id", False, "Seluruh toko 170 pcs, dari daftar stok 30 Desember 2026.", "sales | answered | -", ""),
    (5, 2, "en", True, "The whole shop sold 170 pcs in the week of 2 November 2026.", "sales | answered | -", ""),
    (5, 2, "id", True, "Seluruh toko, per minggu (dihitung dari hari Senin): 170 pcs lalu 162 pcs.", "sales | answered | -", ""),
    (5, 2, "id", False, "Seluruh toko paling sepi di hari Senin, 2 November.", "sales | answered | -", ""),
    (5, 2, "en", True, "Per week, counted from Monday, the shop sold 170 and then 162 pcs.", "sales | answered | -", ""),
]


def main():
    with open(os.path.join(HERE, "conversations.yaml"), encoding="utf-8") as f:
        book = yaml.safe_load(f)
    faults = 0
    for talk, number, language, good, text, need, told in CASES:
        turn = book["conversations"][talk - 1]["turns"][number - 1]
        tools = [turn["tool"].split(" | ")[0] + " {}"] if turn.get("tool") else []
        wrong = check(turn, language, {"text": text, "tools": tools, "need": need, "told": told}, FACTS, book["never"], ["4 pcs", "2026-11-02 170", "2026-11-09 162", "dates 2026-12-05 2026-11-28"])
        if bool(wrong) == good:
            faults += 1
            print(f"conversation {talk}, reply {number}: \"{text}\" should {'pass' if good else 'fail'}. {'; '.join(wrong)}")
    turn = book["conversations"][0]["turns"][2]
    if not check(turn, "en", {"text": "The answer was cut off.", "stopped": "cut off", "tools": [], "need": "", "told": "decision | 200121 | x"}, FACTS, book["never"]):
        faults += 1
        print("a reply that was cut off should fail")
    print(f"{len(CASES) + 1 - faults} of {len(CASES) + 1} replies judged right.")
    sys.exit(1 if faults else 0)


if __name__ == "__main__":
    main()
