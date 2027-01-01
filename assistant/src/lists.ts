// The tables the Data, Analytics and Imports pages can page through. Each reads one view with the
// read-only login, for this shop only, and every request is written to the audit log like a tool call.
// Nothing from the browser reaches the SQL except the search text and the page number, as parameters.
// filters: narrowing a list by a fixed expression per filter name; only the value comes from the page, as a parameter.
// ownerTotal: one figure summed over everything the search and filters leave, for the owner only.
// groupBy: an expression that splits the list into groups, such as categories. It is fixed here, never sent
// by the browser; the browser only names which group it wants, and that goes in as a parameter.
// familyBy: a second split inside one group: items whose names start with the same word. A family needs
// FAMILY_MIN items; the rest of the group is its "other" bucket, asked for as the family OTHER.
export interface List { from: string; cols: string; ownerCols?: string; ownerTotal?: string; filters?: Record<string, string>; order: string; where?: string; search?: string[]; ownerOnly?: boolean; groupBy?: string; familyBy?: string }
export const FAMILY_MIN = 3, OTHER = "~other";
const ITEM = "item, item_name, category, unit";
const CHECK = `${ITEM}, opening_qty, purchased_qty, sold_qty, adjustment_qty, expected, in_stock, difference, result`;
export const LISTS: Record<string, List> = {
  running_out:  { from: "v_running_out", cols: `${ITEM}, in_stock, selling_speed, days_of_stock_left, status, pieces_at_risk, last_sale`,
                  order: "pieces_at_risk desc, days_of_stock_left, sold_in_window desc, item", search: ["item", "item_name", "category", "status"] },
  // What to order and how many, by the same rule and in the same order as the order_advice tool.
  to_order:     { from: "v_order_advice", where: "advice = 'order'", cols: `${ITEM}, in_stock, selling_speed, status, suggested_order, at_least, pieces_at_risk, last_sale, days_of_stock_left, one_sale_leads`,
                  ownerCols: "last_order_quantity, last_order_date", order: "pieces_at_risk desc, days_of_stock_left, sold_in_window desc, item", search: ["item", "item_name", "category", "status"] },
  // On the running-out list, but not sold for so long that ordering may be a mistake.
  check_first:  { from: "v_order_advice", where: "advice = 'check first' and days_of_stock_left <= (select s.running_out_days from plumb.v_shop_settings s where s.shop = v_order_advice.shop)",
                  cols: `${ITEM}, in_stock, selling_speed, last_sale, status`, order: "status, pieces_at_risk desc, days_of_stock_left, sold_in_window desc, item", search: ["item", "item_name", "category"] },
  not_selling:  { from: "v_not_selling", cols: `${ITEM}, in_stock, last_sale, days_since_last_sale`, order: "in_stock desc, days_since_last_sale desc nulls first, item", search: ["item", "item_name", "category"] },
  selling_more: { from: "v_trend", where: "change > 0", cols: `${ITEM}, sold_this_window, sold_window_before, change`, order: "change desc, item", search: ["item", "item_name", "category"] },
  selling_less: { from: "v_trend", where: "change < 0", cols: `${ITEM}, sold_this_window, sold_window_before, change`, order: "change, item", search: ["item", "item_name", "category"] },
  items:        { from: "v_selling_speed", cols: `${ITEM}, in_stock, selling_speed, days_of_stock_left, status, last_sale`, order: "item_name, item", search: ["item", "item_name", "category", "status"],
                  groupBy: "coalesce(category, 'No category')", familyBy: "upper(split_part(btrim(item_name), ' ', 1))" },
  sales:        { from: "v_sales_register", cols: `date, document_no, ${ITEM}, line_type, quantity, channel, source_file, source_row`, ownerCols: "amount",   // money is for the owner
                  ownerTotal: "sum(case when line_type = 'return' then -amount else amount end)", filters: { type: "line_type = $", from: "date >= $::date", to: "date <= $::date", category: "coalesce(category, 'No category') = $" },
                  order: "date desc, document_no desc, source_row", search: ["item", "item_name", "document_no", "date::text", "source_file"],
                  groupBy: "coalesce(source_file, 'not recorded')" },
  purchases:    { from: "v_purchase_register", cols: `date, document_no, ${ITEM}, line_type, quantity, source_file, source_row`, filters: { type: "line_type = $", from: "date >= $::date", to: "date <= $::date", category: "coalesce(category, 'No category') = $" },
                  order: "date desc, document_no desc, source_row", search: ["item", "item_name", "document_no", "date::text", "source_file"],
                  groupBy: "coalesce(source_file, 'not recorded')" },
  stock:        { from: "v_stock_check", cols: CHECK, order: "item_name, item", search: ["item", "item_name", "category", "result"], ownerOnly: true },
  not_adding_up: { from: "v_stock_check", where: "result in ('does not add up', 'not on the stock list')", cols: CHECK, order: "abs(coalesce(difference, 0)) desc, item", search: ["item", "item_name"], ownerOnly: true },
  adjusted:     { from: "v_stock_check", where: "result = 'adds up after a manual adjustment'", cols: CHECK, order: "abs(adjustment_qty) desc, item", search: ["item", "item_name"], ownerOnly: true },
  top_sellers:  { from: "v_top_sellers", where: "sold_in_window > 0", cols: `${ITEM}, sold_in_window, times_sold_in_window, sold_since_start, times_sold_since_start, in_stock`,
                  order: "times_sold_in_window desc, sold_in_window desc, item", search: ["item", "item_name", "category"] },
  categories:   { from: "v_category_sales", cols: "category, unit, items, items_sold_in_window, sold_in_window, times_sold_in_window, sold_window_before, change",
                  order: "times_sold_in_window desc, category, unit", search: ["category", "unit"] },
  reorders:     { from: "v_reorder_history", cols: `${ITEM}, times_bought, bought, first_purchase, last_purchase, days_since_last_purchase, days_between_purchases, last_supplier, suppliers, in_stock`,
                  order: "last_purchase desc nulls last, item", search: ["item", "item_name", "category", "last_supplier"], ownerOnly: true },
  suppliers:    { from: "v_suppliers", cols: "supplier, purchases, items, only_source_items, first_purchase, last_purchase",
                  order: "purchases desc, supplier", search: ["supplier"], ownerOnly: true },
  prices:       { from: "v_price_list", cols: `${ITEM}, selling_price, in_stock, price_basis`, order: "item_name, item", search: ["item", "item_name", "category"] },
  files:        { from: "v_source_files", cols: "section, source_file, lines, documents, items, first_date, last_date, pieces, first_loaded, last_loaded, times_loaded",
                  order: "section desc, source_file", groupBy: "section || '/' || source_file" },
  file_loads:   { from: "v_file_loads", cols: "loaded_at, section, source_file, rows", order: "loaded_at desc", groupBy: "section || '/' || source_file" },
  learned:      { from: "v_learned", cols: "loaded_at, facts", order: "loaded_at desc" },
  loads:        { from: "v_loads", cols: "loaded_at, section, file, file_made_at, rows, latest", order: "loaded_at desc, section" },
};

/** The suggestions, most pressing first. Each is a list: its figures are the list's size and first row. The first
 *  few stand under the welcome on Ask Plumb, and all of them on the Suggestions page. */
export const SUGGESTED = ["to_order", "check_first", "not_adding_up", "selling_less", "not_selling", "adjusted", "selling_more"];
/** What each suggestion is about, in words for the assistant. */
export const SUGGESTION_ABOUT: Record<string, string> = {
  to_order: "items to order; first is the most pressing, with the quantity to order", check_first: "items low in stock that stopped selling: find out why before ordering",
  not_adding_up: "items where the records and the stock list disagree: count the shelf", selling_less: "items selling less than in the period before; first fell the most",
  not_selling: "items in stock with no sale in the look-back window; first has the most stock", adjusted: "items that match the stock list only after a manual adjustment",
  selling_more: "items selling more than in the period before; first rose the most", sales_behind: "days that the sales entered are behind the stock date",
};
/** Sales entered this many days behind the stock date are worth a suggestion of their own. */
export const SALES_BEHIND_DAYS = 3;

/** The lists the assistant may put on screen inside an answer. */
export const SHOWN_LISTS = ["items", "running_out", "not_selling", "selling_more", "selling_less", "top_sellers", "prices"];
