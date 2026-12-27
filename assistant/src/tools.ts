// The only things the assistant can do. Every tool reads one view, for one shop, and every call
// is checked against the caller's role and written to the audit log before any rows come back.
//
// The shop always comes from the session, never from the model, so a question cannot reach
// another shop's data whatever it says.
import { pool } from "./db.js";
import { LISTS, SALES_BEHIND_DAYS, SHOWN_LISTS, SUGGESTED, SUGGESTION_ABOUT } from "./lists.js";

export type Role = "owner" | "staff";
export interface Session {
  shop: string;
  actor: string;   // who is asking, for the log
  role: Role;
}

type Input = Record<string, unknown>;
interface ToolDef {
  name: string;
  description: string;
  roles: Role[];
  input_schema: {
    type: "object";
    properties: Record<string, unknown>;
    required: string[];
    additionalProperties: false;
  };
  run: (shop: string, input: Input, role: Role) => Promise<unknown[]>;
}

const MAX_ROWS = 50;
const WHOLE_GROUP = 12;   // a group this small is always given and named in full
const noInput = { type: "object" as const, properties: {}, required: [], additionalProperties: false as const };

async function rows(sql: string, params: unknown[]): Promise<unknown[]> {
  return (await pool.query(sql, params)).rows;
}

export const TOOLS: ToolDef[] = [
  {
    name: "shop_overview",
    description:
      "The date the stock figures are good to (data_date), the last day with a sale entered (sales_through), how the " +
      "figures are defined (look-back window for selling speed, delivery time for a reorder, the days-of-stock warning " +
      "line, and how long without a sale makes an item 'check first'), headline counts, and what is known about tax in " +
      "money figures: revenue_basis and price_basis are each 'includes PPN', 'excludes PPN' or 'unknown'. Call this first when unsure.",
    roles: ["owner", "staff"],
    input_schema: noInput,
    run: (shop) =>
      rows(
        `select d.data_date, t.sales_through, s.speed_window_days, s.delivery_days, s.running_out_days, s.check_first_days,
                (select sales_basis from plumb.v_money where shop = $1) as revenue_basis,
                (select price_basis from plumb.v_money where shop = $1) as price_basis,
                (select count(*)::int from plumb.v_stock_on_hand where shop = $1) as stock_items,
                (select count(*)::int from plumb.v_running_out where shop = $1) as running_out,
                (select count(*)::int from plumb.v_not_selling where shop = $1) as not_selling
         from plumb.v_shop_settings s
         join plumb.v_data_date d on d.shop = s.shop
         join plumb.v_sales_through t on t.shop = s.shop where s.shop = $1`,
        [shop],
      ),
  },
  {
    name: "todays_suggestions",
    description:
      "What needs attention today, across the whole shop: the same suggestions the welcome page shows, most pressing first. " +
      "Each row (kind 'suggestion') is one kind of problem: about says what it is, total how many items it covers, first " +
      "the item that matters most, with its figures. The last row (kind 'dates') says how fresh the data is. Use it for a broad question such " +
      "as what needs attention, what to look at, what is going on or where to start. For more on one of them, call the " +
      "tool for that subject. Staff do not get the ones about the stock records.",
    roles: ["owner", "staff"],
    input_schema: noInput,
    run: async (shop, _input, role) => {
      const names = SUGGESTED.filter((name) => !LISTS[name]!.ownerOnly || role === "owner");
      const [dates, ...lists] = await Promise.all([
        rows(`select d.data_date, t.sales_through, d.data_date - t.sales_through as days_behind
              from plumb.v_data_date d join plumb.v_sales_through t on t.shop = d.shop where d.shop = $1`, [shop]),
        ...names.map((name) => {
          const list = LISTS[name]!, cols = list.cols + (list.ownerCols && role === "owner" ? ", " + list.ownerCols : "");
          return rows(`select ${cols}, count(*) over ()::int as total from plumb.${list.from}
                       where shop = $1${list.where ? ` and ${list.where}` : ""} order by ${list.order} limit 1`, [shop]);
        }),
      ]);
      const say = (list: string, total: number, first: unknown) => ({ kind: "suggestion", list, about: SUGGESTION_ABOUT[list], total, first });
      const found = lists.flatMap((read, i) => {
        if (!read[0]) return [];
        const { total, ...first } = read[0] as { total: number };
        return [say(names[i]!, total, first)];
      });
      const fresh = dates[0] as { data_date: string; sales_through: string; days_behind: number } | undefined;
      if (!fresh) return found;
      const { days_behind, ...upTo } = fresh;
      return [...found, ...(days_behind >= SALES_BEHIND_DAYS ? [say("sales_behind", days_behind, upTo)] : []), { kind: "dates", ...upTo }];
    },
  },
  {
    name: "find_items",
    description:
      "Search the shop's items by part of a name, code or category. Returns item code, name, category, unit, " +
      "pieces in stock, selling speed in words, days of stock left and status. Use it to turn a name the owner says into an item code.",
    roles: ["owner", "staff"],
    input_schema: {
      type: "object",
      properties: { search: { type: "string", description: "Part of an item name, code or category" } },
      required: ["search"],
      additionalProperties: false,
    },
    run: (shop, input) =>
      rows(
        `select item, item_name, category, unit, in_stock, selling_speed, days_of_stock_left, status, last_sale
         from plumb.v_selling_speed
         where shop = $1 and (item_name ilike $2 or item ilike $2 or category ilike $2)
         order by sold_a_week desc limit ${MAX_ROWS}`,
        [shop, `%${String(input.search ?? "")}%`],
      ),
  },
  {
    name: "running_out",
    description:
      "Items at or below the shop's days-of-stock warning line, most sales at risk first. The first rows (kind 'count') " +
      "give the number of items on the whole list, then per status and per category; the rest (kind 'item') are the items. " +
      "status says what to do: 'out of stock' (nothing left), 'order now' (runs out before a reorder placed today could " +
      "arrive), 'order soon' (inside the warning line), 'check first' (no sale for a long time: find out why before " +
      "reordering). pieces_at_risk is what the shop would fail to sell while waiting for a reorder placed today. " +
      "Pass status or category to narrow the items. A narrowed group of 12 or fewer comes back whole, whatever the limit: " +
      "name them all. Otherwise limit keeps the list short. Plumb sees goods received, " +
      "not orders placed.",
    roles: ["owner", "staff"],
    input_schema: {
      type: "object",
      properties: {
        status: { type: ["string", "null"], enum: ["out of stock", "order now", "order soon", "check first", null], description: "One of: out of stock, order now, order soon, check first. null for all" },
        category: { type: ["string", "null"], description: "A category exactly as it appears in the counts, or null for all" },
        limit: { type: ["integer", "null"], description: "How many items to return, most sales at risk first. null for 5" },
      },
      required: ["status", "category", "limit"],
      additionalProperties: false,
    },
    run: (shop, input) => {
      const narrowed = input.status != null || input.category != null;
      const limit = Math.min(Math.max(Number(input.limit ?? 5) || 5, 1), MAX_ROWS);
      return rows(
        `(select 'count' as kind, 'whole list' as counted_by, 'all items' as value, count(*)::int as items
          from plumb.v_running_out where shop = $1)
         union all
         (select 'count', 'status', status, count(*)::int
          from plumb.v_running_out where shop = $1 group by status order by 4 desc)
         union all
         -- a category typed two ways, such as "Wall panel" and "WALL PANEL", is one group under its commonest spelling
         (select 'count', 'category', mode() within group (order by coalesce(category, 'no category')), count(*)::int
          from plumb.v_running_out where shop = $1 group by lower(btrim(coalesce(category, 'no category'))) order by 4 desc limit 20)`,
        [shop],
      ).then(async (counts) => {
        const items = await rows(
          `select 'item' as kind, item, item_name, category, unit, in_stock, status, selling_speed, days_of_stock_left,
                  pieces_at_risk, last_sale
           from plumb.v_running_out
           where shop = $1 and ($2::text is null or status = $2) and ($3::text is null or lower(btrim(coalesce(category, 'no category'))) = lower(btrim($3)))
           order by pieces_at_risk desc, days_of_stock_left, sold_in_window desc, item limit ${Math.max(limit, WHOLE_GROUP + 1)}`,
          [shop, input.status ?? null, input.category ?? null],
        );
        const whole = narrowed && items.length > 0 && items.length <= WHOLE_GROUP;
        const nothing = narrowed && items.length === 0;      // said outright, so an empty group is not mistaken for missing data
        if (nothing) return [...counts, { kind: "count", counted_by: "items that match this status and category", value: [input.status, input.category].filter(Boolean).join(", "), items: 0 }];
        return [...counts, ...(whole ? [{ kind: "count", counted_by: "this group, given in full: name every item", value: input.status ?? input.category, items: items.length }] : []),
          ...(whole ? items : items.slice(0, limit))];
      });
    },
  },
  {
    name: "order_advice",
    description:
      "What to order first and how many, worked out by a fixed rule: what the item sells during the delivery_days and the " +
      "order_covers_days after it, minus what is in stock, rounded up (suggested_order). With item_code null: how many " +
      "running-out items to order and how many to check first, in all and by status, then the ones to order, most sales at risk first. With an " +
      "item code from find_items: that item, even when it has enough stock. advice is 'order', 'check first' (stopped " +
      "selling: no quantity) or 'enough for now' (no quantity). at_least means the item is out of stock, so its speed may be " +
      "too low. one_sale_leads means one sale (biggest_sale) is more than half of what sold in the window, so the speed may be " +
      "too high. Plumb sees goods received, not orders placed. For the owner it adds the last order received; staff do not get it.",
    roles: ["owner", "staff"],
    input_schema: {
      type: "object",
      properties: {
        item_code: { type: ["string", "null"], description: "An item code from find_items, or null for what to order first" },
        limit: { type: ["integer", "null"], description: "How many items to return when item_code is null. null for 3" },
      },
      required: ["item_code", "limit"],
      additionalProperties: false,
    },
    run: async (shop, input, role) => {
      const cols = `'item' as kind, a.item, a.item_name, a.category, a.unit, a.in_stock, a.advice, a.suggested_order, a.at_least, a.selling_speed,
        a.sold_in_window, a.window_days, a.days_of_stock_left, a.delivery_days, a.order_covers_days, a.pieces_at_risk, a.last_sale,
        a.biggest_sale, a.one_sale_leads, t.sales_through${role === "owner" ? ", a.last_order_quantity, a.last_order_date, a.last_supplier" : ""}`;
      const from = "from plumb.v_order_advice a join plumb.v_sales_through t on t.shop = a.shop where a.shop = $1";
      if (input.item_code) return rows(`select ${cols} ${from} and a.item = $2`, [shop, input.item_code]);
      const limit = Math.min(Math.max(Number(input.limit ?? 3) || 3, 1), MAX_ROWS);
      return [
        ...(await rows(
          `select 'count' as kind, a.advice, coalesce(a.status, 'all of these') as status, count(*)::int as items
           from plumb.v_order_advice a join plumb.v_running_out r on r.shop = a.shop and r.item = a.item
           where a.shop = $1 group by grouping sets ((a.advice), (a.advice, a.status)) order by a.advice desc, items desc`, [shop])),
        ...(await rows(
          `select ${cols} ${from} and a.advice = 'order'
           order by a.pieces_at_risk desc, a.days_of_stock_left, a.sold_in_window desc, a.item limit ${limit}`, [shop])),
      ];
    },
  },
  {
    name: "not_selling",
    description:
      "Items in stock with no sale inside the shop's look-back window. The first row (kind 'count') gives the totals " +
      "for the whole list: how many items, and how many of them have no sale anywhere in the data. The rest (kind " +
      "'item') are at most 50 items, most stock first; last_sale is empty when the item never sold in the data. For only " +
      "the ones that never sold, call this with never_sold true instead of picking them out of an earlier list, which may be cut short.",
    roles: ["owner", "staff"],
    input_schema: {
      type: "object",
      properties: { never_sold: { type: ["boolean", "null"], description: "true for only the items with no sale anywhere in the data. null for all" } },
      required: ["never_sold"],
      additionalProperties: false,
    },
    run: async (shop, input) => [
      ...(await rows(
        `select 'count' as kind, count(*)::int as items, (count(*) filter (where last_sale is null))::int as never_sold
         from plumb.v_not_selling where shop = $1`,
        [shop],
      )),
      ...(await rows(
        `select 'item' as kind, item, item_name, category, unit, in_stock, last_sale, days_since_last_sale
         from plumb.v_not_selling where shop = $1${input.never_sold === true ? " and last_sale is null" : ""}
         order by in_stock desc, days_since_last_sale desc nulls first, item limit ${MAX_ROWS}`,
        [shop],
      )),
    ],
  },
  {
    name: "selling_trend",
    description:
      "Pieces sold in the latest window against the window before it, per item. direction 'up' gives the biggest " +
      "rises, 'down' the biggest falls.",
    roles: ["owner", "staff"],
    input_schema: {
      type: "object",
      properties: { direction: { type: "string", enum: ["up", "down"] } },
      required: ["direction"],
      additionalProperties: false,
    },
    run: (shop, input) =>
      rows(
        `select item, item_name, category, unit, sold_this_window, sold_window_before, change
         from plumb.v_trend where shop = $1 and change ${input.direction === "down" ? "< 0" : "> 0"}
         order by change ${input.direction === "down" ? "asc" : "desc"}, item limit 20`,
        [shop],
      ),
  },
  {
    name: "sales_over_time",
    description:
      "Pieces sold per day, week (starting Monday) or month, for the whole shop or for one item code. " +
      "Dates are inclusive, written YYYY-MM-DD. The first row (kind 'total') is the total for the whole range asked for: " +
      "use it for 'how many in all', never add the periods up yourself. Counts pieces, not money.",
    roles: ["owner", "staff"],
    input_schema: {
      type: "object",
      properties: {
        period: { type: "string", enum: ["day", "week", "month"] },
        item_code: { type: ["string", "null"], description: "An item code from find_items, or null for all items" },
        from: { type: "string", description: "First day, YYYY-MM-DD" },
        to: { type: "string", description: "Last day, YYYY-MM-DD" },
      },
      required: ["period", "item_code", "from", "to"],
      additionalProperties: false,
    },
    run: (shop, input) => {
      const period = ["day", "week", "month"].includes(String(input.period)) ? String(input.period) : "month";
      const isDate = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
      if (!isDate(input.from) || !isDate(input.to)) throw new Error("from and to must be dates written YYYY-MM-DD");
      return rows(
        `(select 'total' as kind, null::date as ${period}_starting, coalesce(sum(pieces), 0) as pieces
          from plumb.v_sales_lines
          where shop = $1 and date between $2 and $3 and ($4::text is null or item = $4))
         union all
         (select '${period}', date_trunc('${period}', date)::date, sum(pieces)
          from plumb.v_sales_lines
          where shop = $1 and date between $2 and $3 and ($4::text is null or item = $4)
          group by 2 order by 2 limit 400)`,
        [shop, input.from, input.to, input.item_code ?? null],
      );
    },
  },
  {
    name: "revenue_over_time",
    description:
      "Revenue in Rupiah per day, week (starting Monday) or month, for the whole shop or for one item code, with the " +
      "pieces sold beside it. The first row (kind 'total') is the total for the whole range asked for. Revenue is the amount on each sales line exactly as the shop's export gives it, after " +
      "line discount, returns taken off. basis says whether those amounts include PPN; when basis is 'unknown' " +
      "revenue is empty and locked. This is sales, not profit: Plumb holds no cost figures. Owner only.",
    roles: ["owner"],
    input_schema: {
      type: "object",
      properties: {
        period: { type: "string", enum: ["day", "week", "month"] },
        item_code: { type: ["string", "null"], description: "An item code from find_items, or null for all items" },
        from: { type: "string", description: "First day, YYYY-MM-DD" },
        to: { type: "string", description: "Last day, YYYY-MM-DD" },
      },
      required: ["period", "item_code", "from", "to"],
      additionalProperties: false,
    },
    run: (shop, input) => {
      const period = ["day", "week", "month"].includes(String(input.period)) ? String(input.period) : "month";
      const isDate = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
      if (!isDate(input.from) || !isDate(input.to)) throw new Error("from and to must be dates written YYYY-MM-DD");
      return rows(
        `(select 'total' as kind, null::date as ${period}_starting, sum(revenue) as revenue, coalesce(sum(pieces), 0) as pieces,
                 (select sales_basis from plumb.v_money where shop = $1) as basis
          from plumb.v_sales_lines
          where shop = $1 and date between $2 and $3 and ($4::text is null or item = $4))
         union all
         (select '${period}', date_trunc('${period}', date)::date, sum(revenue), sum(pieces),
                 (select sales_basis from plumb.v_money where shop = $1)
          from plumb.v_sales_lines
          where shop = $1 and date between $2 and $3 and ($4::text is null or item = $4)
          group by 2 order by 2 limit 400)`,
        [shop, input.from, input.to, input.item_code ?? null],
      );
    },
  },
  {
    name: "top_sellers",
    description:
      "The items that sold in the look-back window, best first, up to 20. times_sold_in_window is on how many separate " +
      "sales the item appeared (how often it sells); sold_in_window is the quantity in the item's own unit, returns taken " +
      "off. by 'times' ranks by how often, by 'pieces' by quantity. category narrows to one category, exactly as a tool " +
      "gave it, or null for all. total_items_sold is how many items sold at all in that group. Counts quantities, not money.",
    roles: ["owner", "staff"],
    input_schema: {
      type: "object",
      properties: {
        by: { type: "string", enum: ["times", "pieces"] },
        category: { type: ["string", "null"], description: "A category name from a tool result, or null for all" },
      },
      required: ["by", "category"],
      additionalProperties: false,
    },
    run: (shop, input) =>
      rows(
        `select item, item_name, category, unit, times_sold_in_window, sold_in_window, times_sold_since_start, sold_since_start,
                last_sale, in_stock, window_days, count(*) over ()::int as total_items_sold
         from plumb.v_top_sellers
         where shop = $1 and sold_in_window > 0 and ($2::text is null or coalesce(category, 'No category') = $2)
         order by ${input.by === "pieces" ? "sold_in_window desc, times_sold_in_window desc" : "times_sold_in_window desc, sold_in_window desc"}, item
         limit 20`,
        [shop, input.category ?? null],
      ),
  },
  {
    name: "category_sales",
    description:
      "Sales by category in the look-back window, busiest first. One row per category and unit, because quantities in " +
      "different units cannot be added up. items is how many items the category has, items_sold_in_window how many of " +
      "them sold, times_sold_in_window on how many separate sales, sold_in_window the quantity, sold_window_before the " +
      "quantity in the window before that, change the difference. Counts quantities, not money.",
    roles: ["owner", "staff"],
    input_schema: noInput,
    run: (shop) =>
      rows(
        `select category, unit, items, items_sold_in_window, times_sold_in_window, sold_in_window, sold_window_before, change
         from plumb.v_category_sales where shop = $1
         order by times_sold_in_window desc, category, unit limit ${MAX_ROWS}`,
        [shop],
      ),
  },
  {
    name: "reorder_history",
    description:
      "What the shop has bought, from its purchase documents (goods received, not orders placed). For one item code, or " +
      "with null the 20 items bought most recently. times_bought is the number of separate purchases, bought the quantity " +
      "with returns to the supplier taken off, days_between_purchases the average gap (empty when bought once), " +
      "days_since_last_purchase counts to the date of the stock figures, last_supplier who it last came from, suppliers " +
      "how many different ones. No prices: Plumb holds no cost figures. Owner only.",
    roles: ["owner"],
    input_schema: {
      type: "object",
      properties: { item_code: { type: ["string", "null"], description: "An item code from find_items, or null for the most recent purchases" } },
      required: ["item_code"],
      additionalProperties: false,
    },
    run: (shop, input) =>
      rows(
        `select item, item_name, category, unit, times_bought, bought, first_purchase, last_purchase, days_since_last_purchase,
                days_between_purchases, last_supplier, suppliers, in_stock
         from plumb.v_reorder_history where shop = $1 and ($2::text is null or item = $2)
         order by last_purchase desc nulls last, item limit 20`,
        [shop, input.item_code ?? null],
      ),
  },
  {
    name: "suppliers",
    description:
      "Who the shop buys from, most purchases first: the number of separate purchases, how many different items, how many " +
      "items only this supplier is recorded for (only_source_items), and the first and last purchase dates. It says how " +
      "much the shop relies on each supplier. It cannot say which is best: there are no prices, delivery times or quality " +
      "figures. Owner only.",
    roles: ["owner"],
    input_schema: noInput,
    run: (shop) =>
      rows(
        `select supplier, purchases, items, only_source_items, first_purchase, last_purchase
         from plumb.v_suppliers where shop = $1 order by purchases desc, supplier limit ${MAX_ROWS}`,
        [shop],
      ),
  },
  {
    name: "prices",
    description:
      "Selling prices in Rupiah, exactly as the shop's item list gives them, for items matching part of a name, code or " +
      "category. price_basis says whether those prices include PPN ('includes PPN', 'excludes PPN' or 'unknown'). " +
      "selling_price is empty when the item list has no price for the item. These are selling prices, never cost.",
    roles: ["owner", "staff"],
    input_schema: {
      type: "object",
      properties: { search: { type: "string", description: "Part of an item name, code or category" } },
      required: ["search"],
      additionalProperties: false,
    },
    run: (shop, input) =>
      rows(
        `select item, item_name, category, unit, selling_price, price_basis, in_stock,
                count(*) over ()::int as total_matching
         from plumb.v_price_list
         where shop = $1 and (item_name ilike $2 or item ilike $2 or category ilike $2)
         order by item_name, item limit 20`,
        [shop, `%${String(input.search ?? "")}%`],
      ),
  },
  {
    name: "show_list",
    description:
      "Put one of the app's own lists on the owner's screen, under your answer, as it looks on its page. Use it when they ask " +
      "to see, show, picture or screenshot items or a list. list is which one: items (every stock item with its stock, " +
      "speed and status), running_out, not_selling, selling_more, selling_less, top_sellers, prices. search narrows it to " +
      "part of an item name, code or category, or null for the whole list. Returns the total number of rows and the first " +
      "8, which are the rows the owner sees first. A total of 0 means nothing is shown.",
    roles: ["owner", "staff"],
    input_schema: {
      type: "object",
      properties: {
        list: { type: "string", enum: SHOWN_LISTS },
        search: { type: ["string", "null"], description: "Part of an item name, code or category, or null for all" },
      },
      required: ["list", "search"],
      additionalProperties: false,
    },
    // Reads the same definition as the page (lists.ts), so what the assistant is told is what the owner sees.
    run: async (shop, input) => {
      const name = String(input.list);
      const list = SHOWN_LISTS.includes(name) ? LISTS[name] : undefined;
      if (!list) throw new Error(`there is no list called ${name}`);
      const search = String(input.search ?? "").trim().slice(0, 100);
      const where = `where shop = $1${list.where ? ` and ${list.where}` : ""}` +
        (search ? ` and (${(list.search ?? []).map((c) => `${c} ilike $2`).join(" or ")})` : "");
      const params = search ? [shop, `%${search}%`] : [shop];
      const [count] = await rows(`select count(*)::int as total from plumb.${list.from} ${where}`, params) as { total: number }[];
      return [{ kind: "list on screen", list: name, search: search || null, total: count!.total },
        ...(await rows(`select ${list.cols} from plumb.${list.from} ${where} order by ${list.order} limit 8`, params))];
    },
  },
  {
    name: "stock_check",
    description:
      "Whether the books add up: opening + purchased - sold + adjustments against the stock list. Returns a count " +
      "per result (these counts cover every item), and up to 30 of the items that do not add up or that only add up " +
      "after a manual adjustment (write-offs), largest adjustment first. Quantities are in each item's own unit. Owner only.",
    roles: ["owner"],
    input_schema: noInput,
    run: (shop) =>
      rows(
        `select 'summary' as kind, result, count(*)::int as items, null as item, null as item_name,
                null as unit, null::numeric as adjustment_qty, null::numeric as expected, null::numeric as in_stock
         from plumb.v_stock_check where shop = $1 group by result
         union all
         (select 'item', result, null, item, item_name, unit, adjustment_qty, expected, in_stock
          from plumb.v_stock_check where shop = $1 and result <> 'adds up'
          order by (result = 'does not add up') desc, abs(adjustment_qty) desc limit 30)`,
        [shop],
      ),
  },
];

/** Check the role, write the audit entry, then run the tool. Returns text for the model. */
/** What is wrong with a tool's input, or null. Claude is held to the schema by its own API; other models and
 *  MCP clients are not, and a misspelt filter that was quietly ignored would answer a wider question than asked. */
export function inputProblem(schema: { properties?: unknown }, input: Input): string | null {
  const known = (schema.properties ?? {}) as Record<string, { type?: string | string[]; enum?: unknown[] }>;
  for (const [name, value] of Object.entries(input ?? {})) {
    const rule = known[name];
    if (!rule) return `there is no input called ${name}. Use only: ${Object.keys(known).join(", ") || "no inputs"}`;
    if (value === null || value === undefined) continue;
    if (rule.enum && !rule.enum.includes(value)) return `${name} must be one of: ${rule.enum.filter((v) => v !== null).join(", ")}`;
    const types = [rule.type ?? []].flat();
    const is = Number.isInteger(value) ? ["integer", "number"] : [Array.isArray(value) ? "array" : typeof value];
    if (types.length && !types.some((t) => is.includes(t))) return `${name} must be ${types.filter((t) => t !== "null").join(" or ")}`;
  }
  const missing = Object.entries(known).find(([name, rule]) => rule.type && ![rule.type].flat().includes("null") && (input?.[name] ?? null) === null);
  return missing ? `${missing[0]} is needed` : null;
}

/** Some models write the word "null" where they mean no filter. As a filter it matches nothing, so the answer would come out empty. */
export function withoutNullWords(schema: { properties?: unknown }, input: Input): Input {
  const known = (schema.properties ?? {}) as Record<string, { type?: string | string[] }>;
  return Object.fromEntries(Object.entries(input ?? {}).map(([name, value]) =>
    [name, typeof value === "string" && /^\s*(null|undefined)?\s*$/i.test(value) && [known[name]?.type ?? []].flat().includes("null") ? null : value]));
}

export async function callTool(session: Session, name: string, given: Input): Promise<{ text: string; isError: boolean; refused?: boolean; unknown?: boolean }> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { text: `There is no tool called ${name}. Call one of the tools you were given by its own name.`, isError: true, unknown: true };
  const input = withoutNullWords(tool.input_schema, given);

  const allowed = tool.roles.includes(session.role);
  const log = (rowCount: number | null) =>
    pool.query("select plumb.log_call($1, $2, $3, $4, $5::jsonb, $6, $7)", [
      session.shop, session.actor, session.role, name, JSON.stringify(input ?? {}), allowed, rowCount,
    ]);

  if (!allowed) {
    await log(null);
    return { text: `The ${session.role} role is not allowed to use ${name}. Say so plainly.`, isError: true, refused: true };
  }
  const problem = inputProblem(tool.input_schema, input);
  if (problem) {
    await log(null);
    return { text: `The tool was not run: ${problem}.`, isError: true };
  }
  try {
    const result = await tool.run(session.shop, input ?? {}, session.role);
    await log(result.length);            // if the log cannot be written, the rows are not returned
    return { text: JSON.stringify(result), isError: false };
  } catch (error) {
    await log(null);
    return { text: `The tool failed: ${(error as Error).message}`, isError: true };
  }
}
