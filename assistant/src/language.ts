// Which language a text is in, judged by its small everyday words. Item names, units and figures say nothing
// about it: "DK 200 WHITE DOFF 31 lbr" can stand in either language. evals/run.py has its own copy, so that
// the tests do not share a mistake made here.
export type Language = "en" | "id";

const WORDS: Record<Language, Set<string>> = {
  en: new Set(("the is are was were do does did of and in to for from with not no have has had my your you i me we our it its this that these those there they " +
    "what which who where when why how much many should could can will would show tell give list all any about than before after last first most more less only one ones " +
    "sold sell selling sells buy bought order item items supplier week month year today left out").split(" ")),
  id: new Set(("yang dan di ke dari untuk dengan pada ini itu ada adalah tidak belum sudah bisa akan saya anda kami kita apa apakah siapa kapan mana berapa bagaimana kenapa mengapa " +
    "tolong tampilkan semua saja juga lagi atau paling lebih kurang sekitar per minggu bulan tahun hari barang laku terjual terlaris penjualan pembelian omzet pemasok pesan pesanan " +
    "stoknya habis sisa harga terakhir pertama masih harus perlu kali banyak dibeli dijual").split(" ")),
};

/** How many everyday words of each language a text holds. */
const count = (text: string) => {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  return { en: words.filter((w) => WORDS.en.has(w)).length, id: words.filter((w) => WORDS.id.has(w)).length };
};

/** The language of a question, or null when it does not show one, such as an item name on its own. */
export function languageOf(text: string): Language | null {
  const n = count(text);
  return n.en > n.id ? "en" : n.id > n.en ? "id" : null;
}

/** Is an answer clearly in the other language? Only a plain case counts, because names can hold words of either. */
export function inOtherLanguage(text: string, wanted: Language): boolean {
  const n = count(text), other = wanted === "en" ? "id" : "en";
  return n[other] >= 3 && n[other] > 2 * n[wanted];
}
