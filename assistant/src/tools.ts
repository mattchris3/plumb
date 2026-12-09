// The only things the assistant can do. Every tool reads one view, for one shop, and every call
// is checked against the caller's role and written to the audit log before any rows come back.
//
// The shop always comes from the session, never from the model, so a question cannot reach
// another shop's data whatever it says.
import { pool } from "./db.js";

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
  run: (shop: string, input: Input) => Promise<unknown[]>;
}

const MAX_ROWS = 50;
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
      "line, and how long without a sale makes an item 'check first'), and headline counts. Call this first when unsure.",
    roles: ["owner", "staff"],
    input_schema: noInput,
    run: (shop) =>
      rows(
        `select d.data_date, t.sales_through, s.speed_window_days, s.delivery_days, s.running_out_days, s.check_first_days,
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
      "give the number of items per status and per category for the whole list; the rest (kind 'item') are the items. " +
      "status says what to do: 'out of stock' (nothing left), 'order now' (runs out before a reorder placed today could " +
      "arrive), 'order soon' (inside the warning line), 'check first' (no sale for a long time: find out why before " +
      "reordering). pieces_at_risk is what the shop would fail to sell while waiting for a reorder placed today. " +
      "Pass status or category to narrow the items, and limit to keep the list short. Plumb sees goods received, " +
      "not orders placed.",
    roles: ["owner", "staff"],
    input_schema: {
      type: "object",
      properties: {
        status: { type: ["string", "null"], description: "One of: out of stock, order now, order soon, check first. null for all" },
        category: { type: ["string", "null"], description: "A category exactly as it appears in the counts, or null for all" },
        limit: { type: ["integer", "null"], description: "How many items to return, most sales at risk first. null for 5" },
      },
      required: ["status", "category", "limit"],
      additionalProperties: false,
    },
    run: (shop, input) => {
      const limit = Math.min(Math.max(Number(input.limit ?? 5) || 5, 1), MAX_ROWS);
      return rows(
        `(select 'count' as kind, 'status' as counted_by, status as value, count(*)::int as items
          from plumb.v_running_out where shop = $1 group by status order by 4 desc)
         union all
         (select 'count', 'category', coalesce(category, 'no category'), count(*)::int
          from plumb.v_running_out where shop = $1 group by 3 order by 4 desc limit 20)`,
        [shop],
      ).then(async (counts) => [
        ...counts,
        ...(await rows(
          `select 'item' as kind, item, item_name, category, unit, in_stock, status, selling_speed, days_of_stock_left,
                  pieces_at_risk, last_sale
           from plumb.v_running_out
           where shop = $1 and ($2::text is null or status = $2) and ($3::text is null or category = $3)
           order by pieces_at_risk desc, days_of_stock_left, sold_in_window desc limit ${limit}`,
          [shop, input.status ?? null, input.category ?? null],
        )),
      ]);
    },
  },
  {
    name: "not_selling",
    description:
      "Items in stock with no sale inside the shop's look-back window. Longest without a sale first; " +
      "days_since_last_sale is empty when the item never sold in the data.",
    roles: ["owner", "staff"],
    input_schema: noInput,
    run: (shop) =>
      rows(
        `select item, item_name, category, unit, in_stock, last_sale, days_since_last_sale
         from plumb.v_not_selling where shop = $1
         order by days_since_last_sale desc nulls first, in_stock desc limit ${MAX_ROWS}`,
        [shop],
      ),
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
        `select item, item_name, category, sold_this_window, sold_window_before, change
         from plumb.v_trend where shop = $1 and change ${input.direction === "down" ? "< 0" : "> 0"}
         order by change ${input.direction === "down" ? "asc" : "desc"} limit 20`,
        [shop],
      ),
  },
  {
    name: "sales_over_time",
    description:
      "Pieces sold per day, week (starting Monday) or month, for the whole shop or for one item code. " +
      "Dates are inclusive, written YYYY-MM-DD. Counts pieces, not money.",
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
        `select date_trunc('${period}', date)::date as ${period}_starting, sum(pieces) as pieces
         from plumb.v_sales_lines
         where shop = $1 and date between $2 and $3 and ($4::text is null or item = $4)
         group by 1 order by 1 limit 400`,
        [shop, input.from, input.to, input.item_code ?? null],
      );
    },
  },
  {
    name: "stock_check",
    description:
      "Whether the books add up: opening + purchased - sold + adjustments against the stock list. Returns a count " +
      "per result, and the items that do not add up or that only add up after a manual adjustment (write-offs), " +
      "largest adjustment first. Owner only.",
    roles: ["owner"],
    input_schema: noInput,
    run: (shop) =>
      rows(
        `select 'summary' as kind, result, count(*)::int as items, null as item, null as item_name,
                null::numeric as adjustment_qty, null::numeric as expected, null::numeric as in_stock
         from plumb.v_stock_check where shop = $1 group by result
         union all
         (select 'item', result, null, item, item_name, adjustment_qty, expected, in_stock
          from plumb.v_stock_check where shop = $1 and result <> 'adds up'
          order by (result = 'does not add up') desc, abs(adjustment_qty) desc limit 30)`,
        [shop],
      ),
  },
];

/** Check the role, write the audit entry, then run the tool. Returns text for the model. */
export async function callTool(session: Session, name: string, input: Input): Promise<{ text: string; isError: boolean }> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { text: `There is no tool called ${name}.`, isError: true };

  const allowed = tool.roles.includes(session.role);
  const log = (rowCount: number | null) =>
    pool.query("select plumb.log_call($1, $2, $3, $4, $5::jsonb, $6, $7)", [
      session.shop, session.actor, session.role, name, JSON.stringify(input ?? {}), allowed, rowCount,
    ]);

  if (!allowed) {
    await log(null);
    return { text: `The ${session.role} role is not allowed to use ${name}. Say so plainly.`, isError: true };
  }
  try {
    const result = await tool.run(session.shop, input ?? {});
    await log(result.length);            // if the log cannot be written, the rows are not returned
    return { text: JSON.stringify(result), isError: false };
  } catch (error) {
    await log(null);
    return { text: `The tool failed: ${(error as Error).message}`, isError: true };
  }
}
