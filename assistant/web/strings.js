// Every word the interface shows, in one place, so another language can be added without touching the screens.
// This is the English. strings.id.js holds the same in Bahasa Indonesia, and S is the one the person chose.
import { ID, WORDS, say as inIndonesian } from "./strings.id.js";

export const EN = {
  product: "Plumb",
  dash: { title: "Sales" },
  overview: {
    labels: { "running-out": "Most sales at risk", "selling-more": "Biggest rise", "selling-less": "Biggest fall", "not-selling": "Most stock with no sales",
              top: "Sold most often", categories: "Busiest category" },
    none: { "running-out": "Nothing is inside the warning line.", "selling-more": "No item sold more than the period before.", "selling-less": "No item sold less than the period before.",
            "not-selling": "Every item in stock has sold recently.", top: "No sales in this period.", categories: "No sales in this period." },
    daysLeft: (d, status) => `${d ?? 0} days of stock left · ${status}`, fromTo: (a, b) => `${a} before, ${b} now`, lastSale: (d) => `last sold ${d}`,
    times: (n) => `${n} times`, sold: (q) => `${q} sold this period`, seeAll: (n) => `See all ${n}`,
  },
  doors: { ask: "Ask Plumb", analytics: "Analytics", data: "Data", imports: "Imports", settings: "Settings" },
  groups: { ask: "Assistant", analytics: "Analytics", data: "Data", imports: "Imports", settings: "Settings" },
  top: {
    sub: (shop, sales) => `${shop} · Sales entered up to ${sales}`,
    stock: (d) => `Stock as of ${d}`,
    assistant: "Ask Plumb", sections: "Sections",
    account: "Account",
    noSignIn: "No sign-in yet. Who is asking is set when the server starts.",
    roles: { owner: "owner", staff: "staff" },
  },
  freshness: (o) => `Stock as of ${o.stock}. Sales entered up to ${o.sales}.`,
  failed: "Plumb could not load this. Check that the server is running, then reload the page.",

  ask: {
    next: "Ask next",
    view: {
      names: { items: "Items", running_out: "Running out", not_selling: "Not selling", selling_more: "Selling more", selling_less: "Selling less", top_sellers: "Top sellers", prices: "Prices" },
      title: (name, q) => q ? `${name}: ${q}` : name,
      count: (shown, total) => shown < total ? `First ${shown} of ${total}` : `${total} ${total === 1 ? "row" : "rows"}`,
      open: "Open the full list", save: "Save picture", saved: "Saved", now: "Shown as the list is now, which may differ from when this was answered.",
    },
    title: "Ask Plumb",
    hello: "Ask about your stock or sales. Every figure comes from your own data, and each answer is checked against it.",
    close: "Close",
    placeholder: "Ask about your stock or sales",
    button: "Ask",
    working: "Working it out from your data",
    answeredOn: (when) => `Answered ${when}, from the data Plumb held then.`,
    keep: "Save as session", kept: "Saved in Sessions", notKept: "Not saved, try again",
    newChat: "New chat", copy: "Copy", copied: "Copied",
    hint: "Enter to send, Shift and Enter for a new line. Plumb reads your data and never changes it.",
    welcome: (name) => name ? `Welcome back, ${name}` : "Welcome back",
    // The suggestions, on Ask Plumb and on their own page. ask: the question a box asks. head and detail: the list's
    // size and its first row in words. why: what it means for the shop. more: other questions worth asking about it.
    briefing: {
      name: "To look out for today",
      title: (stock, sales) => `To look out for today, with stock as of ${stock} and sales up to ${sales}`,
      seeAll: (n) => `See all ${n} suggestions`,
      to_order: { ask: "What should I order first, and how many?", head: (n) => n === 1 ? "1 item to order" : `${n} items to order`,
        detail: (r, qty) => `${r.item_name} is the most pressing: ${Number(r.in_stock) <= 0 ? "already out of stock" : `${qty(r.in_stock, r.unit)} left`}, selling ${r.selling_speed}.`,
        why: (o) => `A delivery takes about ${o.delivery_days} days, and these run out within ${o.running_out_days} days at the speed they sell now. Suggested order covers the delivery and the time after it, minus what is in stock. Orders already on their way are not counted, because Plumb only sees goods received.`,
        more: (r) => [`How many ${r.item_name} should I order?`, "Which items are out of stock?"] },
      check_first: { ask: "Which running-out items should I check before ordering?", head: (n) => n === 1 ? "1 item to check before you order it" : `${n} items to check before you order them`,
        detail: (r, qty, day) => `${r.item_name} is ${Number(r.in_stock) <= 0 ? "out of stock" : "low in stock"}, but was last sold ${day(r.last_sale)}.`,
        why: (o) => `These are low in stock but have not sold for more than ${o.check_first_days} days, so ordering more may be a mistake. Find out why they stopped before you buy.`,
        more: (r) => [`When did I last sell ${r.item_name}?`, "What should I order first, and how many?"] },
      not_adding_up: { ask: "Does my stock add up?", head: (n) => n === 1 ? "1 item does not add up" : `${n} items do not add up`,
        detail: (r, qty) => r.expected === null || r.in_stock === null ? `${r.item_name} is the first to look at.`
          : `${r.item_name}: your records say ${qty(r.expected, r.unit)}, the stock list says ${qty(r.in_stock, r.unit)}.`,
        why: () => "Opening stock plus purchases, minus sales, plus adjustments should equal the stock list. When it does not, something was left out or counted wrong. Count the shelf first, then look for a missing document.",
        more: (r) => [`Why does ${r.item_name} not add up?`, "Which items were adjusted by hand?"] },
      selling_less: { ask: "What is selling less than before?", head: (n, days) => `${n === 1 ? "1 item is" : `${n} items are`} selling less than in the ${days} days before`,
        detail: (r, qty) => `${r.item_name} fell the most: ${qty(r.sold_window_before, r.unit)} before, ${qty(r.sold_this_window, r.unit)} now.`,
        why: (o) => `The latest ${o.speed_window_days} days against the ${o.speed_window_days} days before. A fall can be the season, the price, or an item that ran out. Check the cause before you order the usual amount again.`,
        more: (r) => [`How has ${r.item_name} sold week by week?`, `Should I still order ${r.item_name}?`] },
      not_selling: { ask: "What is not selling?", head: (n) => n === 1 ? "1 item in stock is not selling" : `${n} items in stock are not selling`,
        detail: (r, qty, day) => `${r.item_name} has the most: ${qty(r.in_stock, r.unit)}, ${r.last_sale ? `last sold ${day(r.last_sale)}` : "with no sale on record"}.`,
        why: (o) => `In stock with no sale in the last ${o.speed_window_days} days. They take up space and money that could go to items that sell. You could move them to the front, offer them with something popular, or stop ordering them.`,
        more: (r) => [`When did I last sell ${r.item_name}?`, "Which items sell most often?"] },
      adjusted: { ask: "Which items were adjusted by hand?", head: (n) => n === 1 ? "1 item was adjusted by hand" : `${n} items were adjusted by hand`,
        detail: (r, qty) => `${r.item_name} has the largest: ${qty(r.adjustment_qty, r.unit)}.`,
        why: () => "These match the stock list only because someone typed in an adjustment. Usually that is breakage, samples or a recount. If you cannot say why one was made, ask who made it.",
        more: () => ["Does my stock add up?"] },
      selling_more: { ask: "What is selling more than before?", head: (n, days) => `${n === 1 ? "1 item is" : `${n} items are`} selling more than in the ${days} days before`,
        detail: (r, qty) => `${r.item_name} rose the most: ${qty(r.sold_window_before, r.unit)} before, ${qty(r.sold_this_window, r.unit)} now.`,
        why: (o) => `The latest ${o.speed_window_days} days against the ${o.speed_window_days} days before. Make sure these do not run out while people want them.`,
        more: (r) => [`How has ${r.item_name} sold week by week?`, `How many ${r.item_name} should I order?`] },
      sales_behind: { ask: "What is the last day that has sales entered?", head: (n) => `Sales are ${n} days behind your stock`,
        detail: (r, qty, day, o) => `Sales are entered up to ${day(o.sales_through)}, stock is as of ${day(o.data_date)}.`,
        why: () => "Every figure here stops at the last sale entered, so items may be selling faster, and running out sooner, than Plumb can show. If there were sales in between, bring in a newer sales file.",
        more: () => ["What did I sell this month?"], go: { href: "#imports/new", label: "Data Integration" } },
    },
    examples: ["What needs my attention today?", "What is not selling?", "Does my stock add up?", "What did I sell this month?"],
    tools: {
      shop_overview: "the shop summary", todays_suggestions: "today's suggestions", find_items: "the item list", running_out: "the running-out list", not_selling: "the not-selling list", order_advice: "the order suggestions",
      selling_trend: "sales compared with the period before", sales_over_time: "sales by date", stock_check: "the stock check",
      revenue_over_time: "revenue by date", top_sellers: "the top sellers", category_sales: "sales by category", reorder_history: "the reorder history",
      suppliers: "the supplier list", prices: "the price list", show_list: "the app's own lists",
    },
    from: (names) => `Worked out from ${names}.`,
    noTool: "Plumb answered this without looking at your data.",
    refused: "Your role is not allowed to see part of this.",
    checking: "Checking this answer against your data",
    supported: "Checked: every figure in this answer matches your data.",
    notSupported: "Plumb's checker could not confirm this part:",
    cannotTell: "Plumb's checker could not confirm this answer. Treat it with care.",
    notChecked: "This answer was not checked.",
    wasItRight: "Was this right?",
    right: "Right",
    wrong: "Wrong",
    why: "What was wrong?",
    send: "Send",
    thanksRight: "Marked as right.",
    thanksWrong: "Marked as wrong. It will be reviewed and turned into a test.",
    locked: "Profit and margin are locked. They need what each item cost you, and Plumb does not hold cost prices. Revenue is under Trends.",
  },

  suggestions: {
    title: "Suggestions", all: "All suggestions", count: (n) => `${n} for today`, why: "Why it matters", items: "The items", askTitle: "Ask Plumb about this",
    none: "Nothing to look out for in the data Plumb holds now.",
  },

  importing: {
    drop: "Drop files here, or",
    choose: "Choose files",
    kinds: "Not sure which files? Drop everything you have. Plumb takes what it needs and tells you what it left out. With sales, send the stock list from the same day too, so days left stay right.",
    check: "Check files", other: "Choose other files",
    go: "Import", again: "Start another import", remove: "Remove",
    cols: { part: "Part", file: "From", inFile: "In your file", now: "In Plumb now", will: "What will happen", after: "In Plumb after", result: "Result" },
    rows: (n) => `${n} ${n === "1" ? "row" : "rows"}`,
    total: (n) => `${n} in total`,
    replace: "Replaced by your file", days: "Updates these days", newDays: "Adds these days", add: "Added", keep: "Kept as it is", merge: "Added and updated, none removed",
    mergeNote: "The item list is merged, not replaced, because the other parts are not all in this import. Items missing from your file stay in Plumb.",
    same: "Matches your file", sameDays: (n) => `Matches your file, ${n} other lines kept`, merged: "Holds every item in your file", differs: "Does not match your file",
    allSame: "Everything in Plumb matches what you imported.",
    someDiffer: "Something does not match. Do not rely on the figures until this is looked at.",
    held: "What Plumb has now", rowsHead: "In Plumb", covers: "Covers", heldHint: "Click a part to see the days it covers and every item in it.",
    span: (from, to) => `${from} to ${to}`,
    // The bubble above the figures of a checked import. First what Plumb needs, then why, in a line or two.
    needs: {
      fewer: (what, now, file) => ["Check this file is complete", `For these days Plumb has ${now} ${what} lines and this file has ${file}. Importing it takes the difference out.`],
      items: ["Send your item list first", "The other reports only name your items. The item list tells Plumb which is which."],
      covers: (what) => `The days your ${what} cover`,
      suppliers: (n) => ["Add the purchase invoice report", `It holds the supplier names. Without it, ${n} purchase ${n === "1" ? "line loses its" : "lines lose their"} supplier.`],
      unlisted: (n, items) => ["Add your newest item list", `${n} ${n === "1" ? "line is" : "lines are"} about items Plumb does not know yet, and will be left out: ${items}.`],
      stops: (n, items) => ["Add your newest item list", `${n} ${n === "1" ? "line is" : "lines are"} about items Plumb does not know yet: ${items}. Then check the files again.`],
      rejected: (n) => [`${n} ${n === "1" ? "row" : "rows"} could not be read`, "They will be left out. The report below says why."],
      more: (n) => ` and ${n} more`, goAnyway: "Import anyway",
    },
    // The line of dots from the first day to today. Under it, what each colour means.
    line: {
      today: "Today", and: " and ", gaps: ", with gaps", file: (n) => `In this import, ${n} ${n === "1" ? "line" : "lines"}`, stays: (n) => `Already in Plumb, ${n} ${n === "1" ? "line that stays" : "lines that stay"}`, empty: "Nothing entered yet",
      say: (dates, from) => `Covers ${dates}, on a line from ${from} to today.`,
    },
    // What a report needs beside it, and what for. The first one is always a must.
    beside: {
      title: (what) => `What goes with ${what}`,
      states: { here: "In these files", has: "In Plumb", must: "Needed first", none: "Not in Plumb yet", older: (d) => `Older, ${d}`, upTo: (d) => `In Plumb, to ${d}` },
      sales: { items: "Required. Sales only name an item, and this says which one it is.", stock: "For days left and what is running out. Best from the same day.",
        purchases: "For the stock check.", stock_rollforward: "For the stock check. Best for the same dates." },
      purchases: { items: "Required. Purchases only name an item, and this says which one it is.", sales: "For the stock check.", stock_rollforward: "For the stock check. Best for the same dates." },
      stock: { items: "Required. It gives each code its name.", sales: "For days left and what is running out." },
      stock_rollforward: { items: "Required. It says which item each name is.", sales: "For the stock check.", purchases: "For the stock check.", stock: "For the stock check. Best from the last day of the movements." },
      items: {},
    },
    part: {
      all: { items: "Open the full item list", sales: "Open every sales line", purchases: "Open every purchase line", stock: "Open the stock check", stock_rollforward: "Open the stock check" },
      loaded: (d) => `Last imported ${d}`, loading: "…",
      timeline: { sales: "Sales lines by month", purchases: "Purchase lines by month" }, lines: (n) => `${n} ${n === "1" ? "line" : "lines"}`,
      gap: (n, span) => `The longest stretch with nothing entered is ${n} ${n === "1" ? "day" : "days"}: ${span}.`,
      facts: { lines: "Lines", documents: "Documents", items: "Items", returns: "Returns", days: "Days with entries", in_stock: "In stock", none_left: "None left", below_zero: "Below zero",
        adjusted: "Adjusted by hand", services: "Services", categories: "Categories", no_category: "Without a category", no_price: "Without a price" },
      items: (n) => `Items in it (${n})`, find: "Find an item", none: "No item matches.", back: (what) => `Back to ${what.toLowerCase()}`, service: "Service, not counted as stock",
    }, nothingHeld: "Nothing has been imported yet.",
    report: "What Plumb read from each file",
    see: "See it in Data",
  },

  // The loading screen of an import. Every line here is a promise the code keeps, so change one only with the code.
  // The three ways to bring something into Plumb, on the Data Integration page.
  ways: {
    open: "Open", minimise: "Minimise",
    data: { what: "Sales, purchases, stock and your item list, from Excel or CSV files.", when: "Best for keeping Plumb up to date, a few files at a time." },
    pictures: { what: "Product photos and supplier catalogues, matched to the right item.", when: "Best when you have new products or a new catalogue." },
    folder: { what: "Your whole company folder, everything mixed together. Plumb sorts it for you.", when: "Perfect for new customers. You do not need to know which files matter." },
  },

  folder: {
    drop: "Drop your company folder here, or", choose: "Choose a folder",
    kinds: "Leave everything in it, whatever the files are called. Plumb reads Excel, CSV, PDF, pictures and zips, and leaves the rest alone.",
    nothing: "Plumb found no Excel, CSV, PDF, picture or zip files in this folder.",
    notSent: "Plumb does not read this kind of file, so it was left where it is.",
    steps: ["Sort", "Data", "Pictures"],
    summary: (all, used) => `Plumb looked at ${all} ${all === 1 ? "file" : "files"} and can use ${used}.`,
    // The five parts: where each one came from, or what it is for when it is not there.
    files: (n) => `${n} files, used together`, and: " and ", notYet: "Still needed", inPlumb: "Already in Plumb",
    why: { items: "The list of everything you sell. The other reports only name your items.", sales: "For best sellers, trends and what is running out.", purchases: "For what you buy, from whom, and the stock check.",
      stock: "For days left and what is running out.", stock_rollforward: "For checking that your stock adds up." },
    // Files dropped on Data or on Pictures.
    used: (n, all) => `Plumb used ${n} of ${all} ${all === 1 ? "file" : "files"}`,
    states: { used: "Used", data: "Belongs in Data", pictures: "Belongs in Pictures", skip: "Not needed", fix: "Needs attention" },
    noData: ["No reports in here yet", "Plumb looks for your item list, sales, purchases and stock. Below is what it found in each file."],
    noPictures: ["No pictures in here yet", "Plumb looks for photos, catalogues with pictures, and picture lists. Below is what it found in each file."],
    elsewhere: {
      pictures: { title: (n) => n === 1 ? "One file has product pictures" : `${n} files have product pictures`, why: (n) => `${n === 1 ? "It" : "They"} can go straight to Pictures, so you do not have to send ${n === 1 ? "it" : "them"} again.`, go: () => "Match to items" },
      data: { title: (n) => n === 1 ? "One file is a report" : `${n} files are reports`, why: (n) => `${n === 1 ? "It" : "They"} can go straight to Data, so you do not have to send ${n === 1 ? "it" : "them"} again.`, go: (n) => n === 1 ? "Read it in Data" : "Read them in Data" },
    },
    tabs: { data: "Data", pictures: "Pictures", skip: "Not needed", fix: "Needs attention" },
    hint: { data: "Figures Plumb will read", pictures: "Photos and catalogues", skip: "Will not be used or kept", fix: "Cannot be used yet" },
    none: { data: "No data files were found.", pictures: "No pictures were found.", skip: "Every file is used.", fix: "Nothing needs your attention." },
    leaveIt: "Leave out", useIt: "Use it",
    go: (n) => n ? `Go on with ${n} ${n === 1 ? "file" : "files"}` : "Nothing to use", again: "Choose another folder", retry: "Try again",
    toPictures: "Go on to the pictures", finish: "Finish", skipData: "Skip the data", skipPictures: "Skip the pictures",
    end: "Your folder is done.", endNote: "Files that were not needed were not kept. Your own folder was not changed.", seeProgress: "See what Plumb has now",
  },

  // Reports of a new shop: Plumb proposes what each column is, and a person looks it over once.
  learn: {
    offer: { title: (n) => n === 1 ? "Plumb has not seen this report before" : "Plumb has not seen these reports before", why: "It has worked out what each column is. Look it over once, and from then on Plumb reads them by itself.", go: "Show me", skip: "Go on without them" },
    first: "Working out what each column is", reading: "Reading the figures with these columns", noProof: "The figures could not be read yet.",
    intro: "On the left is what the file says, on the right what Plumb thinks it is. Change anything that is wrong. Nothing is imported yet.",
    reports: "Reports", and: " and ", unknown: "Not sure yet", state: { yes: "Confirmed", look: "Please check", asks: (n) => n === 1 ? "1 question" : `${n} questions` },
    looks: { items: "This looks like your item list", items_stock: "This looks like your item list, with stock", stock: "This looks like your stock list", sales: "These look like your sales", purchases: "These look like your purchases", stock_rollforward: "These look like your stock movements", invoices: "These look like your purchase invoices" },
    unsure: "Plumb needs your help with this one", andMore: (n) => n === 1 ? ", and one more like it." : `, and ${n} more like it.`,
    other: { sales: "No, these are purchases", purchases: "No, these are sales" },
    inFile: "In the file", meansHere: "What it is", is: (column) => `What is ${column}?`, unused: "Not used", rest: (n) => n === 1 ? "1 column Plumb does not use" : `${n} columns Plumb does not use`,
    hidden: "Not shown, because it may hold people's names", empty: "Empty",
    means: { item_code: "Item code", item_name: "Item name", kind: "Goods or service", category: "Category", unit: "Unit", price: "Selling price", stock_qty: "Pieces in stock", stock_day: "Day of the stock figures", date: "Date", document_no: "Invoice or receipt number",
      quantity: "Number of pieces", amount: "Money for the whole line", cost: "Purchase price, kept private", supplier: "Supplier", opening: "Opening stock", bought: "Came in", sold: "Sold", adjusted: "Corrections", closing: "Closing stock" },
    aside: { private: "About a person, so it is never read", note: "A note", counter: "Only counts the lines", tax: "Tax", discount: "Discount", due: "Due date", cost: "Purchase price, stays out of Plumb", price: "Price per piece, only used to check the total", amount: "Total of the line, stays out of Plumb", value: "Value of the stock, stays out of Plumb", supplier: "Supplier", supplier_code: "Supplier's code", barcode: "Barcode", category: "Category", stock_qty: "Stock" },
    refused: (what) => `This column cannot be "${what}". What is in it does not fit.`,
    more: (n) => n === 1 ? "One more question after this." : `${n} more questions after this.`,
    // Every question: what is asked, and why when it helps.
    ask: {
      guess: { date: (h) => [`Is "${h}" the day of the sale or purchase?`], document_no: (h) => [`Is "${h}" the invoice or receipt number?`], item_code: (h) => [`Is "${h}" the code of the item?`], item_name: (h) => [`Is "${h}" the name of the item?`],
        kind: (h) => [`Does "${h}" say which items are services, such as delivery?`], opening: (h) => [`Is "${h}" the stock at the start?`], closing: (h) => [`Is "${h}" the stock at the end?`], bought: (h) => [`Does "${h}" show what came in?`], sold: (h) => [`Does "${h}" show what was sold?`], adjusted: (h) => [`Does "${h}" show corrections to the stock?`] },
      decimal: (v) => [`Is ${v.example} in this report one thousand five hundred?`], dates: () => ["Is 03/04/2026 in this report the 3rd of April?"],
      date: () => ["Which column says the day of each line?", "Without it Plumb cannot use this report."], quantity: () => ["Which column has the number of pieces?", "Without it Plumb cannot use this report."],
      opening: () => ["Which column has the stock at the start?", "Without it Plumb cannot use this report."], closing: () => ["Which column has the stock at the end?", "Without it Plumb cannot use this report."],
      movement: (v) => ["The movements do not add up to the closing stock", `They do for ${v.good} of ${v.all} items. Is one of the columns below something else?`],
      names_as_codes: () => ["This list has no codes. May Plumb use the names instead?", "Every name has to stay the same in later reports."], twice: (v) => [v.n === 1 ? `Code ${v.example} is in the list twice. Which line is right?` : `${v.n} codes are in the list more than once, such as ${v.example}. Which line is right?`],
      kind: (v) => [`Is "${v.value}" something you keep in stock?`], services: () => ["Are there services in this list, such as delivery or installation?", "Services are not counted as stock."],
      price: () => ["Which column has the selling price?"], category: () => ["Which column has the category?"], supplier: () => ["Which column has the supplier?"], document_no: () => ["Which column has the invoice or receipt number?"], amount: () => ["Which column has the money for the whole line?"],
      stock_day: () => ["Which day are the stock figures from?", "The list does not say. Without a day, Plumb takes the items and leaves the stock out."],
      side: () => ["Are these goods you sold, or goods you bought?"], returns: (v) => [`Are the ${v.what} documents returns?`], ppn: (v) => [`Do the amounts in "${v.header}" include PPN?`, "Revenue stays locked until Plumb knows."],
    },
    say: { yes: "Yes", no: "No", none: "None of them", leave: "Leave this report out", keep: "No, the report is like that", first: "The first one", last: "The last one", service: "No, it is a service", goods_only: "No, only goods", services_unmarked: "Yes, but no column says which", no_march: "No, the 4th of March", no_minus: "No, only a minus is a return", sold: "Sold", bought: "Bought", not_known: "I do not know yet", no_stock: "Leave the stock out" },
    proof: {
      all: (n, files) => `All ${n} lines were read${files > 1 ? `, from ${files} files or sheets` : ""}`, some: (n, all) => `${n} of ${all} lines were read`, why: (text) => `Left out: ${text}`,
      documents: (n, all) => `${n} of ${all} printed totals equal the lines above them`, total: (column, n, times) => times > 1 ? `All ${times} printed totals of "${column}" are equal, ${n} together` : `The printed total of "${column}" is equal, ${n}`,
      totalOff: (column, printed, read) => `"${column}" says ${printed} in total, and the lines add up to ${read}`, aside: (file, why) => `${file}: ${why}`, totals: (n) => `All ${n} printed totals equal the lines above them`, adds: (what) => `Your purchases come from another report. From this one Plumb only takes the ${what}.`, once: (n) => `${n} of them are used. The others are the same days again, from another file.`,
      noTotal: "The report prints no total to compare with. Check the figures above with your own.",
      addsUp: (n, all) => `Opening, in, out and corrections add up to closing for ${n} of ${all} items`, lost: (n, names) => `${n} lines name items that are not in the item list, such as ${names}`,
      items: (n, priced) => `${n} items, ${priced} with a selling price`, stock: (n, d) => `${n} pieces in stock on ${d}`, pieces: (n, back) => `${n} pieces in total${back ? `, with ${back} ${back === 1 ? "return" : "returns"} taken off` : ""}`, money: (n) => `${n} in total`,
    },
    needsItems: "These reports only name your items. Send the item list with them.", stopped: "Plumb could not read the figures with these columns. Check the ones below.",
    agree: "Yes, this is right", agreed: "Confirmed", leave: "Leave this report out", none: "There is nothing left to confirm.", notUsed: (n) => n === 1 ? "1 table is not used" : `${n} tables are not used`,
    save: "Save and go on", left: (n) => n === 1 ? "1 report still to confirm" : `${n} reports still to confirm`, back: "Back to the files",
  },

  loading: {
    sort: { title: "Sorting your folder", stage: "Looking inside each file", lines: ["Your own folder is never changed.", "The files are sorted on this computer. None are sent to the AI.", "Files that are not needed are not kept.", "Nothing is imported until you say so."] },
    looking: (p) => `Looking inside file ${p.number} of ${p.of}`,
    sending: (n, all) => `Sending file ${n} of ${all}`,
    check: { guess: true, title: "Reading your files", stage: "Counting every row", lines: ["Nothing changes in Plumb until you press Import.", "Your original files are never changed.", "You will see what was read before anything is loaded."] },
    go: { guess: true, title: "Importing your data", stage: "Loading every part together", lines: ["If anything goes wrong, nothing is changed.", "When it is done, Plumb compares every part with your file.", "You will see the result for each part."] },
    pictures: { title: "Reading your pictures", stage: "Getting ready", lines: ["Nothing is saved until you have seen the result.", "When Plumb is not sure, it asks you. It never guesses.", "Names found inside a picture are read twice.", "Large catalogues can take a few minutes."] },
    save: { guess: true, title: "Saving your pictures", stage: "Giving each picture to its item", lines: ["A picture you replace is kept in a separate folder."] },
    page: (p) => `${p.of > 1 ? `Catalogue ${p.number} of ${p.of}, page` : "Page"} ${p.page} of ${p.pages}`,
    matching: "Matching pictures to your items",
  },

  // Product pictures: read, match to the item list, say what is missing or wrong, then keep.
  pictures: {
    panel: { unsure: "Not sure yet", name: "Full name", code: "Item code", category: "Category", where: "Found in", why: "Matched by", doubt: "Why Plumb is not sure", state: "Saved", has: "This item already has a saved picture",
      item: "Open this item", large: "Open the picture on its own", look: "Look closer", before: "Previous picture", after: "Next picture", of: (n, all) => `${n} of ${all}` },
    have: (n, all) => `${n} of ${all} items have a picture`,
    drop: "Drop pictures here, or", kinds: "Photos, zips, PDF catalogues, or a list that says which picture belongs to which item. Not sure? Drop everything you have, and Plumb finds the pictures.",
    check: "Match to items", save: (n) => n === 1 ? "Save 1 picture" : `Save ${n} pictures`, nothing: "No new pictures to save", again: "Start again",
    read: "What Plumb read",
    summary: (r) => `${r.matched.length} of ${r.items} items were matched to a picture.`,
    tabs: { matched: "Matched", unsure: "Not sure", missing: "Missing", wrong: "Check or fix" },
    hint: { matched: "Exactly one item fits", unsure: "Waiting for you", missing: "Items and files still needed", wrong: "May be wrong, or needs a new file" },
    none: { matched: "No picture could be matched.", unsure: "Nothing to decide.", missing: "Every item has a picture.", wrong: "Nothing looks wrong." },
    which: "Which item is this?", neither: "None of these", undo: "Change", chosen: (name) => `Will be saved for ${name}`, skipped: "Will not be saved",
    replace: (n) => `Replace the ${n} ${n === 1 ? "picture" : "pictures"} already saved. The old ones are kept in a separate folder.`,
    kind: { no_picture: "No picture", not_sent: "Not sent", two_pictures: "Two pictures", same_picture: "Same picture", same_name: "Same name", service: "A service", small: "Too small", no_item: "No such item", unreadable: "Cannot open", no_text: "No readable names", nothing: "Nothing found" },
    done: (d) => `${d.added + d.replaced} ${d.added + d.replaced === 1 ? "picture" : "pictures"} saved${d.kept ? `. ${d.kept} left as they were` : ""}.`,
    more: (n) => `Show ${n} more`, savedTitle: "Saved pictures",
  },

  // Shown once when the page sees that new data has been loaded. Every figure is read from the record of that load.
  receipt: {
    loaded: (when) => `Loaded ${when}`,
    title: "New data is in",
    none: "not in this load",
    to: { data: "Data", analytics: "Analytics", imports: "Imports" },
    salesTo: (d) => `Sales entered up to ${d}`,
    stockAt: (d) => `Stock as of ${d}`,
    runningOut: (n) => `${n} running out`,
    notSelling: (n) => `${n} not selling`,
    suggestions: (n) => `${n} item list ${n === 1 ? "fix" : "fixes"} to decide`,
    close: "Close", replay: "Replay the last load", history: "See what changed", skip: "Click anywhere to close",
  },

  // The tree: each door, its sections (tabs under the title) and their pages (links under the tabs).
  tree: {
    analytics: { lines: "All sales", velocity: "Velocity", trends: "Trends", sellers: "Sellers", buying: "Buying", prices: "Prices", anomalies: "Anomalies", profit: "Profit" },
    velocity: { overview: "Overview", "running-out": "Running out", "not-selling": "Not selling", "selling-more": "Selling more", "selling-less": "Selling less" },
    trends: { month: "By month", week: "By week", day: "By day" },
    sellers: { overview: "Overview", top: "Top sellers", categories: "By category" },
    buying: { reorders: "Reorder history", suppliers: "Suppliers" },
    prices: { "price-list": "Price list", "stock-value": "Stock value" },
    anomalies: { "not-adding-up": "Does not add up", adjusted: "Adjusted by hand" },
    data: { items: "Items", purchases: "Purchases", stock: "Stock check" },
    imports: { progress: "Progress", new: "Data Integration", files: "Files uploaded", suggestions: "Item list fixes" },
    new: { data: "Data", pictures: "Pictures", folder: "All-in-one folder" },
    files: { sources: "Your files", learned: "What Plumb learned", loads: "Load history" },
    suggestions: { open: "To decide", decided: "Decided" },
  },
  // The line under the figure on a card that chooses a page.
  hint: {
    "running-out": "Inside the warning line", "not-selling": "In stock, no recent sale", "selling-more": "Up on the period before",
    "selling-less": "Down on the period before", "not-adding-up": "Worth a look on the shelf", adjusted: "Balanced by a manual entry",
    open: "Waiting for you", decided: "Accepted or ignored",
    top: "Items sold this period", categories: "Category and unit pairs", reorders: "Items bought at least once", suppliers: "Names on purchase documents",
    "price-list": "Stock items", "stock-value": "Locked",
  },
  about: {
    "running-out": (o) => `Items inside the ${o.running_out_days}-day warning line, most sales at risk first. Delivery takes ${o.delivery_days} days, so "order now" means it runs out before a reorder could arrive.`,
    "not-selling": (o) => `Items in stock with no sale in the last ${o.speed_window_days} days, most stock first.`,
    "selling-more": (o) => `The latest ${o.speed_window_days} days against the ${o.speed_window_days} days before, biggest rise first.`,
    "selling-less": (o) => `The latest ${o.speed_window_days} days against the ${o.speed_window_days} days before, biggest fall first.`,
    "not-adding-up": () => "Opening stock plus purchases minus sales does not match the stock list. Each one is worth a look on the shelf.",
    adjusted: () => "These add up only because of a manual adjustment in the books, largest first. Usually breakage, samples or a recount.",
    top: (o) => `Every item sold in the latest ${o.speed_window_days} days, the one sold most often first. "Times sold" counts separate sales, so items sold in different units can be compared.`,
    categories: (o) => `Each category's sales in the latest ${o.speed_window_days} days against the ${o.speed_window_days} days before. A category with items in two units has a row for each unit, because they cannot be added up.`,
    reorders: () => "Every item bought at least once: how often, how much, when last and from whom, most recent purchase first. Days since counts to the stock date.",
    suppliers: () => `Who you buy from, most purchases first. "Only source for" counts items no other supplier was recorded for, so if that supplier lets you down there is no one else on file.`,
    "price-list": () => "The selling price of every stock item, exactly as your item list gives it.",
    "stock-value": () => "What the stock on hand cost you, in Rupiah.",
    progress: () => "What Plumb has from you so far, what each kind of data unlocks, and which files to keep sending.",
    overview: () => "The short version. Each box shows the leader and the next two. Open a card above, or See all, for the full list.",
    items: () => "Every stock item, with what is left and how fast it sells.",
    sales: () => "Every sales line, newest first, with the file and row it was read from.",
    lines: () => "Every sale, newest first. Filter by date, category or returns, and the total follows.",
    purchases: () => "Every purchase line, newest first, with the file and row it was read from.",
    stock: () => "For every item: opening stock, plus purchased, minus sold, plus adjustments, against what the stock list says.",
    sources: () => "The files your sales and purchase lines were read from, and what each one added.",
    learned: () => "What changed each time you brought data in, compared with what Plumb held just before.",
    loads: () => "Each time data was loaded into Plumb: which file, when it was made, and how many rows it put in. Sales and purchases replace only the days in the file. The other parts replace what was there.",
    open: () => "Things in your item list that look like slips. Accepting one changes what Plumb shows. Your own records are never changed, and you can undo it.",
    decided: () => "What you accepted or ignored. Undo puts a suggestion back to be decided.",
  },
  list: {
    search: "Search this list",
    all: "All", groupsLabel: "Category", familiesLabel: "Groups in this category", other: "Other", noCategory: "No category", crumbs: "Where this page sits",
    familyAbout: (name, category, other) => other ? `Items in ${category} that do not belong to a group of three or more.`
      : `Every item in ${category} whose name starts with ${name}.`,
    rows: (n) => `${n} ${n === "1" ? "row" : "rows"}`,
    found: (n, q) => `${n} ${n === "1" ? "row matches" : "rows match"} "${q}"`,
    none: "Nothing here.",
    previous: "Previous page", next: "Next page", range: (from, to, total) => `${from}–${to} of ${total}`,
    cols: { item: "Item", stock: "In stock", speed: "Selling speed", days: "Days left", status: "Status", lastSale: "Last sale", atRisk: "Sales at risk", suggested: "Suggested order", lastOrder: "Last order",
            now: "This period", before: "Period before", change: "Change", date: "Date", doc: "Document", qty: "Quantity", kind: "Type", channel: "Channel",
            source: "Read from", opening: "Opening", bought: "Purchased", sold: "Sold", adjusted: "Adjusted", expected: "Expected", difference: "Difference",
            result: "Result", section: "What", file: "File", lines: "Lines", docs: "Documents", covers: "Covers", pieces: "Pieces", amount: "Amount", loaded: "Loaded", lastLoaded: "Last loaded", rowNo: "Row in file",
            made: "File made", rowsIn: "Rows put in", state: "",
            times: "Times sold", sinceStart: "Sold since start", timesSince: "Times sold since start", category: "Category", unit: "Unit",
            items: "Items", itemsSold: "Items sold", timesBought: "Times bought", boughtQty: "Bought", firstBought: "First bought", lastBought: "Last bought",
            daysSince: "Days since", every: "Days between", supplier: "Last supplier", suppliers: "Suppliers", purchases: "Purchases",
            onlySource: "Only source for", name: "Supplier", price: "Selling price" },
    row: (n) => `row ${n}`,
    totalAll: "Total sales", totalShown: "Total of what is shown",
    totalBasis: (basis) => `returns taken off${basis && basis !== "unknown" ? `, ${basis}` : ""}`,
    linesAll: "Lines", linesShown: "Lines shown", atLeast: (q) => `at least ${q}`, linesNote: { sales: "one per item on each sales document", purchases: "one per item on each purchase document" },
    filter: { label: "Filters", type: "Type", from: "From", to: "To", category: "Category", clear: "Clear filters", types: { sale: "Sales", return: "Returns", purchase: "Purchases" } },
    notYet: "Not recorded yet",
    learned: {
      tookOut: "You removed a file.", removed: (file, what, n) => `${n} ${what === "purchases" ? "purchase" : "sales"} lines from "${file}" were removed. Importing that file again brings them back.`,
      latest: "latest", brought: (parts) => `You brought in: ${parts}.`,
      first: "This was the first time Plumb saw your shop.",
      itemsFirst: (n) => `${n} items on your item list.`,
      newItems: (n) => `${n} new ${n === "1" ? "item" : "items"}:`, more: " and more",
      gone: (n) => `${n} ${n === "1" ? "item is" : "items are"} no longer on your item list.`,
      renamed: (n) => `${n} ${n === "1" ? "item has" : "items have"} a changed name.`,
      sales: { lines: (all, more, by) => more > 0 ? `${by} more sales lines, ${all} in all.` : more < 0 ? `${by} fewer sales lines than before, ${all} in all.` : `The same ${all} sales lines as before.`,
               reach: (to, from) => from ? `Sales are now entered up to ${to} (before: ${from}).` : `Sales are entered up to ${to}.` },
      purchases: { lines: (all, more, by) => more > 0 ? `${by} more purchase lines, ${all} in all.` : more < 0 ? `${by} fewer purchase lines than before, ${all} in all.` : `The same ${all} purchase lines as before.`,
                   reach: (to, from) => from ? `Purchases now reach ${to} (before: ${from}).` : `Purchases reach ${to}.` },
      stockDate: (to, from) => from ? `Stock is now as of ${to} (before: ${from}).` : `Stock is as of ${to}.`,
      stockChanged: (n) => `Stock changed on ${n} ${n === "1" ? "item" : "items"}. The biggest moves:`,
      nothing: "Nothing changed: this data matched what Plumb already held.",
      none: "Nothing yet. This fills in from your next import onward.",
      note: "Each card compares your data just before a load with just after it. Rows Plumb could not read are not listed here yet.",
    },
    filePage: {
      back: "Your files", about: (what) => `${what} file. This is what Plumb read from it.`,
      lines: "Lines read", documents: (n) => `on ${n} documents`,
      items: "Items in it", pieces: (n) => `${n} pieces in total, returns taken off`,
      covers: "Covers up to", from: (d) => `from ${d}`,
      loaded: "Last loaded", times: (n) => (n === 1 ? "loaded once" : `loaded ${n} times`),
      notYet: "Not recorded yet", notYetWhy: "dates are kept from the next load on",
      everyLoad: (n) => `Every time this file was loaded (${n})`, linesIn: (n) => ` · ${n} lines`,
      read: (n) => `${n} lines read from this file`,
      gone: "Plumb holds no lines from a file with this name.",
      remove: "Remove this file's lines", removeNow: "Remove", cancel: "Cancel",
      removeTitle: (file) => `Remove everything "${file}" added?`,
      removeWhat: (count, what) => `${count} will be taken out of ${what}. Every figure built on them changes at once, and the stock check may stop adding up. Your own file is not touched, and importing it again brings the lines back.`,
      typeName: "Type the file's name to confirm.",
      note: "This shows the lines Plumb read and kept. The file itself is not stored. Lines Plumb could not read are not listed here yet.",
    },
    current: "In use now", replaced: "Replaced by a later load",
    sections: { items: "Item list", sales: "Sales", purchases: "Purchases", stock: "Stock list", stock_rollforward: "Stock movements" },
    filesGap: "Click a file to see what Plumb read from it. The item list, stock list and stock movements are loaded too, but the name of the file each came from is not recorded yet. Load history shows when they went in.",
  },

  analytics: {
    title: "Analytics",
    sales: "Sales",
    salesNote: "Pieces sold, each in its item's own unit. Not money.",
    figure: "Figure shown", revenue: "Revenue", piecesWord: "Pieces",
    revenueNote: (basis) => `Revenue is the amount on each sales line as your export gives it, after line discount, returns taken off. These amounts ${basis === "includes PPN" ? "include" : "do not include"} PPN. It is sales, not profit.`,
    amountNote: (basis) => basis === "includes PPN" ? "Amounts are as your export gives them, after line discount, and include PPN."
      : basis === "excludes PPN" ? "Amounts are as your export gives them, after line discount, and do not include PPN."
      : "Amounts are hidden until Plumb knows whether your sale amounts include PPN.",
    rupiahShort: (n) => "Rp " + new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n),
    trendNone: "No sales in this period.",
    starting: { day: "", week: "Week starting ", month: "Month starting " },
    pieces: (n) => `${n} pieces`,
    tiles: { revenue: (days) => `Revenue, last ${days} days`, basis: (b) => b, sold: (days) => `Pieces sold, last ${days} days`, through: (d) => `sales entered to ${d}`, items: "Items in stock list", asOf: (d) => `as of ${d}` },
    never: "Never sold",
    noPrice: "No price",
    priceNote: (basis) => basis === "includes PPN" ? "Prices are as your item list gives them, and include PPN."
      : basis === "excludes PPN" ? "Prices are as your item list gives them, and do not include PPN."
      : "Plumb does not know yet whether these prices include PPN. Until the owner confirms it, they are shown as typed and not added up.",
    stockValueLocked: "Stock value is locked. It needs what each item cost, and cost figures stay on this computer: the engine writes them to its internal folder and never loads them into the database. Unlocking it means deciding to load them, and whether purchase prices include PPN.",
    rupiah: (n) => `Rp ${Number(n).toLocaleString("id-ID", { maximumFractionDigits: 0 })}`,
  },

  accuracy: {
    title: "Accuracy",
    about: "How right Ask Plumb has been. The test score comes from fixed questions with known answers. Everything else comes from the real questions asked in this shop.",
    cards: {
      test: "Test score", noRun: "No run yet", noRunNote: "Run python3 evals/run.py for this shop",
      testNote: (when, traced, n) => `${when} · ${traced} of ${n} with every number traced`,
      clean: "Clean answers", cleanNote: (n) => n ? `of ${n} real answers, nothing flagged` : "No real answers saved yet",
      auditor: "Auditor agrees with you", auditorNone: "Not measured",
      auditorNote: (a) => a.judged ? `${a.agreed} of ${a.judged} · missed ${a.missed}, false alarms ${a.false_alarms}` : "Mark answers right or wrong to measure it",
      waiting: "Waiting for a look", waitingNote: (t) => `${t.right} marked right, ${t.wrong} wrong, ${t.tests} made into tests`,
    },
    of: (a, b) => `${a} of ${b}`, percent: (a, b) => `${Math.round((100 * a) / b)}%`,
    runs: "Test runs", runsAbout: "Each line is one run of the fixed questions. A pass means the fact that was asked for is in the answer.",
    runCols: { when: "Run", score: "Passed", traced: "Every number traced", long: "Over 120 words", cost: "Per question", failed: "Failed" },
    cost: (r) => `${Number(r.tokens_in).toLocaleString("en-GB")} in, ${Number(r.tokens_out).toLocaleString("en-GB")} out, ${r.seconds}s`,
    partial: "part run", noneFailed: "None",
    auditorTitle: "What the auditor said", auditorAbout: "The auditor is a second AI call that reads each answer against what the tools returned. It runs after the answer is shown and changes nothing.",
    verdicts: { supported: "Supported", not_supported: "Not supported", cannot_tell: "Cannot tell", not_audited: "Not audited" },
    flagsTitle: "What the checks flagged", noFlags: "Nothing flagged so far.",
    weeksTitle: "Real answers by week", weekCols: { week: "Week of", answers: "Answers", clean: "Nothing flagged", wrong: "Marked wrong" },
    review: "Answers to review", waitingTab: "Waiting", allTab: "All",
    reviewAbout: "An answer waits here when a check flagged it or someone marked it wrong. Open one to read it and say right or wrong.",
    none: "Nothing is waiting for a look.", noneAll: "No answers saved yet.",
    cols: { question: "Question", why: "Why it is here", state: "State" },
    states: { right: "Right", wrong: "Wrong", test: "Test", open: "Not looked at" },
    panel: { answer: "Plumb answered", tools: "Tools it called", noTools: "None", checks: "Automatic checks", untraced: "Numbers in no tool result",
      auditor: "Auditor", note: "Note", right: "Right", wrong: "Wrong", why: "Why is it wrong? (optional)", followUp: (n) => `Follow-up ${n} in a session` },
    footer: "Marking an answer changes nothing in how Plumb answers. It measures the auditor and picks what to fix.",
  },

  sessions: {
    title: "Sessions", search: "Search sessions", none: "No sessions yet. After an answer on Ask Plumb, press Save as session and it will be here.",
    remove: "Remove from Sessions", removeNote: "Takes it off this list. The answers stay in the record that checks how accurate Plumb is.",
    count: (n) => `${n} ${n === 1 ? "session" : "sessions"}`, questions: (n) => `${n} ${n === 1 ? "question" : "questions"}`,
  },

  item: {
    close: "Close", stock: "In stock", speed: "Selling speed", days: "Days of stock left", status: "Status", lastSale: "Last sale",
    now: "Sold this period", before: "Sold the period before", months: "Sales by month this year", noSales: "No sales entered this year.",
    summary: "Summary", selling: "Selling", buying: "Buying", price: "Price", fullPage: "Open full page",
    times: "Times sold this period", lastBought: "Last bought", timesBought: "Times bought", bought: "Bought in all", every: "Days between purchases",
    supplier: "Supplier", lastSupplier: (n) => `Last supplier, of ${n}`, none: "Not recorded", neverBought: "No purchase of this item is on file.",
    priceTyped: "Selling price, as typed", priceNote: (basis) => basis === "includes PPN" ? "Includes PPN." : basis === "excludes PPN" ? "Does not include PPN." : "Plumb does not know yet whether this price includes PPN.",
  },

  data: { title: "Data" },
  settings: { title: "Setup", soon: "Delivery time, warning line, tax basis and data sources, set up by answering plain questions. Not built yet." },

  imports: {
    progress: {
      trackLabel: "Kinds of data", collected: "Collected", missing: "Not collected yet", unlocked: "What it unlocked", wouldUnlock: "What it would unlock",
      count: (got, all) => `${got} of ${all} kinds of data collected`, countSub: "Choose one to see what it is for.",
      names: { items: "Item list", stock: "Stock list", sales: "Sales", purchases: "Purchases", movements: "Stock movements", prices: "Selling prices", tax: "Tax on sales", cost: "Cost prices" },
      what: {
        items: "Every item you sell, with its code, name, unit and category. Everything else hangs on this list.",
        stock: "How many of each item you have, on one date.",
        sales: "Every sales line: the date, the document, the item and how many.",
        purchases: "Every purchase line: the date, the document, the item, how many and from whom.",
        movements: "For each item over a period: what you started with, bought, sold and adjusted.",
        prices: "The selling price of each item, as your item list gives it.",
        tax: "Whether the amounts on your sales lines include PPN. Once that is known for every line, Plumb shows revenue.",
        cost: "What each item cost you. Plumb keeps this out of the shared database, so nothing that needs it is shown yet.",
      },
      fig: {
        items: (n, c) => `${n} items, ${c} with a category.`,
        stock: (n, d) => `${n} items counted, as of ${d}.`,
        sales: (n, d) => `${n} lines, entered up to ${d}.`,
        purchases: (n, s) => `${n} lines, ${s} with a supplier name.`,
        movements: (n) => `${n} items with their movements.`,
        prices: (n, all) => `${n} of ${all} stock items have a price.`,
        tax: (n, all) => `Known for ${n} of ${all} sales lines.`,
      },
      also: {
        items: ["Finding any item by name or code"], stock: ["The stock figure on every item"], sales: ["Selling speed and days of stock left", "Questions about sales in Ask Plumb"],
        purchases: ["Who you buy each item from"], movements: ["Checking that stock adds up"], prices: [],
        tax: ["Revenue by day, week and month", "The amount on every sales line", "Questions about revenue in Ask Plumb"], cost: ["Profit and margin", "What your stock is worth"],
      },
      how: {
        items: "Export your item list and bring it in under Data Integration.",
        stock: "Export your stock list for today and bring it in under Data Integration.",
        sales: "Export your sales, line by line, from 1 January to today.",
        purchases: "Export your purchases, line by line, from 1 January to today.",
        movements: "Export the stock movement report for the same dates as your sales.",
        prices: "Fill in the selling price on your item list, then export it again.",
        tax: "Tell us whether the amounts on your sales include PPN. This is a question, not a file.",
        cost: "Nothing to send yet. This opens once cost prices can be kept safely.",
      },
      routineTitle: "Every week", routineSub: "Export these five on the same day, each from 1 January to today, and bring them in together.",
      why: { items: "new items and changed names", stock: "what is on the shelf now", sales: "keeps selling speed fresh", purchases: "what came in", stock_rollforward: "lets Plumb check the stock adds up" },
      today: "Loaded today", yesterday: "Loaded yesterday", daysAgo: (d) => `Loaded ${d} days ago`, due: (when) => `Due · ${when.toLowerCase()}`, never: "Never loaded",
      goImport: "Go to Import data",
    },
    title: "Imports",
    none: "Nothing here.",
    cols: { item: "Item", problem: "Problem", decision: "Decision", change: "Suggested change", why: "Why", action: "" },
    // The few words a row shows. The rest is in the panel.
    summary: (r) => ({
      "stray spaces": "Extra spaces in the name",
      "category typed two ways": `Category written as "${r.current_value ?? ""}"`,
      "unit typed two ways": `Unit written as "${r.current_value ?? ""}"`,
      "wrong category": `Filed under "${r.current_value ?? ""}"`,
      "misspelt name": "Possible typing slip in the name",
      "possible duplicate": "Same name as another item",
    }[r.kind] ?? r.kind),
    panel: { problem: "The problem", change: "What Plumb suggests", why: "Why", item: "Open this item" },
    look: "Nothing to change, only to look at",
    accept: "Accept", ignore: "Ignore", undo: "Undo",
    status: { accepted: "Accepted", ignored: "Ignored" },
    by: { ai: "Found by AI", rule: "Found by a rule" },
    rooms: {
      lead: "Plumb sorted what it noticed by the kind of problem. Pick one and go through it at your own pace.",
      done: (n, all) => `${n} of ${all} decided`, allDone: "Everything is decided", left: (n) => `${n} to decide`, cleared: "All done here",
      clearedNote: "Nothing left to decide in this group. Anything you decided can be undone under Decided.",
      back: "All suggestions", skip: "Skip for now", next: "Next", place: (n, all) => `${n} of ${all} in this group.`,
      pick: "Click a row to see what Plumb suggests and decide.", seen: "Seen it", acceptAll: (n) => `Accept all ${n} in this group`,
      note: "Accepting changes what Plumb shows. Your own records are never changed, and you can undo it under Decided.",
      names: {
        "stray spaces": "Extra spaces in names", "category typed two ways": "One category, typed two ways", "unit typed two ways": "One unit, typed two ways",
        "wrong category": "Filed under the wrong category", "misspelt name": "Spelling slips in names", "possible duplicate": "Possible duplicates",
      },
      about: {
        "stray spaces": "A name with a space at the start, the end or doubled in the middle. It looks the same on screen but splits one item into two when searching.",
        "category typed two ways": "The same category written with different capitals or spacing, so its items are split across two groups.",
        "unit typed two ways": "The same unit written two ways, so quantities that belong together are kept apart.",
        "wrong category": "An item whose name says it belongs somewhere else than the category it is filed under.",
        "misspelt name": "A name that looks like a typing slip next to the other names around it.",
        "possible duplicate": "Two item codes with the same name. Nothing to change here, only something to check in your own records.",
      },
    },
  },
};

// ---- The language. It is kept in this browser, so each person keeps their own.
export const LANGUAGES = { en: "English", id: "Bahasa Indonesia" };
const KEY = "plumb-language";
export const LANGUAGE = (() => { try { return LANGUAGES[localStorage.getItem(KEY)] ? localStorage.getItem(KEY) : "en"; } catch { return "en"; } })();
export function chooseLanguage(language) { try { localStorage.setItem(KEY, language); } catch { /* it then lasts until the page is closed */ } }

const isGroup = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
/** The translation laid over the English, so a line that has none yet is shown in English. */
export const over = (english, other) => isGroup(english) && isGroup(other)
  ? Object.fromEntries([...new Set([...Object.keys(english), ...Object.keys(other)])].map((k) => [k, k in other ? (k in english ? over(english[k], other[k]) : other[k]) : english[k]])) : other;
export const S = LANGUAGE === "id" ? over(EN, ID) : EN;

export const LOCALE = LANGUAGE === "id" ? "id-ID" : "en-GB";
export const MONTHS = LANGUAGE === "id" ? ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"]
  : ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Put a text from the server into the chosen language. */
export const say = (text) => LANGUAGE === "id" ? inIndonesian(text) : text;
/** A status typed in Indonesian, as the database knows it, so searching a list for "stok habis" works. */
export const unsay = (text) => LANGUAGE === "id" ? Object.keys(WORDS).find((k) => WORDS[k] === String(text).trim().toLowerCase()) ?? text : text;
// Which fields of an answer from the server are sentences for people. The rest is data or names the code relies on.
const SPOKEN = new Set(["error", "what", "why", "fix", "reason", "selling_speed", "flags", "flag", "not_used"]);
export function localise(data, key) {
  if (LANGUAGE !== "id") return data;
  if (typeof data === "string") return SPOKEN.has(key) ? say(data)
    : key === "where" || key === "file" ? data.replace(/, (page|row) (\d+)$/, (_, w, n) => `, ${w === "page" ? "halaman" : "baris"} ${n}`) : data;
  if (Array.isArray(data)) return data.map((v) => localise(v, key));
  if (!isGroup(data)) return data;
  const out = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, localise(v, k)]));
  if (out.stopped && typeof out.text === "string") out.text = say(out.text);
  return out;
}
