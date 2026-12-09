-- Views the owner would recognise. The assistant's tools read these and nothing else.
-- No view here shows money: revenue and margin stay locked until the shop's PPN basis is known.

-- Run this file again at any time. It drops and rebuilds every view, because Postgres cannot
-- change a view's columns in place, then gives the assistant's read-only login its access back.
drop view if exists plumb.v_shop_settings, plumb.v_stock_check, plumb.v_trend, plumb.v_not_selling,
  plumb.v_running_out, plumb.v_selling_speed, plumb.v_stock_on_hand, plumb.v_sales_by_month,
  plumb.v_sales_by_week, plumb.v_sales_by_day, plumb.v_sales_through, plumb.v_sales_lines, plumb.v_data_date, plumb.v_suggestions, plumb.v_items cascade;

-- The day the shop's data is good to: the date of its latest stock figures.
create or replace view plumb.v_data_date as
select shop, max(as_of) as data_date from plumb.stock group by shop;

-- The shop's items with accepted suggestions applied. Every other view reads items through this one.
-- A correction only applies while the shop's own value is still the one the suggestion was made about,
-- so if the shop fixes it at the source, the source wins.
create or replace view plumb.v_items as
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
  order by s.decided_at desc limit 1) u on true;

-- Suggestions with the item's name, for listing.
create or replace view plumb.v_suggestions as
select s.id, s.shop, s.item, i.item_name as original_name, s.field, s.kind, s.current_value, s.suggested_value,
       s.reason, s.found_by, s.status, s.decided_by, s.decided_at, s.created_at
from plumb.suggestions s
left join plumb.items i on i.shop = s.shop and i.item_code = s.item;

-- Sales as signed pieces: a return counts against the day it happened.
create or replace view plumb.v_sales_lines as
select s.shop, s.date, s.item, i.item_name, i.category, i.unit,
       case when s.line_type = 'return' then -s.quantity else s.quantity end as pieces
from plumb.sales s
join plumb.v_items i on i.shop = s.shop and i.item_code = s.item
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
select v.shop, v.item, v.item_name, v.category, v.sold_in_window as sold_this_window,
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
select r.shop, r.item, i.item_name, i.category,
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

-- How each shop's figures are defined, for the assistant to quote back.
create or replace view plumb.v_shop_settings as
select shop, speed_window_days, running_out_days, delivery_days, check_first_days from plumb.shops;

-- The views were rebuilt, so give the assistant's read-only login its access back, if it exists yet.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'plumb_reader') then
    grant select on plumb.v_items, plumb.v_suggestions, plumb.v_data_date, plumb.v_sales_lines, plumb.v_sales_through, plumb.v_sales_by_day,
      plumb.v_sales_by_week, plumb.v_sales_by_month, plumb.v_stock_on_hand, plumb.v_selling_speed,
      plumb.v_running_out, plumb.v_not_selling, plumb.v_trend, plumb.v_stock_check, plumb.v_shop_settings
      to plumb_reader;
  end if;
end $$;
