-- Views the owner would recognise. The assistant's tools read these and nothing else.
-- Money: sale amounts are shown only once every sales line says whether it includes PPN (v_money).
-- Cost never reaches the database, so no view shows margin or stock value.

-- Run this file again at any time. It drops and rebuilds every view, because Postgres cannot
-- change a view's columns in place, then gives the assistant's read-only login its access back.
drop view if exists plumb.v_price_list, plumb.v_suppliers, plumb.v_reorder_history, plumb.v_category_sales, plumb.v_top_sellers, plumb.v_sales_windows,
  plumb.v_shop_words, plumb.v_order_advice, plumb.v_loads, plumb.v_learned, plumb.v_file_loads, plumb.v_source_files, plumb.v_purchase_register, plumb.v_sales_register, plumb.v_shop_settings, plumb.v_stock_check, plumb.v_trend, plumb.v_not_selling,
  plumb.v_running_out, plumb.v_selling_speed, plumb.v_stock_on_hand, plumb.v_sales_by_month,
  plumb.v_sales_by_week, plumb.v_sales_by_day, plumb.v_sales_through, plumb.v_sales_lines, plumb.v_data_date, plumb.v_suggestions, plumb.v_items, plumb.v_money cascade;

-- The day the shop's data is good to: the date of its latest stock figures.
create or replace view plumb.v_data_date as
select shop, max(as_of) as data_date from plumb.stock group by shop;

-- The shop's items with accepted suggestions applied. Every other view reads items through this one.
-- A correction only applies while the shop's own value is still the one the suggestion was made about,
-- so if the shop fixes it at the source, the source wins.
-- A category typed two ways, such as "Wall panel" and "WALL PANEL", is one category under its commonest spelling, so that
-- totals per category are whole. Only capitals and spaces are looked past: "Wallboard" stays a category of its own.
-- original_category keeps what the shop's file says.
create or replace view plumb.v_items as
with corrected as (
select i.shop, i.item_code, i.item_kind, i.selling_price,
       coalesce(n.suggested_value, i.item_name) as item_name,
       coalesce(c.suggested_value, i.category)  as category,
       coalesce(u.suggested_value, i.unit)      as unit,
       i.item_name as original_name, i.category as original_category, i.unit as original_unit
from plumb.items i
left join lateral (select suggested_value from plumb.suggestions s
  where s.shop = i.shop and s.item = i.item_code and s.field = 'item_name' and s.status = 'accepted'
    and s.suggested_value is not null and s.current_value is not distinct from i.item_name
  order by s.decided_at desc limit 1) n on true
left join lateral (select suggested_value from plumb.suggestions s
  where s.shop = i.shop and s.item = i.item_code and s.field = 'category' and s.status = 'accepted'
    and s.suggested_value is not null and s.current_value is not distinct from i.category
  order by s.decided_at desc limit 1) c on true
left join lateral (select suggested_value from plumb.suggestions s
  where s.shop = i.shop and s.item = i.item_code and s.field = 'unit' and s.status = 'accepted'
    and s.suggested_value is not null and s.current_value is not distinct from i.unit
  order by s.decided_at desc limit 1) u on true
), spelled as (
  select shop, lower(regexp_replace(btrim(category), '\s+', ' ', 'g')) as same, regexp_replace(btrim(category), '\s+', ' ', 'g') as category, count(*) as items
  from corrected where btrim(category) <> '' group by 1, 2, 3
), usual as (
  select distinct on (shop, same) shop, same, category from spelled order by shop, same, items desc, category = upper(category), category
)
select c.shop, c.item_code, c.item_kind, c.selling_price, c.item_name, coalesce(w.category, c.category) as category, c.unit,
       c.original_name, c.original_category, c.original_unit
from corrected c
left join usual w on w.shop = c.shop and w.same = lower(regexp_replace(btrim(c.category), '\s+', ' ', 'g'));

-- The shop's own words that are switched on. holds: the item still has the name it had when the owner said yes. A code can
-- be given to another product, and then the word must not follow it there by itself.
create or replace view plumb.v_shop_words as
select n.id, n.shop, n.kind, n.said, n.item, n.item_name, i.item_name as name_now, n.learned_at,
       coalesce(lower(regexp_replace(btrim(i.item_name), '\s+', ' ', 'g')) = lower(regexp_replace(btrim(n.item_name), '\s+', ' ', 'g')), false) as holds
from plumb.shop_notes n
left join plumb.v_items i on i.shop = n.shop and i.item_code = n.item
where n.ended_at is null;

-- Suggestions with the item's name, for listing.
create or replace view plumb.v_suggestions as
select s.id, s.shop, s.item, i.item_name as original_name, s.field, s.kind, s.current_value, s.suggested_value,
       s.reason, s.found_by, s.status, s.decided_by, s.decided_at, s.created_at
from plumb.suggestions s
left join plumb.items i on i.shop = s.shop and i.item_code = s.item;

-- What Plumb knows about tax in the shop's money figures. Sale amounts are usable only when every
-- sales line agrees: all include PPN, or none do. One unknown line, or a mix, keeps revenue locked.
create or replace view plumb.v_money as
select h.shop,
       case when count(s.*) = 0 then 'unknown'
            when bool_and(s.amount_includes_ppn = 'yes') then 'includes PPN'
            when bool_and(s.amount_includes_ppn = 'no') then 'excludes PPN'
            else 'unknown' end as sales_basis,
       case h.prices_include_ppn when 'yes' then 'includes PPN' when 'no' then 'excludes PPN' else 'unknown' end as price_basis
from plumb.shops h left join plumb.sales s on s.shop = h.shop
group by h.shop, h.prices_include_ppn;

-- Sales as signed pieces: a return counts against the day it happened. revenue is the line's amount
-- exactly as the shop's export gives it, signed the same way, and empty while the tax basis is unknown.
create or replace view plumb.v_sales_lines as
select s.shop, s.date, s.item, i.item_name, i.category, i.unit,
       case when s.line_type = 'return' then -s.quantity else s.quantity end as pieces,
       case when m.sales_basis = 'unknown' then null
            when s.line_type = 'return' then -s.amount else s.amount end as revenue
from plumb.sales s
join plumb.v_items i on i.shop = s.shop and i.item_code = s.item
join plumb.v_money m on m.shop = s.shop
where i.item_kind = 'stock';

create or replace view plumb.v_sales_by_day as
select shop, item, item_name, date as day, sum(pieces) as pieces
from plumb.v_sales_lines group by shop, item, item_name, date;

-- Weeks start on Monday.
create or replace view plumb.v_sales_by_week as
select shop, item, item_name, date_trunc('week', date)::date as week_starting, sum(pieces) as pieces
from plumb.v_sales_lines group by shop, item, item_name, date_trunc('week', date);

create or replace view plumb.v_sales_by_month as
select shop, item, item_name, date_trunc('month', date)::date as month_starting, sum(pieces) as pieces
from plumb.v_sales_lines group by shop, item, item_name, date_trunc('month', date);

create or replace view plumb.v_stock_on_hand as
select st.shop, st.item, i.item_name, i.category, i.unit, st.quantity as in_stock, st.as_of, st.count_type
from plumb.stock st
join plumb.v_data_date d on d.shop = st.shop and d.data_date = st.as_of
join plumb.v_items i on i.shop = st.shop and i.item_code = st.item
where i.item_kind = 'stock';

-- The last day that has a sale entered. Selling speed is measured up to this day, not up to the
-- stock date: days after it hold no sales yet, and counting them would make every item look slower.
create or replace view plumb.v_sales_through as
select d.shop, coalesce(max(s.date), d.data_date) as sales_through
from plumb.v_data_date d
left join plumb.v_sales_lines s on s.shop = d.shop and s.date <= d.data_date
group by d.shop, d.data_date;

-- How fast each item sells over the shop's window, how long its stock lasts at that rate,
-- and what to do about it.
--   pieces_at_risk  pieces the shop would fail to sell if it reordered today: the days between
--                   the stock running out and the reorder arriving, at the item's selling speed
--   status          out of stock / check first (no sale for longer than check_first_days, so find out
--                   why before reordering) / order now (runs out before a reorder could arrive) /
--                   order soon (inside the warning line) / fine
create or replace view plumb.v_selling_speed as
with base as (
  select h.shop, h.item, h.item_name, h.category, h.unit, h.in_stock, h.as_of,
         coalesce(w.pieces, 0) as sold_in_window,
         sh.speed_window_days as window_days, sh.delivery_days, sh.running_out_days, sh.check_first_days,
         t.sales_through, l.last_sale
  from plumb.v_stock_on_hand h
  join plumb.shops sh on sh.shop = h.shop
  join plumb.v_sales_through t on t.shop = h.shop
  left join lateral (
    select sum(pieces) as pieces from plumb.v_sales_lines s
    where s.shop = h.shop and s.item = h.item
      and s.date > t.sales_through - sh.speed_window_days and s.date <= t.sales_through) w on true
  left join lateral (
    select max(date) as last_sale from plumb.v_sales_lines s
    where s.shop = h.shop and s.item = h.item and s.pieces > 0 and s.date <= t.sales_through) l on true
), worked as (
  select *,
         round(sold_in_window * 7.0 / window_days, 1) as sold_a_week,
         case when sold_in_window > 0 then floor(in_stock * window_days / sold_in_window)::integer end as days_of_stock_left,
         sales_through - last_sale as days_since_last_sale
  from base
)
select shop, item, item_name, category, unit, in_stock, sold_in_window, window_days, sold_a_week,
       -- Selling speed in words. Below one a week a rate like "0.2 a week" means little, so say what was counted.
       case when sold_in_window <= 0 then 'none in ' || window_days || ' days'
            when sold_a_week >= 1 then 'about ' || round(sold_a_week) || ' ' || coalesce(unit, 'pieces') || ' a week'
            else regexp_replace(sold_in_window::text, '\.0+$', '') || ' ' || coalesce(unit, 'pieces') || ' in ' || window_days || ' days' end as selling_speed,
       days_of_stock_left, last_sale, days_since_last_sale,
       case when days_of_stock_left is not null and days_of_stock_left < delivery_days
            then round(sold_in_window::numeric / window_days * (delivery_days - days_of_stock_left)) else 0 end as pieces_at_risk,
       case when in_stock <= 0 then 'out of stock'
            when days_since_last_sale > check_first_days then 'check first'
            when days_of_stock_left <= delivery_days then 'order now'
            when days_of_stock_left <= running_out_days then 'order soon'
            else 'fine' end as status
from worked;

create or replace view plumb.v_running_out as
select v.* from plumb.v_selling_speed v
join plumb.shops sh on sh.shop = v.shop
where v.days_of_stock_left is not null and v.days_of_stock_left <= sh.running_out_days;

-- In stock, and nothing sold in the window.
create or replace view plumb.v_not_selling as
select * from plumb.v_selling_speed where in_stock > 0 and sold_in_window <= 0;

-- This window against the one before it.
create or replace view plumb.v_trend as
select v.shop, v.item, v.item_name, v.category, v.unit, v.sold_in_window as sold_this_window,
       coalesce(p.pieces, 0) as sold_window_before,
       v.sold_in_window - coalesce(p.pieces, 0) as change
from plumb.v_selling_speed v
join plumb.v_sales_through t on t.shop = v.shop
left join lateral (
  select sum(pieces) as pieces from plumb.v_sales_lines s
  where s.shop = v.shop and s.item = v.item
    and s.date > t.sales_through - 2 * v.window_days and s.date <= t.sales_through - v.window_days) p on true;

-- Do the books add up? Expected = opening + purchased - sold + adjustments, against what the stock list says.
create or replace view plumb.v_stock_check as
select r.shop, r.item, i.item_name, i.category, i.unit,
       r.opening_qty, r.purchased_qty, r.sold_qty, r.adjustment_qty,
       r.opening_qty + r.purchased_qty - r.sold_qty + r.adjustment_qty as expected,
       h.in_stock,
       h.in_stock - (r.opening_qty + r.purchased_qty - r.sold_qty + r.adjustment_qty) as difference,
       case when h.in_stock is null then 'not on the stock list'
            when h.in_stock <> r.opening_qty + r.purchased_qty - r.sold_qty + r.adjustment_qty then 'does not add up'
            when r.adjustment_qty <> 0 then 'adds up after a manual adjustment'
            else 'adds up' end as result
from plumb.stock_rollforward r
join plumb.v_items i on i.shop = r.shop and i.item_code = r.item
left join plumb.v_stock_on_hand h on h.shop = r.shop and h.item = r.item and h.as_of = r.period_to
where i.item_kind = 'stock';

-- The registers the Data pages show: one row per line, with the file and row it came from, so any
-- figure can be followed back to the shop's own export. The amount is as the export gives it, and
-- empty while the tax basis is unknown.
create or replace view plumb.v_sales_register as
select s.shop, s.date, s.document_no, s.item, i.item_name, i.category, i.unit, s.line_type,
       s.quantity, case when m.sales_basis = 'unknown' then null else s.amount end as amount,
       s.channel, s.source_file, s.source_row
from plumb.sales s
join plumb.v_items i on i.shop = s.shop and i.item_code = s.item
join plumb.v_money m on m.shop = s.shop;

create or replace view plumb.v_purchase_register as
select p.shop, p.date, p.document_no, p.item, i.item_name, i.category, i.unit, p.line_type,
       p.quantity, p.source_file, p.source_row
from plumb.purchases p
join plumb.v_items i on i.shop = p.shop and i.item_code = p.item;

-- What each of the shop's own files added: lines, documents, the dates covered and the pieces.
create or replace view plumb.v_source_files as
with f as (
  select shop, 'sales' as section, coalesce(source_file, 'not recorded') as source_file, count(*)::int as lines,
         count(distinct document_no)::int as documents, count(distinct item)::int as items, min(date) as first_date, max(date) as last_date,
         sum(case when line_type = 'return' then -quantity else quantity end) as pieces
  from plumb.sales group by 1, 2, 3
  union all
  select shop, 'purchases', coalesce(source_file, 'not recorded'), count(*)::int, count(distinct document_no)::int, count(distinct item)::int,
         min(date), max(date), sum(case when line_type = 'return' then -quantity else quantity end)
  from plumb.purchases group by 1, 2, 3
), l as (
  select shop, section, source_file, min(loaded_at) as first_loaded, max(loaded_at) as last_loaded, count(*)::int as times_loaded
  from plumb.file_loads group by 1, 2, 3
)
select f.*, l.first_loaded, l.last_loaded, coalesce(l.times_loaded, 0) as times_loaded
from f left join l using (shop, section, source_file);

-- Every time each of the shop's own files was loaded, and how many lines it put in that time.
create or replace view plumb.v_file_loads as
select shop, loaded_at, section, source_file, rows from plumb.file_loads;

-- What each load changed, newest first on the page.
create or replace view plumb.v_learned as
select shop, loaded_at, facts from plumb.learned;

-- Every load, newest first, with what it put in.
create or replace view plumb.v_loads as
select shop, loaded_at, section, file, file_made_at, rows,
       loaded_at = max(loaded_at) over (partition by shop) as latest
from plumb.loads;

-- How each shop's figures are defined, for the assistant to quote back.
create or replace view plumb.v_shop_settings as
select shop, speed_window_days, running_out_days, delivery_days, check_first_days, order_covers_days from plumb.shops;

-- ---------------------------------------------------------------- Sellers, buying and prices
-- Sales lines with the document they were on, over the same window as selling speed: the latest
-- speed_window_days up to the last day with a sale entered, and the same number of days before that.
-- "Times sold" counts separate sales documents, so it can be compared across items sold in different units.
create or replace view plumb.v_sales_windows as
select s.shop, s.item, i.item_name, i.category, i.unit, s.document_no, s.date,
       case when s.line_type = 'return' then -s.quantity else s.quantity end as pieces,
       s.line_type,
       case when s.date > t.sales_through - sh.speed_window_days and s.date <= t.sales_through then 'this'
            when s.date > t.sales_through - 2 * sh.speed_window_days and s.date <= t.sales_through - sh.speed_window_days then 'before'
       end as period,
       sh.speed_window_days as window_days
from plumb.sales s
join plumb.v_items i on i.shop = s.shop and i.item_code = s.item
join plumb.shops sh on sh.shop = s.shop
join plumb.v_sales_through t on t.shop = s.shop
where i.item_kind = 'stock' and s.date <= t.sales_through;

-- Top sellers: every item sold in the window, with how much and on how many separate sales.
create or replace view plumb.v_top_sellers as
select w.shop, w.item, w.item_name, w.category, w.unit,
       coalesce(sum(w.pieces) filter (where w.period = 'this'), 0) as sold_in_window,
       count(distinct w.document_no) filter (where w.period = 'this' and w.line_type = 'sale')::int as times_sold_in_window,
       sum(w.pieces) as sold_since_start,
       count(distinct w.document_no) filter (where w.line_type = 'sale')::int as times_sold_since_start,
       max(w.date) filter (where w.line_type = 'sale') as last_sale,
       max(w.window_days) as window_days,
       h.in_stock
from plumb.v_sales_windows w
left join plumb.v_stock_on_hand h on h.shop = w.shop and h.item = w.item
group by w.shop, w.item, w.item_name, w.category, w.unit, h.in_stock;

-- Sales by category: one row per category and unit, because pieces in different units cannot be added up.
create or replace view plumb.v_category_sales as
with items as (
  select shop, coalesce(category, 'No category') as category, coalesce(unit, 'no unit') as unit, item_code
  from plumb.v_items where item_kind = 'stock'
)
select i.shop, i.category, i.unit,
       count(distinct i.item_code)::int as items,
       count(distinct w.item) filter (where w.period = 'this' and w.pieces > 0)::int as items_sold_in_window,
       coalesce(sum(w.pieces) filter (where w.period = 'this'), 0) as sold_in_window,
       count(distinct w.document_no) filter (where w.period = 'this' and w.line_type = 'sale')::int as times_sold_in_window,
       coalesce(sum(w.pieces) filter (where w.period = 'before'), 0) as sold_window_before,
       coalesce(sum(w.pieces) filter (where w.period = 'this'), 0) - coalesce(sum(w.pieces) filter (where w.period = 'before'), 0) as change
from items i
left join plumb.v_sales_windows w on w.shop = i.shop and w.item = i.item_code
group by i.shop, i.category, i.unit;

-- Reorder history: for every stock item ever bought, how often, how much, when last, and from whom.
-- "Days since" counts to the date of the stock figures. Returns to the supplier count against what was bought.
create or replace view plumb.v_reorder_history as
with p as (
  select p.shop, p.item, p.date, p.document_no, p.line_type,
         coalesce(nullif(btrim(p.supplier, E' \t\r\n\u00a0'), ''), 'Not recorded') as supplier,
         case when p.line_type = 'return' then -p.quantity else p.quantity end as pieces
  from plumb.purchases p
), per_item as (
  select shop, item,
         count(distinct document_no) filter (where line_type = 'purchase')::int as times_bought,
         sum(pieces) as bought,
         min(date) filter (where line_type = 'purchase') as first_purchase,
         max(date) filter (where line_type = 'purchase') as last_purchase,
         count(distinct supplier) filter (where line_type = 'purchase')::int as suppliers
  from p group by shop, item
)
select r.shop, r.item, i.item_name, i.category, i.unit, r.times_bought, r.bought, r.first_purchase, r.last_purchase,
       d.data_date - r.last_purchase as days_since_last_purchase,
       case when r.times_bought > 1 then round((r.last_purchase - r.first_purchase)::numeric / (r.times_bought - 1)) end as days_between_purchases,
       r.suppliers,
       (select p.supplier from p where p.shop = r.shop and p.item = r.item and p.line_type = 'purchase'
        order by p.date desc, p.document_no desc limit 1) as last_supplier,
       h.in_stock
from per_item r
join plumb.v_items i on i.shop = r.shop and i.item_code = r.item
left join plumb.v_data_date d on d.shop = r.shop
left join plumb.v_stock_on_hand h on h.shop = r.shop and h.item = r.item
where i.item_kind = 'stock' and r.times_bought > 0;

-- Who the shop buys from. "Only source" counts items this supplier is the only one recorded for.
-- Business names only, as they appear on the purchase documents, with stray spaces taken off. No prices.
-- Purchases, items and dates count purchase lines; a return to the supplier does not make it a source.
create or replace view plumb.v_suppliers as
with p as (
  select p.shop, coalesce(nullif(btrim(p.supplier, E' \t\r\n\u00a0'), ''), 'Not recorded') as supplier, p.item, p.document_no, p.date, p.line_type
  from plumb.purchases p
  join plumb.v_items i on i.shop = p.shop and i.item_code = p.item
  where i.item_kind = 'stock'
), sources as (
  select shop, item, count(distinct supplier) as n from p where line_type = 'purchase' group by shop, item
)
select p.shop, p.supplier,
       count(distinct p.document_no) filter (where p.line_type = 'purchase')::int as purchases,
       count(distinct p.item) filter (where p.line_type = 'purchase')::int as items,
       count(distinct p.item) filter (where p.line_type = 'purchase' and s.n = 1)::int as only_source_items,
       min(p.date) filter (where p.line_type = 'purchase') as first_purchase,
       max(p.date) filter (where p.line_type = 'purchase') as last_purchase
from p left join sources s on s.shop = p.shop and s.item = p.item
group by p.shop, p.supplier
having count(*) filter (where p.line_type = 'purchase') > 0;

-- What to order, and how many. One row per stock item.
--   advice           check first (no sale for longer than check_first_days, or none in the window: find out why,
--                    no quantity) / order (inside the warning line) / enough for now
--   suggested_order  what the item sells during the delivery and the order_covers_days after it, minus what is
--                    on the shelf, rounded up. Stock below zero counts as none.
--   at_least         the item is out of stock now, so days without stock may have held its sales down
--   biggest_sale     the most sold on one document in the window; one_sale_leads when that is over half of it all
--   last_order_*     the newest purchase received; Plumb does not see orders placed
create or replace view plumb.v_order_advice as
select v.shop, v.item, v.item_name, v.category, v.unit, v.in_stock, v.status, v.selling_speed, v.sold_in_window, v.window_days,
       v.days_of_stock_left, v.pieces_at_risk, v.last_sale, v.days_since_last_sale, sh.delivery_days, sh.order_covers_days, a.advice,
       case when a.advice = 'order' then nullif(greatest(ceil(
         v.sold_in_window::numeric * (sh.delivery_days + sh.order_covers_days) / v.window_days - greatest(v.in_stock, 0)), 0), 0) end as suggested_order,
       a.advice = 'order' and v.in_stock <= 0 as at_least,
       b.biggest_sale, coalesce(b.biggest_sale * 2 > v.sold_in_window and v.sold_in_window > 0, false) as one_sale_leads,
       l.last_order_quantity, l.last_order_date, l.last_supplier
from plumb.v_selling_speed v
join plumb.shops sh on sh.shop = v.shop
join plumb.v_sales_through t on t.shop = v.shop
cross join lateral (
  select case when v.sold_in_window <= 0 or v.days_since_last_sale > sh.check_first_days then 'check first'
              when v.days_of_stock_left <= sh.running_out_days then 'order'
              else 'enough for now' end as advice) a
left join lateral (
  select max(pieces) as biggest_sale from (
    select sum(quantity) as pieces from plumb.sales s
    where s.shop = v.shop and s.item = v.item and s.line_type = 'sale'
      and s.date > t.sales_through - v.window_days and s.date <= t.sales_through
    group by s.document_no) d) b on true
left join lateral (
  select sum(p.quantity) as last_order_quantity, p.date as last_order_date,
         coalesce(max(nullif(btrim(p.supplier, E' \t\r\n\u00a0'), '')), 'Not recorded') as last_supplier
  from plumb.purchases p
  where p.shop = v.shop and p.item = v.item and p.line_type = 'purchase'
  group by p.date, p.document_no order by p.date desc, p.document_no desc limit 1) l on true;

-- Price list: the selling price exactly as the shop's item list gives it, with what the owner has
-- said about PPN in those prices (price_basis), so the page can say it.
create or replace view plumb.v_price_list as
select i.shop, i.item_code as item, i.item_name, i.category, i.unit, i.selling_price, h.in_stock, m.price_basis
from plumb.v_items i
join plumb.v_money m on m.shop = i.shop
left join plumb.v_stock_on_hand h on h.shop = i.shop and h.item = i.item_code
where i.item_kind = 'stock';

-- The views were rebuilt, so give the assistant's read-only login its access back, if it exists yet.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'plumb_reader') then
    grant select on plumb.v_money, plumb.v_items, plumb.v_suggestions, plumb.v_data_date, plumb.v_sales_lines, plumb.v_sales_through, plumb.v_sales_by_day,
      plumb.v_sales_by_week, plumb.v_sales_by_month, plumb.v_stock_on_hand, plumb.v_selling_speed,
      plumb.v_running_out, plumb.v_not_selling, plumb.v_trend, plumb.v_stock_check, plumb.v_shop_settings,
      plumb.v_sales_register, plumb.v_purchase_register, plumb.v_source_files, plumb.v_file_loads, plumb.v_learned, plumb.v_loads,
      plumb.v_sales_windows, plumb.v_top_sellers, plumb.v_category_sales, plumb.v_reorder_history, plumb.v_suppliers, plumb.v_price_list, plumb.v_order_advice, plumb.v_shop_words
      to plumb_reader;
  end if;
  if exists (select 1 from pg_roles where rolname = 'plumb_web') then      -- the web app's login, see db/make_logins.py
    grant select on all tables in schema plumb to plumb_web;
  end if;
end $$;
