// The Plumb interface. No framework and no build step: a sidebar of pages in groups, a top bar, and one
// function per page. Nothing here works out a figure. Every number shown comes from the server, which
// gets it from the same checked tools the assistant uses.
import { S, say, unsay, localise, LANGUAGE, LANGUAGES, LOCALE, MONTHS, chooseLanguage } from "./strings.js";

document.documentElement.lang = LANGUAGE;
document.getElementById("doors").setAttribute("aria-label", S.top.sections);
document.getElementById("chat").setAttribute("aria-label", S.top.assistant);

const wrap = document.getElementById("wrap");
const page = document.getElementById("page");
const doors = document.getElementById("doors");
const topbar = document.getElementById("topbar");
const chat = document.getElementById("chat");
const modal = document.getElementById("modal");
let shop = null;                       // who is asking and how fresh the data is, loaded once
let chatOpen = false;                  // the assistant panel stays open while moving between pages
const newTalk = () => ({ conversation: null, exchanges: [], busy: false, kept: false, redraw: null });
const talk = newTalk();      // the conversation on Ask Plumb and in the side panel
let opened = newTalk();      // the one open on the Sessions page, kept apart so opening it never replaces the other

/** Build an element. Text always goes in as text, never as markup, so nothing from the data can run. */
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "on") for (const [event, fn] of Object.entries(value)) node.addEventListener(event, fn);
    else if (value !== null && value !== undefined && value !== false) node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child);
  return node;
}

/** On the web, a request after the sign-in ran out is sent on to the sign-in page, which only a whole page can show. */
function signedIn(response) { if (response.type === "opaqueredirect" || response.status === 401) throw new Error(S.signInAgain); }

async function api(path, send) {
  const response = await fetch(path, send ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(send), redirect: "manual" } : { redirect: "manual" });
  signedIn(response);
  const data = localise(await response.json().catch(() => ({})));
  if (!response.ok) throw new Error(data.error || S.failed);
  return data;
}
const tool = (name, input = {}) => api("/api/tool", { name, input }).then((r) => r.rows);

function day(iso) {
  if (!iso) return "";
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
const number = (n) => Number(n).toLocaleString(LOCALE, { maximumFractionDigits: 1 });
const qty = (n, unit) => `${number(n)}${unit ? " " + unit : ""}`;
const freshness = () => shop?.overview ? S.freshness({ stock: day(shop.overview.data_date), sales: day(shop.overview.sales_through) }) : "";

/** A status in a small outlined label. Its colour says how urgent it is; the words say what it is. */
const TONES = { "order now": "urgent", "out of stock": "urgent", "does not add up": "urgent", "not on the stock list": "urgent", return: "urgent",
  "order soon": "warning", "check first": "warning", "adds up after a manual adjustment": "warning",
  fine: "positive", "adds up": "positive", sale: "positive" };
const badge = (text, tone) => { const words = text ? String(say(text)) : ""; return text ? el("span", { class: `badge ${tone ?? TONES[text] ?? ""}` }, words.charAt(0).toUpperCase() + words.slice(1)) : ""; };

/** A table from rows and columns. A column is { head, cell(row), n: right-aligned }. */
function table(columns, rows, extra = {}) {
  return el("div", { class: "scroll" }, el("table", {},
    el("thead", {}, el("tr", {}, columns.map((c) => el("th", { class: c.n ? "n" : null, scope: "col" }, c.head)))),
    el("tbody", {}, rows.map((r) => {
      const tr = el("tr", extra.open ? { class: "open", tabindex: "0", "aria-expanded": extra.here ? "false" : null, on: {
        click: () => extra.open(r, tr), keydown: (e) => { if (e.key !== "Enter" && e.key !== " " || e.repeat) return; e.preventDefault(); extra.open(r, tr); } } } : {},
        columns.map((c) => el("td", { class: c.cls ?? (c.n ? "n" : null), "data-head": typeof c.head === "string" ? c.head : null }, c.cell(r))));
      return tr;
    }))));
}

/** A column chart. Pointing at a column, or reaching it with the keyboard, shows its figure in a small box above it. */
function chart(rows, period, width = 720, height = 200, money = false, words = null) {
  const A = S.analytics, left = money ? 64 : 44, bottom = 22, top = 8;
  const values = rows.map((r) => Math.max(Number(money ? r.revenue : r.pieces), 0));
  const short = (n) => money ? A.rupiahShort(n) : number(n);
  const peak = Math.max(...values, 1);
  const step = 10 ** Math.floor(Math.log10(peak)), ceil = Math.ceil(peak / step) * step;   // a round top for the axis
  const y = (v) => top + (height - top - bottom) * (1 - v / ceil);
  const slot = (width - left) / rows.length, bar = Math.max(Math.min(slot * 0.7, 46), 1);
  const svg = (tag, attrs, ...kids) => { const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); n.append(...kids); return n; };
  const tip = el("div", { class: "tip", hidden: true });
  const marks = [0, ceil / 2, ceil];
  const shown = new Set([0, Math.floor((rows.length - 1) / 2), rows.length - 1]);
  const drawing = svg("svg", { viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": words?.label ?? A.sales },
    ...marks.map((m) => svg("line", { class: "grid", x1: left, x2: width, y1: y(m), y2: y(m) })),
    ...marks.map((m) => svg("text", { x: left - 8, y: y(m) + 4, "text-anchor": "end" }, short(m))),
    ...rows.flatMap((r, i) => {
      const x = left + i * slot + (slot - bar) / 2;
      const hit = svg("rect", { class: "hit", x: left + i * slot, y: top, width: slot, height: height - top - bottom, tabindex: "0" });
      const say = () => {
        const b = drawing.getBoundingClientRect(), c = box.getBoundingClientRect();
        tip.replaceChildren(el("b", {}, A.starting[period] + day(r[`${period}_starting`])), el("span", {}, money ? A.rupiah(r.revenue) : (words?.of ?? A.pieces)(number(r.pieces))));
        tip.style.left = `${b.left - c.left + (x + bar / 2) / width * b.width}px`;
        tip.style.top = `${b.top - c.top + y(values[i]) / height * b.height}px`;
        tip.hidden = false;
      };
      const hide = () => { tip.hidden = true; };
      for (const [event, fn] of [["mouseenter", say], ["focus", say], ["mouseleave", hide], ["blur", hide]]) hit.addEventListener(event, fn);
      return [hit, svg("rect", { class: "col", x, y: y(values[i]), width: bar, height: Math.max(y(0) - y(values[i]), 0), rx: Math.min(4, bar / 2), style: `animation-delay:${Math.min(i * 12, 400)}ms` })];
    }),
    ...rows.map((r, i) => shown.has(i) ? svg("text", { x: left + i * slot + slot / 2, y: height - 5,
      "text-anchor": i === 0 ? "start" : i === rows.length - 1 ? "end" : "middle" }, day(r[`${period}_starting`])) : ""));
  const box = el("div", { class: "chart" }, drawing, tip);
  return box;
}

/** Everything Plumb knows about one item, in a window over the page. The list behind stays where it was. */
let cameFrom = null;
function openItem(r, row) {
  const name = row?.querySelector(".nm");
  if (!name || !moving()) return drawItem(r);
  name.style.viewTransitionName = "item";               // the name travels from the row to the top of the window
  document.startViewTransition(() => { name.style.viewTransitionName = ""; drawItem(r, true); });
}
/** What Plumb knows about one item, as blocks: summary, selling, buying (owner only) and price.
 *  The panel and the item page both show these; the page has more room for the chart. */
function itemBlocks(code, wide) {
  const I = S.item, C = S.analytics;
  const box = el("div", {}, el("p", { class: "quiet" }, "…"));
  const stat = (k, v, words) => el("div", { class: "stat" }, el("b", { class: words ? "words" : null }, String(v)), el("span", {}, k));
  const has = (v) => v !== undefined && v !== null && v !== "";
  const head = { name: null, sub: null };
  const ready = api(`/api/item?code=${encodeURIComponent(code)}`).then((d) => {
    const it = d.item, unit = it.unit;
    const sales = el("div", {}, el("p", { class: "quiet" }, "…"));
    const end = shop?.overview?.sales_through;
    if (end) tool("sales_over_time", { period: "month", item_code: it.item, from: end.slice(0, 4) + "-01-01", to: end })
      .then((all) => all.filter((r) => r.kind !== "total"))   // the tool's first row is the total for the range; the chart draws the periods
      .then((rows) => sales.replaceChildren(rows.length ? chart(rows, "month", wide ? 860 : 400, wide ? 220 : 160) : el("p", { class: "empty" }, I.noSales)))
      .catch((error) => sales.replaceChildren(el("p", { class: "act" }, error.message)));
    const b = d.buying;
    box.replaceChildren(...[
      el("h3", {}, I.summary),
      el("div", { class: "stats" }, stat(I.stock, qty(it.in_stock, unit)), has(it.days_of_stock_left) ? stat(I.days, number(it.days_of_stock_left)) : null,
        stat(I.speed, it.selling_speed, true)),
      el("h3", {}, I.selling),
      el("div", { class: "stats" }, stat(I.now, qty(it.sold_in_window, unit)), d.trend ? stat(I.before, qty(d.trend.sold_window_before, unit)) : null,
        d.sold ? stat(I.times, number(d.sold.times_sold_in_window)) : null, stat(I.lastSale, it.last_sale ? day(it.last_sale) : C.never, true)),
      el("h3", {}, I.months), sales,
      d.canSeeBuying ? [el("h3", { style: "margin-top:20px" }, I.buying),
        b ? el("div", { class: "stats" }, stat(I.lastBought, day(b.last_purchase), true), stat(I.timesBought, number(b.times_bought)), stat(I.bought, qty(b.bought, unit)),
              has(b.days_between_purchases) ? stat(I.every, number(b.days_between_purchases)) : null,
              stat(b.suppliers > 1 ? I.lastSupplier(b.suppliers) : I.supplier, b.last_supplier ?? I.none, true))
          : el("p", { class: "quiet", style: "margin-bottom:20px" }, I.neverBought)] : null,
      d.price && has(d.price.selling_price) ? [el("h3", { style: "margin-top:20px" }, I.price),
        el("div", { class: "stats" }, stat(I.priceTyped, C.rupiah(d.price.selling_price), true)), el("p", { class: "quiet" }, I.priceNote(d.price.price_basis))] : null].flat(Infinity).filter(Boolean));
    return d;
  }).catch((error) => { box.replaceChildren(el("p", { class: "act" }, error.message)); return null; });
  return { box, ready, head };
}
const itemAddress = (code) => `#item/${encodeURIComponent(code)}`;
const itemUnder = (it) => [[it.item, it.category].filter(Boolean).join(" · "), it.status && badge(it.status)];

/** The item panel: slides in beside the list, which stays usable. Clicking another row swaps the item. */
function drawItem(r, travels, back = null) {
  const I = S.item;
  const { box, ready } = itemBlocks(r.item, false);
  const under = el("div", { class: "quiet", style: "margin-top:4px;display:flex;gap:8px;align-items:center" }, itemUnder(r));
  ready.then((d) => d && under.replaceChildren(...itemUnder(d.item).filter(Boolean)));
  const close = el("button", { class: "close", type: "button", "aria-label": I.close, on: { click: closeItem } }, "×");
  if (modal.hidden) cameFrom = document.activeElement;
  modal.replaceChildren(el("div", { class: "window", role: "complementary", "aria-label": r.item_name },
    el("header", {}, el("div", {}, el("h2", { style: travels ? "view-transition-name:item" : null }, r.item_name), under), close),
    el("div", { class: "body" }, back && el("button", { class: "link fullPage", type: "button", style: "margin-right:16px", on: { click: back.go } }, back.words),
      el("a", { class: "fullPage", href: itemAddress(r.item) }, I.fullPage), box),
    el("footer", {}, freshness())));
  modal.hidden = false;
  document.body.classList.add("itemOpen");
}

/** One item as a page of its own, at #item/<code>, so it can be linked to. */
function itemPage(code) {
  const I = S.item;
  const { box, ready } = itemBlocks(code, true);
  const title = el("div", { class: "detailTitle" }, code), sub = el("div", { class: "detailSub", style: "display:flex;gap:8px;align-items:center" });
  const crumbs = el("nav", { class: "crumbs", "aria-label": L.crumbs }, el("a", { href: "#data/items" }, S.tree.data.items));
  ready.then((d) => {
    if (!d) return;
    const it = d.item, cat = it.category ?? "No category";
    title.textContent = it.item_name;
    document.title = `${it.item_name} · ${S.product}`;
    sub.replaceChildren(...itemUnder(it).filter(Boolean));
    crumbs.append("›", el("a", { href: `#data/items/${encodeURIComponent(cat)}` }, say(cat)), "›",
      el("a", { href: `#data/items/${encodeURIComponent(cat)}/${encodeURIComponent(it.family)}` }, it.family), "›", el("span", {}, it.item_name));
  });
  return [el("div", { class: "detail itemPage" }, crumbs, title, sub, box, el("div", { class: "source" }, freshness()))];
}
function closeItem() {
  if (modal.hidden) return;
  modal.hidden = true; modal.replaceChildren();
  document.body.classList.remove("itemOpen");
  cameFrom?.focus?.();
}
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeItem(); });

/** Two days as one stretch: "2 Jan to 28 Nov 2026". */
function span(from, to) {
  if (!from || !to || from === to) return day(to ?? from);
  return S.importing.span(from.slice(0, 4) === to.slice(0, 4) ? day(from).replace(/ \d{4}$/, "") : day(from), day(to));
}
/** The days something covers, as a line of dots from the first day to today. The covered days light up one after the other.
 *  lit: the stretch to light. held: days Plumb has now, drawn brighter than the empty ones. start: the first day of the line. */
const isoToday = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
function timeline({ lit, held = null, start, small = false }) {
  const T = S.importing.line, at = (iso) => Date.parse(`${iso}T00:00:00Z`) / 864e5;
  const end = [isoToday(), lit.to, held?.to].filter(Boolean).sort().at(-1), first = at(start), days = at(end) - first + 1;
  const dots = Math.min(small ? 36 : 60, days), step = days / dots;
  // A dot stands for a few days, and belongs to a stretch when any of its days does.
  // lit.days: the stretches it covers, when there are days between them.
  const inside = (i, s) => s?.days?.length ? s.days.some(([from, to]) => stretch(i, { from, to })) : stretch(i, s);
  const stretch = (i, s) => s?.from && first + i * step < at(s.to) + 1 && first + (i + 1) * step > at(s.from);
  let turn = 0;
  const row = Array.from({ length: dots }, (_, i) => inside(i, lit) ? el("i", { class: "lit", style: `animation-delay:${turn++ * (small ? 14 : 22)}ms` }) : el("i", { class: inside(i, held) ? "known" : null }));
  const middle = Math.max(0, Math.min(100, ((at(lit.from) + at(lit.to) + 1) / 2 - first) / days * 100));
  const dates = lit.days?.length === 2 ? lit.days.map(([from, to]) => span(from, to)).join(T.and) : span(lit.from, lit.to) + (lit.days?.length > 2 ? T.gaps : "");
  return el("div", { class: `timeline${small ? " small" : ""}`, role: "img", "aria-label": T.say(dates, day(start)) },
    el("div", { class: "over" }, el("b", { style: `left:${middle}%;transform:translateX(-${middle}%)` }, dates)),       // stays inside the line at either end
    el("div", { class: "dots" }, row),
    small ? null : el("div", { class: "ends" }, el("span", {}, day(start)), el("span", {}, end === isoToday() ? T.today : day(end))));
}
const earliest = (...days) => days.filter(Boolean).sort()[0];

/** What a report needs beside it, and whether it is there. have: part -> { rows, from, to, here: it is in the files being imported }. */
function beside(part, have) {
  const B = S.importing.beside, T = B.states, mine = have[part];
  const others = Object.entries(B[part] ?? {});
  if (!others.length) return null;
  const state = (other) => {
    const h = have[other];
    if (!h?.rows) return other === "items" ? badge(T.must, "urgent") : badge(T.none, "warning");
    // A stock figure or a movement report speaks for its last day, so sales entered after it are not in it.
    if (["stock", "stock_rollforward"].includes(other) && mine?.to && h.to < mine.to) return badge(T.older(day(h.to)), "warning");
    return badge(h.here ? T.here : h.to ? T.upTo(day(h.to)) : T.has, "positive");
  };
  return el("div", { class: "beside" }, el("h3", {}, B.title(L.sections[part].toLowerCase())),
    others.map(([other, why]) => el("div", {}, el("span", {}, L.sections[other], el("span", { class: "under" }, why)), state(other))));
}

/** One part of what Plumb holds, in the side panel: the days it covers, what goes with it, and every item in it. */
const partPages = { items: "#data/items", sales: "#analytics/lines", purchases: "#data/purchases", stock: "#data/stock", stock_rollforward: "#data/stock" };
function openPart(part, have, loadedAt) {
  const M = S.importing, P = M.part, h = have[part];
  const box = el("div", {}, el("p", { class: "quiet" }, P.loading));
  if (modal.hidden) cameFrom = document.activeElement;
  modal.replaceChildren(el("div", { class: "window", role: "complementary", "aria-label": L.sections[part] },
    el("header", {}, el("div", {}, el("h2", {}, L.sections[part]), el("div", { class: "quiet", style: "margin-top:4px" }, h.to ? span(h.from, h.to) : M.rows(number(h.rows)))),
      el("button", { class: "close", type: "button", "aria-label": S.item.close, on: { click: closeItem } }, "×")),
    el("div", { class: "body" }, el("a", { class: "fullPage", href: partPages[part] }, P.all[part]), box),
    el("footer", {}, loadedAt ? P.loaded(day(loadedAt)) : "")));
  modal.hidden = false;
  document.body.classList.add("itemOpen");
  api(`/api/held?part=${part}`).then((d) => {
    const facts = Object.entries(P.facts).filter(([k]) => typeof d.facts[k] === "number" && (d.facts[k] || !["returns", "below_zero", "adjusted", "services", "no_category", "no_price"].includes(k)));
    const rows = el("div", { class: "partItems" });
    const far = (r) => r.lines ? [P.lines(number(r.lines)), el("span", { class: "under" }, span(r.from, r.to))] : r.quantity !== undefined ? qty(r.quantity, r.unit) : "";
    const list = (q) => {
      const some = d.items.filter((r) => `${r.item_name} ${r.item} ${r.category ?? ""}`.toLowerCase().includes(q.trim().toLowerCase()));
      rows.replaceChildren(...some.map((r) => {
        const stock = r.item_kind === "stock";                    // a service has no stock, so there is no item page to open
        const kids = [el("span", {}, el("span", { class: "nm" }, r.item_name), el("span", { class: "under" }, stock ? [r.item, r.category].filter(Boolean).join(" · ") : P.service)), el("span", { class: "far" }, far(r))];
        return stock ? el("button", { type: "button", on: { click: () => drawItem(r, false, { words: P.back(L.sections[part]), go: () => openPart(part, have, loadedAt) }) } }, kids) : el("div", { class: "plain" }, kids);
      }), some.length ? "" : el("p", { class: "empty" }, P.none));
    };
    const find = el("input", { class: "partFind", type: "search", placeholder: P.find, "aria-label": P.find, on: { input: () => list(find.value) } });
    list("");
    box.replaceChildren(...[
      h.to ? timeline({ lit: h, start: earliest(...Object.values(have).map((x) => x.from)) }) : null,
      d.months?.length ? [el("h3", {}, P.timeline[part]), chart(d.months.map((m) => ({ month_starting: m.month, pieces: m.lines })), "month", 400, 160, false, { of: P.lines, label: P.timeline[part] }),
        d.gap ? el("p", { class: "note", style: "margin:10px 0 20px" }, P.gap(number(d.gap.days), span(...inside(d.gap)))) : el("div", { style: "height:20px" })] : null,
      el("div", { class: "stats" }, facts.map(([k, words]) => el("div", { class: "stat" }, el("b", {}, number(d.facts[k])), el("span", {}, words)))),
      beside(part, have), el("h3", {}, P.items(number(d.items.length))), find, rows].flat().filter(Boolean));
  }).catch((error) => box.replaceChildren(el("p", { class: "act" }, error.message)));
}
/** The empty days themselves, from the last day with an entry before them and the first one after. */
function inside({ from, to }) {
  const move = (iso, by) => new Date(Date.parse(`${iso}T00:00:00Z`) + by * 864e5).toISOString().slice(0, 10);
  return [move(from, 1), move(to, -1)];
}

// Every category has its own colour, the same on every page. There are eight; with more categories they come round again.
const colourOf = (category) => { const at = (shop?.categories ?? []).indexOf(String(category ?? "").trim().toLowerCase()); return at < 0 ? "var(--cat-none)" : `var(--cat-${at % 8})`; };
/** An item's picture on its category's colour, or the first letter of its name. */
const tile = (r) => el("span", { class: "tile", "aria-hidden": "true", style: `--c:${colourOf(r.category)}` },
  shop?.pictures?.includes(r.item) ? el("img", { src: `/api/pictures/image?code=${encodeURIComponent(r.item)}`, alt: "", loading: "lazy" }) : (r.item_name ?? "?").trim().charAt(0).toUpperCase());
const itemCell = (r) => el("div", { class: "who" }, tile(r), el("div", {}, el("span", { class: "nm" }, r.item_name), el("span", { class: "under" }, [r.item, r.category].filter(Boolean).join(" · "))));

// ---------------------------------------------------------------- Ask Plumb

/** The model answers in plain text. Turn its lines into paragraphs and lists, and nothing more. */
function prose(text) {
  const out = [];
  let list = null;
  for (const line of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const bullet = line.match(/^[-•*]\s+(.*)$/);
    const numbered = line.match(/^\d+[.)]\s+(.*)$/);
    if (bullet || numbered) {
      const kind = bullet ? "ul" : "ol";
      if (!list || list.localName !== kind) out.push(list = el(kind));
      list.append(el("li", {}, (bullet || numbered)[1]));
    } else {
      list = null;
      out.push(el("p", {}, line));
    }
  }
  return out;
}

function sourceLine(x) {
  const used = [...new Set(x.tools.filter((t) => t.outcome === "ok").map((t) => S.ask.tools[t.tool] ?? t.tool))];
  const parts = [used.length ? S.ask.from(used.join(", ")) + " " + (x.at ? S.ask.answeredOn(stamp(x.at)) : freshness()) : S.ask.noTool];
  if (x.tools.some((t) => t.outcome === "refused")) parts.push(S.ask.refused);
  return el("p", {}, parts.join(" "));
}

/** Plumb noticed a word the owner uses for an item. It is kept only when they say yes, and asked once. */
function wordOffer(x, to) {
  if (!x.word || x.word.answered === "no") return "";
  const W = S.ask.word;
  if (x.word.answered === "yes") return el("p", { class: "wordRow quiet" }, W.saved(x.word.said, x.word.item_name), " ", el("a", { href: "#imports/files/learned" }, W.where));
  const yes = el("button", { type: "button", on: { click: async () => {
    yes.disabled = true;
    try { await api("/api/words", { said: x.word.said, item: x.word.item, conversation: x.conversation }); x.word.answered = "yes"; to.redraw?.(); }
    catch (error) { ask.textContent = error.message; yes.disabled = false; }
  } } }, W.yes);
  const ask = el("span", {}, W.ask(x.word.said, x.word.item_name));
  return el("div", { class: "chips wordRow", role: "group" }, ask, yes, el("button", { type: "button", on: { click: () => { x.word.answered = "no"; api("/api/words", { said: x.word.said, item: x.word.item, conversation: x.conversation, yes: false }).catch(() => {}); to.redraw?.(); } } }, W.no));
}

/** Under an answer: what it was worked out from, what the checker found, then the owner's own verdict. */
function afterAnswer(x) {
  if (x.stopped) return null;
  const box = el("div", { class: "after" });
  const draw = () => {
    const c = x.checked;
    // Told something and nothing looked up: with nothing wrong either, there is nothing to say about sources and checks.
    const plain = c?.told && !x.tools.length && (c.verdict ?? "supported") === "supported" && !c.flags?.includes("number not from a tool");
    const kept = [c?.told ? S.ask.told(c.told.kind, c.told.item_name) : null, c?.saved ? S.ask.savedNeed[c.saved] : null].filter(Boolean);
    const lines = [...kept.map((k) => el("p", { class: "kept" }, k)), ...(plain ? [] : [sourceLine(x)])];
    if (!c) lines.push(el("p", {}, S.ask.checking));
    else if (plain) { /* only the note */ }
    else if (c.verdict === "supported") lines.push(el("p", {}, S.ask.supported));
    else if (c.verdict === "not supported") {
      lines.push(el("p", { class: "act" }, S.ask.notSupported));
      for (const p of c.problems) lines.push(el("p", { class: "act" }, `"${p.sentence}" ${p.why}`));
    } else lines.push(el("p", { class: c.verdict ? "act" : null }, c.verdict ? S.ask.cannotTell : S.ask.notChecked));

    if (c?.id && x.judged) lines.push(el("p", {}, x.judged === "right" ? S.ask.thanksRight : S.ask.thanksWrong));
    else if (c?.id) {
      const mark = async (verdict, note) => {
        await api("/api/judge", { id: c.id, verdict, note });
        x.judged = verdict;
        x.redraw?.();
      };
      const why = el("input", { type: "text", "aria-label": S.ask.why, placeholder: S.ask.why, maxlength: "500" });
      const reason = el("form", { class: "row", hidden: true, on: { submit: (e) => { e.preventDefault(); mark("wrong", why.value); } } },
        why, el("button", {}, S.ask.send));
      lines.push(el("div", { class: "row" }, S.ask.wasItRight,
        el("button", { type: "button", on: { click: () => mark("right", null) } }, S.ask.right),
        el("button", { type: "button", on: { click: () => { reason.hidden = false; why.focus(); } } }, S.ask.wrong)), reason);
    }
    box.replaceChildren(...lines);
  };
  x.redraw = draw;
  draw();
  return box;
}

async function waitForCheck(x) {
  for (let tries = 0; tries < 40 && !x.checked; tries++) {
    await new Promise((r) => setTimeout(r, 1500));
    const c = await api(`/api/checked?token=${x.check}`).catch(() => null);
    if (c?.ready) x.checked = c;
  }
  x.checked ??= { id: null, verdict: null, problems: [] };
  x.redraw?.();
}

/** how: typed, or tapped as a "suggestion" or a "next" question. Kept apart, because what owners type says more about what they need. */
async function ask(question, to = talk, how = "typed") {
  if (!question || to.busy) return;
  const x = { question, text: null, tools: [], checked: null };
  to.exchanges.push(x);
  to.busy = true;
  to.redraw?.();
  try {
    Object.assign(x, await api("/api/ask", { question, conversation: to.conversation, language: LANGUAGE, how }));
    to.conversation = x.conversation;
    if (!x.stopped) waitForCheck(x);
  } catch (error) {
    Object.assign(x, { text: error.message, stopped: "failed", failed: true });
  }
  to.busy = false;
  to.redraw?.();
}

/** Plumb's mark: a plumb bob, a weight hanging on a line. While an answer is being worked out it swings. */
function bob(swinging) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 32"); svg.setAttribute("class", "bob" + (swinging ? " swinging" : "")); svg.setAttribute("aria-hidden", "true");
  const part = (tag, attrs) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };
  const g = part("g", {});
  g.append(part("line", { x1: 12, y1: 1, x2: 12, y2: 15, stroke: "currentColor", "stroke-width": 1.2, "stroke-linecap": "round" }),
    part("path", { d: "M7.5 15h9l-1 5L12 30l-3.5-10z", fill: "currentColor" }));
  svg.append(g);
  return svg;
}
const thinking = () => el("div", { class: "thinking msgIn", role: "status" }, bob(true), el("span", {}, S.ask.working));
// Where each list the assistant can show has its own page.
const VIEW_PAGES = { items: "#data/items", running_out: "#analytics/velocity/running-out", not_selling: "#analytics/velocity/not-selling",
  selling_more: "#analytics/velocity/selling-more", selling_less: "#analytics/velocity/selling-less", top_sellers: "#analytics/sellers/top", prices: "#analytics/prices/price-list" };
const VIEW_ROWS = 8;
let searchFor = null;   // a search to start a list page with: { name, q }

/** A list from the app inside an answer: the same rows and columns as its page, read fresh from the data.
 *  Kept on the exchange, so redrawing the conversation does not read it again. */
function listView(x) {
  if (!x.view || !LISTS[x.view.list] || !VIEW_PAGES[x.view.list]) return "";
  if (x.viewBox) return x.viewBox;
  const V = S.ask.view, { list: name, search: q } = x.view, def = LISTS[name];
  const box = x.viewBox = el("figure", { class: `listView list-${name}`, hidden: true });
  api(`/api/data?list=${name}&page=1&q=${encodeURIComponent(q)}`).then((data) => {
    if (!data.rows.length) return;                       // nothing matched: the answer says so in words
    const title = V.title(V.names[name], q), count = V.count(Math.min(VIEW_ROWS, data.rows.length), data.total);
    const grid = table(def.cols.filter((c) => !c.owner || shop?.role === "owner"), data.rows.slice(0, VIEW_ROWS), { open: openItem });
    const save = el("button", { type: "button", on: { click: async () => {
      await savePicture(grid.querySelector("table"), title, `${count} \u00b7 ${freshness()}`);
      save.textContent = V.saved; setTimeout(() => { save.textContent = V.save; }, 1500);
    } } }, V.save);
    box.append(el("figcaption", {}, el("b", {}, title), el("span", { class: "quiet" }, count)), grid,
      el("div", { class: "viewFoot" }, el("span", { class: "quiet" }, x.at ? V.now : freshness()),
        el("a", { href: VIEW_PAGES[name], on: { click: () => { searchFor = q ? { name, q } : null; } } }, V.open), save));
    box.hidden = false;
    // Bring the question to the top, so the answer and the first rows are what the owner sees.
    const scroller = box.closest(".messages"), asked = box.previousElementSibling?.previousElementSibling;
    if ((x === talk.exchanges.at(-1) || x === opened.exchanges.at(-1)) && scroller && asked) scroller.scrollTop += asked.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 12;
  }).catch((error) => { box.replaceChildren(el("p", { class: "act" }, error.message)); box.hidden = false; });
  return box;
}

/** Draw a table that is on the page as a PNG and download it. Drawn from the text in the cells, so the picture
 *  says exactly what the screen says. Nothing leaves the computer. */
async function savePicture(source, title, note) {
  await document.fonts.ready;
  const FONT = '"DM Sans", system-ui, sans-serif', PAD = 28, GAP = 28, ROW = 50, SCALE = 2;
  const lines = (cell) => { const nm = cell.querySelector(".nm"); const tag = cell.querySelector(".badge");
    return nm ? [nm.textContent, cell.querySelector(".under")?.textContent ?? ""] : [cell.textContent, "", tag && (tag.matches(".urgent") ? "#fb7185" : tag.matches(".warning") ? "#fbbf24" : tag.matches(".positive") ? "#34d399" : "#a1a1aa")]; };      // the picture is always dark, whatever the screen is
  const heads = [...source.querySelectorAll("th")].map((c) => ({ text: c.textContent, right: c.classList.contains("n") }));
  const body = [...source.querySelectorAll("tbody tr")].map((tr) => [...tr.cells].map(lines));
  const canvas = document.createElement("canvas"), g = canvas.getContext("2d");
  const measure = (text, font) => { g.font = font; return g.measureText(text).width; };
  const widths = heads.map((h, i) => Math.ceil(Math.max(measure(h.text, `600 12px ${FONT}`),
    ...body.map((r) => Math.max(measure(r[i][0], `500 14px ${FONT}`), measure(r[i][1], `12px ${FONT}`))))));
  const inner = Math.max(widths.reduce((a, b) => a + b, 0) + GAP * (widths.length - 1), measure(title, `700 20px ${FONT}`), measure(note, `12px ${FONT}`));
  const width = Math.ceil(inner + PAD * 2), top = 92, height = top + 30 + body.length * ROW + PAD / 2;
  canvas.width = width * SCALE; canvas.height = height * SCALE;
  g.scale(SCALE, SCALE);
  g.fillStyle = "#18181b"; g.fillRect(0, 0, width, height);
  const write = (text, x, y, font, colour, right) => { g.font = font; g.fillStyle = colour; g.textAlign = right ? "right" : "left"; g.fillText(text, x, y); };
  write(title, PAD, 42, `700 20px ${FONT}`, "#ffffff");
  write(note, PAD, 64, `12px ${FONT}`, "#a1a1aa");
  const starts = widths.map((_, i) => PAD + widths.slice(0, i).reduce((a, b) => a + b + GAP, 0));
  heads.forEach((h, i) => write(h.text, h.right ? starts[i] + widths[i] : starts[i], top + 14, `600 12px ${FONT}`, "#a1a1aa", h.right));
  body.forEach((r, n) => {
    const y = top + 30 + n * ROW;
    g.fillStyle = "#27272a"; g.fillRect(PAD, y - 4, width - PAD * 2, 1);
    r.forEach(([main, sub, colour], i) => {
      const right = heads[i].right, x = right ? starts[i] + widths[i] : starts[i];
      write(main, x, y + (sub ? 18 : 26), `500 14px ${FONT}`, colour || "#ffffff", right);
      if (sub) write(sub, x, y + 36, `12px ${FONT}`, "#a1a1aa", right);
    });
  });
  const blob = await new Promise((done) => canvas.toBlob(done, "image/png"));
  const link = el("a", { href: URL.createObjectURL(blob), download: `${title.replace(/[^\p{L}\p{N}]+/gu, "-").toLowerCase()}.png` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}
function newChat() {
  if (talk.busy) return;
  talk.conversation = null; talk.exchanges = []; talk.kept = false;
  talk.redraw?.();
}

/** The conversation as messages and a box to type in. The same one is shown in the side panel and on the Ask Plumb page.
 *  On the page it starts as a greeting with example questions; in the panel it stays compact. The Sessions page passes
 *  its own conversation, and its own line for the top. */
function askView(page, talk, top) {
  const messages = el("div", { class: "messages", "aria-live": "polite" });
  const input = el("textarea", { name: "question", rows: "1", "aria-label": S.ask.placeholder, placeholder: S.ask.placeholder, autocomplete: "off", maxlength: "1000" });
  const button = el("button", { "aria-label": S.ask.button }, "↑");
  const fresh = (x, part) => { const first = !x[part]; x[part] = true; return first ? " msgIn" : ""; };
  // On the page, today's suggestions stand under the welcome, in boxes. Pressing one asks its question. An example a box already asks is left out.
  const B = S.ask.briefing;
  let briefing = page ? null : [], first = null;   // null while it loads; stays empty if it cannot be read
  const shown = () => BOXES + (first && first.place >= BOXES ? 1 : 0);   // one moved up from further down gets its own box, so none has to go
  const brief = () => briefing?.length === 0 ? null : el("div", { class: "brief", role: "group", "aria-label": B.name },
    el("p", { class: "quiet" }, shop?.overview ? B.title(day(shop.overview.data_date), day(shop.overview.sales_through)) : "…"),
    el("div", { class: "boxes" }, briefing ? briefing.slice(0, shown()).map((l) => el("button", { type: "button", on: { click: () => ask(B[l.list].ask, talk, "suggestion") } },
        el("b", {}, suggestionHead(l)), el("span", {}, suggestionDetail(l)), el("span", { class: "asks" }, B[l.list].ask)))
      : Array.from({ length: BOXES }, () => el("div", { class: "waiting", "aria-hidden": "true" }))),
    first && whyFirst(first, () => { briefing = null; first = null; talk.redraw(); }),
    briefing ? el("a", { class: "seeAll", href: "#suggestions" }, B.seeAll(briefing.length)) : null);
  // One tap about earlier order advice. The server decides whether there is anything to ask today.
  const F = S.ask.followup, followup = page && !top ? el("div", { class: "followup", role: "group", "aria-label": F.name, hidden: true }) : null, followupBox = () => followup;
  if (followup) api("/api/followup").then(({ ask: f }) => {
    if (!f) return;
    followup.replaceChildren(el("p", {}, F.ask(day(f.day), f.question.length > 120 ? f.question.slice(0, 117) + "..." : f.question)),
      el("div", { class: "chips" }, ["ordered", "changed", "not_ordered", "skipped"].map((did) => el("button", { type: "button", class: did === "skipped" ? "extra" : null, on: { click: async () => {
        for (const b of followup.querySelectorAll("button")) b.disabled = true;
        try { await api("/api/followup", { id: f.id, did }); } catch { followup.replaceChildren(el("p", {}, F.failed)); return; }
        if (did === "skipped") followup.hidden = true; else followup.replaceChildren(el("p", {}, F.thanks));
      } } }, F[did]))));
    followup.hidden = false;
  }).catch(() => { /* nothing to ask is no problem */ });
  let loading = false;
  const loadBriefing = () => { loading = true; suggestions().then((lines) => { briefing = lines; first = lines.first; }).catch(() => { briefing = []; })
    .finally(() => { loading = false; if (!talk.exchanges.length) talk.redraw(); }); };
  const examples = () => el("div", { class: "chips" }, S.ask.examples.filter((q) => !briefing?.slice(0, shown()).some((l) => B[l.list].ask === q)).map((q) => el("button", { type: "button", on: { click: () => ask(q, talk, "suggestion") } }, q)));
  const copy = (x) => { const b = el("button", { class: "copy", type: "button", on: { click: async () => {
    try { await navigator.clipboard.writeText(x.text); b.textContent = S.ask.copied; setTimeout(() => { b.textContent = S.ask.copy; }, 1500); } catch { /* no clipboard here */ } } } }, S.ask.copy); return b; };
  const grow = () => { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, 160) + "px"; };
  const send = () => { const q = input.value.trim(); if (!q || talk.busy) return; input.value = ""; grow(); ask(q, talk); };
  input.addEventListener("input", grow);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  const again = el("button", { class: "newChat", type: "button", on: { click: newChat } }, S.ask.newChat);
  // Nothing is listed under Sessions unless the owner asks for it here.
  const keep = el("button", { class: "newChat keep", type: "button", on: { click: async () => {
    if (talk.kept) { location.hash = `#sessions/${talk.conversation}`; return; }
    keep.disabled = true;
    try { await api("/api/sessions", { id: talk.conversation }); talk.kept = true; } catch (error) { keep.title = error.message; keep.textContent = S.ask.notKept; keep.disabled = false; return; }
    keep.disabled = false; talk.redraw();
  } } });
  talk.redraw = () => {
    const empty = !talk.exchanges.length;
    messages.classList.toggle("empty", empty && !!page);
    again.hidden = empty;
    keep.hidden = !talk.conversation;
    keep.textContent = talk.kept ? S.ask.kept : S.ask.keep;
    if (empty && !briefing && !loading) loadBriefing();
    messages.replaceChildren(...(empty && page
      ? [el("div", { class: "greeting" }, [bob(false), el("h2", {}, S.ask.welcome(shop?.actor ? shop.actor.charAt(0).toUpperCase() + shop.actor.slice(1) : "")), followupBox(), brief(), examples()].filter(Boolean))]
      : [empty ? el("div", { class: "msgBot" }, S.ask.hello) : "", empty ? examples() : "",
        ...talk.exchanges.flatMap((x) => [el("div", { class: "msgUser" + fresh(x, "asked") }, x.question),
          x.text === null ? thinking() : el("div", { class: "msgBot" + (x.failed ? " failed" : "") + fresh(x, "answered") }, prose(x.text)),
          x.text === null ? "" : listView(x),
          x.text === null ? "" : wordOffer(x, talk),
          // Next questions Plumb offered, under the newest answer only. A tap asks it like a typed question.
          x.text !== null && x === talk.exchanges.at(-1) && x.next?.length && !talk.busy
            ? el("div", { class: "chips nextRow", role: "group", "aria-label": S.ask.next }, el("span", { class: "quiet" }, S.ask.next),
                x.next.map((q) => el("button", { type: "button", on: { click: () => ask(q, talk, "next") } }, q))) : "",
          x.text === null ? "" : el("div", { class: "afterWrap" }, x.failed ? null : copy(x), afterAnswer(x))])].filter(Boolean)));
    button.disabled = talk.busy;
    messages.scrollTop = empty ? 0 : messages.scrollHeight;
  };
  const form = el("form", { class: "inputArea", on: { submit: (e) => { e.preventDefault(); send(); } } },
    el("div", { class: "composer" }, input, button), page ? el("p", { class: "hintLine" }, S.ask.hint) : null, page ? el("p", { class: "savedLine" }, S.ask.saved) : null);
  talk.redraw();
  setTimeout(() => input.focus());
  return [page ? (top ?? el("div", { class: "askTop" }, keep, again)) : null, messages, form].filter(Boolean);
}

function askPage() {
  return el("div", { class: "askPage" }, askView(true, talk));
}

/** Today's suggestions, kept for a minute so moving between them does not read the data again. New data clears them. */
let suggested = null;
const suggestions = () => {
  if (!suggested || Date.now() - suggested.at > 60_000) {
    const mine = suggested = { at: Date.now(), lines: api("/api/briefing").then((r) => Object.assign(r.lines.filter((l) => S.ask.briefing[l.list]), { first: r.first })) };
    mine.lines.catch(() => { if (suggested === mine) suggested = null; });
  }
  return suggested.lines;
};
const BOXES = 4;   // how many suggestions stand under the welcome
const suggestionHead = (l) => S.ask.briefing[l.list].head(l.total, shop?.overview?.speed_window_days ?? 90);
/** Why a suggestion stands first, with a tap to put it back. Plumb moved it by itself, so it always says so. */
const whyFirst = (first, then) => el("p", { class: "whyFirst quiet" }, el("span", {}, S.ask.briefing.first(S.ask.briefing.subjects[first.need], number(first.days))), " ",
  el("button", { type: "button", class: "link", on: { click: async (e) => { e.target.disabled = true;
    try { await api("/api/order", { need: first.need }); } catch (error) { e.target.textContent = error.message; return; }
    suggested = null; then(); } } }, S.ask.briefing.putBack));
const suggestionDetail = (l) => S.ask.briefing[l.list].detail(l.first, qty, day, shop?.overview ?? {});

/** Every suggestion for today: the list on the right, the chosen one with all its details on the main page.
 *  Each has its own address, #suggestions/<name>. On a phone the list comes first and a suggestion opens over it. */
function suggestionsTab(chosen) {
  const G = S.suggestions, B = S.ask.briefing;
  const main = el("section", { class: "detail" }, el("p", { class: "quiet" }, "…"));
  const side = el("aside", { class: "suggestList", "aria-label": G.all });
  const box = el("div", { class: "suggestTab" + (chosen ? " chosen" : "") }, main, side);
  const put = (q) => { if (talk.busy) return; newChat(); location.hash = "#ask"; ask(q, talk, "suggestion"); };   // starts a new chat; the one before is only kept if it was saved as a session
  suggestions().then((all) => {
    const at = all.find((l) => l.list === chosen) ?? all[0];
    if (!at) { main.replaceChildren(el("p", { class: "empty" }, G.none)); side.remove(); box.classList.add("chosen"); return; }
    side.replaceChildren(el("h2", {}, G.count(all.length)), all.first ? whyFirst(all.first, () => { const again = suggestionsTab(chosen); box.replaceWith(...again); }) : "", ...all.map((l) => el("a", { href: `#suggestions/${l.list}`, "aria-current": l === at ? "page" : null },
      el("b", {}, suggestionHead(l)), el("span", {}, suggestionDetail(l)))));
    const about = B[at.list];
    main.replaceChildren(...[el("a", { class: "fullPage back", href: "#suggestions" }, G.all),
      el("div", { class: "detailTitle" }, suggestionHead(at)), el("div", { class: "detailSub" }, suggestionDetail(at)),
      el("h3", {}, G.why), el("p", { class: "whyText" }, about.why(shop?.overview ?? {})),
      about.go && shop?.role === "owner" ? el("a", { class: "btn", href: about.go.href }, about.go.label) : null,
      el("h3", {}, G.askTitle),
      el("div", { class: "chips" }, [about.ask, ...about.more(at.first ?? {})].map((q) => el("button", { type: "button", on: { click: () => put(q) } }, q))),
      ...(LISTS[at.list] ? [el("h3", {}, G.items), ...listPage(at.list).inside] : []),
      el("div", { class: "source" }, freshness())].filter(Boolean));
  }).catch((error) => { main.replaceChildren(el("p", { class: "act" }, error.message)); box.classList.add("chosen"); });
  return [box];
}

/** Sessions: the ones someone chose to keep, listed on the right. The chosen one is on the main page and can be carried on
 *  there. Each has its own address, #sessions/<id>. On a phone the list comes first and a session opens over it. */
function sessionsTab(chosen) {
  const H = S.sessions;
  const main = el("section", { class: "askPage" }, el("p", { class: "quiet" }, "…"));
  const rows = el("div", { class: "rows" }), heading = el("h2", {}, "…");
  const box = el("div", { class: "suggestTab sessionTab" + (chosen ? " chosen" : "") });
  const back = () => el("a", { class: "fullPage back", href: "#sessions" }, H.title);
  const say = (text, cls) => main.replaceChildren(back(), el("p", { class: cls }, text));

  async function open(id) {
    if (talk.conversation === id) opened = talk;      // it is the one on Ask Plumb right now, so carry on the same one
    if (opened.conversation !== id) {
      const saved = await api(`/api/sessions/one?id=${encodeURIComponent(id)}`);
      opened = Object.assign(newTalk(), { conversation: saved.id, kept: true, exchanges: saved.exchanges.map((x) => ({ ...x, asked: true, answered: true })) });
    }
    if (!main.isConnected) return;
    const sure = el("button", { class: "newChat danger", type: "button", title: H.removeNote, on: { click: async () => {
      if (opened.busy) return;
      try {
        await api("/api/sessions", { id, keep: false });
        if (talk.conversation === id) talk.kept = false;
        opened = newTalk();
        if (location.hash === "#sessions") show(); else location.hash = "#sessions";
      } catch (error) { sure.textContent = error.message; }
    } } }, H.remove);
    main.replaceChildren(...askView(true, opened, el("div", { class: "askTop" }, back(), sure)));
  }
  async function list(q, first) {
    try {
      const found = (await api(`/api/sessions?q=${encodeURIComponent(q)}`)).rows;
      const at = chosen ?? found[0]?.id;
      heading.textContent = q ? L.found(number(found.length), q) : H.count(found.length);
      rows.replaceChildren(...found.map((r) => el("a", { href: `#sessions/${r.id}`, "aria-current": r.id === at ? "page" : null },
        el("b", {}, r.title), el("span", {}, [stamp(r.last_at), H.questions(r.questions), shop?.role === "owner" ? r.actor : null].filter(Boolean).join(" · ")))));
      if (!first) return;
      if (!at) { say(H.none, "empty"); side.remove(); box.classList.add("chosen"); return; }
      await open(at).catch((error) => say(error.message, "act"));
    } catch (error) { say(error.message, "act"); if (first) { side.remove(); box.classList.add("chosen"); } }
  }
  let timer;
  const search = el("input", { type: "text", "aria-label": H.search, placeholder: H.search, autocomplete: "off", maxlength: "100",
    on: { input: (e) => { clearTimeout(timer); timer = setTimeout(() => list(e.target.value.trim()), 250); } } });
  const side = el("aside", { class: "suggestList", "aria-label": H.title }, heading, search, rows);
  box.append(main, side);
  list("", true);
  return [box];
}
/** How accurate Ask Plumb has been: score cards first, then the detail, then the answers a person should read.
 *  Rows are short; the whole answer opens in the side panel. */
/** How far along: a bar from 0 to 100%, with the words for it. */
function howFar(done, total, words) {
  const percent = total ? Math.floor(100 * done / total) : 100;
  return el("div", { class: "howFar" }, el("div", {}, el("span", {}, words), el("b", {}, `${percent}%`)),
    el("div", { class: "track", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(percent), "aria-label": words }, el("i", { style: `width:${percent}%` })));
}
/** The box that says something waits for a person. All of it opens the page where they answer. Nothing waiting, no box. */
const suggestionBox = (text, done, total, open) => done >= total ? null : el("button", { class: "suggestionBox", type: "button", on: { click: open } },
  el("span", { class: "boxTop" }, el("b", {}, S.todo.title), el("span", { class: "go" }, S.todo.open)), el("span", {}, text), howFar(done, total, S.todo.done(done, total)));

// What waits on the Accuracy page. This browser remembers what was on the list, so the bar can show how much of it is
// done, and which repeated misses the person put aside. A miss comes back when it happens again.
const TODO = () => `plumb-suggestions-${shop?.shop ?? ""}`;
let todoHere = {};      // for a browser that keeps nothing
const plainObject = (x) => x && typeof x === "object" && !Array.isArray(x) ? x : {};
function readTodo() {
  let kept = todoHere;
  try { kept = JSON.parse(localStorage.getItem(TODO())) ?? todoHere; } catch { /* damaged or closed off */ }
  return { items: Object.fromEntries(Object.entries(plainObject(plainObject(kept).items)).filter(([, x]) => typeof x?.words === "string")), seen: plainObject(plainObject(kept).seen) };
}
const writeTodo = (kept) => { todoHere = kept; try { localStorage.setItem(TODO(), JSON.stringify(kept)); } catch { /* kept until the page is closed */ } };
/** open: {id: words} of what waits now. unknown(id): it could not be read this time, so it is not called done. onPage: the
 *  person is working through the list, so a finished list stays in view. What was finished on an earlier day drops out. */
function todoRound(open, unknown, onPage) {
  const kept = readTodo(), today = isoToday();
  for (const [id, x] of Object.entries(kept.items)) {
    if (id in open || unknown(id)) delete x.done; else x.done ??= today;
    if (x.done && x.done !== today) delete kept.items[id];
  }
  for (const [id, words] of Object.entries(open)) kept.items[id] = { words };
  if (!onPage && Object.values(kept.items).every((x) => x.done)) kept.items = {};
  writeTodo(kept);
  const all = Object.values(kept.items), finished = all.filter((x) => x.done).map((x) => x.words);
  return { total: all.length, left: all.length - finished.length, finished };
}

/** listed: the page with only what waits for a person. */
function accuracyPage(which = "", asked = "") {
  const listed = which === "suggestions", weekly = which === "week";
  const A = S.accuracy, C = A.cards;
  const body = el("div", {}, el("p", { class: "quiet" }, "…"));
  const kpi = (label, value, note, cls) => el("div", { class: "kpiCard" + (cls ? " " + cls : "") },
    el("div", { class: "kpiLabel" }, label), el("div", { class: "kpiValue" }, value), el("div", { class: "quiet" }, note));
  const state = (r) => r.eval_id ? badge(A.states.test) : r.verdict === "right" ? badge(A.states.right, "positive")
    : r.verdict === "wrong" ? badge(A.states.wrong, "urgent") : badge(A.states.open, "warning");
  const section = (title, about, ...inside) => el("div", { class: "detail" }, el("div", { class: "detailTitle" }, title),
    about ? el("div", { class: "detailSub" }, about) : null, inside);

  function openAnswer(r, _row, time = stamp) {
    const P = A.panel;
    const note = el("input", { type: "text", "aria-label": P.why, placeholder: P.why, maxlength: "500" });
    const mark = (verdict) => async () => {
      await api("/api/judge", { id: r.id, verdict, note: verdict === "wrong" ? note.value : "" });
      closeItem(); load();
    };
    const close = el("button", { class: "close", type: "button", "aria-label": S.item.close, on: { click: closeItem } }, "×");
    if (modal.hidden) cameFrom = document.activeElement;
    modal.replaceChildren(el("div", { class: "window suggestion", role: "complementary", "aria-label": r.question || A.week.gone },
      el("header", {}, el("div", {}, el("h2", {}, r.question || A.week.gone),
        el("div", { class: "quiet", style: "margin-top:4px" }, [time(r.at), `${r.actor} (${S.top.roles[r.role] ?? r.role})`, r.turn > 1 ? P.followUp(r.turn) : null].filter(Boolean).join(" · "))), close),
      el("div", { class: "body" },
        el("p", {}, state(r)),
        ...(!r.question ? [el("p", { class: "quiet" }, A.week.goneWhy)] : [      // its words were deleted, so there is nothing to judge
        el("div", { class: "kpiLabel" }, P.answer), el("p", { class: "answerText" }, r.answer),
        el("div", { class: "kpiLabel" }, P.tools),
        r.tool_calls?.length ? el("ul", { class: "plainList" }, r.tool_calls.map((c) => el("li", {}, c.tool, " ", el("span", { class: "quiet" }, JSON.stringify(c.input)),
          c.outcome === "ok" ? null : [" ", badge(c.outcome, "urgent")]))) : el("p", { class: "quiet" }, P.noTools),
        r.flags.length ? [el("div", { class: "kpiLabel" }, P.checks), el("ul", { class: "plainList" }, r.flags.map((f) => el("li", {}, f)))] : null,
        r.untraced?.length ? [el("div", { class: "kpiLabel" }, P.untraced), el("p", {}, r.untraced.join(", "))] : null,
        r.audit ? [el("div", { class: "kpiLabel" }, P.auditor), el("p", {}, badge(r.audit.verdict, r.audit.verdict === "supported" ? "positive" : r.audit.verdict === "not supported" ? "urgent" : "warning")),
          r.audit.problems.map((p) => el("p", { class: "why" }, el("q", {}, p.sentence), " ", p.why))] : null,
        r.note ? [el("div", { class: "kpiLabel" }, P.note), el("p", {}, r.note)] : null,
        note,
        el("div", { class: "cardActions" },
          el("button", { class: "btn", type: "button", on: { click: mark("right") } }, P.right),
          el("button", { class: "btn", type: "button", on: { click: mark("wrong") } }, P.wrong))])),
      el("footer", {}, A.footer)));
    modal.hidden = false;
    document.body.classList.add("itemOpen");
  }

  // One change to Plumb's instructions: the line, what it did to the test questions, and the person's yes or no.
  function changeCard(c) {
    const W = A.changes, r = c.result, word = c.word, names = S.learn.means, called = (m) => m ? names[m] ?? m : W.open;
    const say = (answer) => async (event) => {
      const said = event.target.closest(".change").querySelector(".said");
      event.target.disabled = true;
      try { await api("/api/changes", { id: c.id, answer, print: c.print }); load(); } catch (error) { said.textContent = error.message; event.target.disabled = false; }
    };
    const button = (label, answer, first) => el("button", { class: "btn" + (first ? " primary" : ""), type: "button", on: { click: say(answer) } }, label);
    const pair = (a) => el("div", { class: "changePair" }, el("p", { class: "nm" }, a.question),
      el("div", {}, el("div", { class: "kpiLabel" }, W.without(a.words_before)), el("p", { class: "answerText" }, a.before)),
      el("div", {}, el("div", { class: "kpiLabel" }, W.withIt(a.words_after)), el("p", { class: "answerText" }, a.after)),
      a.wrong.length ? el("p", { class: "nm" }, W.stillWrong, " ", el("span", { class: "quiet" }, a.wrong.join("; "))) : null);
    const test = el("button", { class: "btn primary", type: "button", on: { click: async () => {
      const said = test.closest(".change").querySelector(".said");
      test.disabled = true; test.textContent = W.trying; said.textContent = "";
      try { await api("/api/changes/test", { id: c.id }); load(); } catch (error) { said.textContent = error.message; test.disabled = false; test.textContent = W.tryIt; }
    } } }, W.tryIt);
    const waits = ["untested", "old"].includes(c.state), run = waits && !word ? el("pre", { class: "changeRun" }, `python3 evals/compare.py ${c.id} "${shop.shop}"`) : null;
    return el("div", { class: "change" },
      el("p", {}, badge(W.states[c.state], c.state === "ready" || c.state === "yes" ? "positive" : c.state === "broke" || c.state === "wrong" ? "warning" : undefined), " ", el("span", { class: "quiet" }, W.parts[c.part])),
      c.was ? [el("div", { class: "kpiLabel" }, W.out), el("p", { class: "changeLine quiet" }, c.was.replace(/^- /, ""))] : null,
      word ? [el("p", { class: "changeLine" }, W.word(word.word, called(word.means))), el("p", { class: "quiet" }, W.wordWhy)] : c.line ? [el("div", { class: "kpiLabel" }, W.add), el("p", { class: "changeLine" }, c.line.replace(/^- /, ""))] : null,
      c.why ? el("p", { class: "quiet" }, c.why) : null, c.miss && !c.decided ? el("p", { class: "quiet" }, W.suggested(c.times)) : null, c.since ? el("p", {}, W.since(c.since)) : null,
      c.state === "wrong" ? el("p", {}, c.wrong) : (word ? W.wordNotes : W.notes)[c.state] ? el("p", {}, (word ? W.wordNotes : W.notes)[c.state]) : null, run,
      r && c.state !== "old" && c.state !== "wrong" ? [el("p", {}, word ? W.wordScore(r) : W.score(r), " ", el("span", { class: "quiet" }, word ? W.wordTested(stamp(r.at)) : W.tested(stamp(r.at), r.shop))),
        ...r.broke.length ? [el("div", { class: "kpiLabel" }, W.broken), el("ul", { class: "plainList" }, r.broke.map((b) => el("li", {}, b.question, " ", el("span", { class: "quiet" }, word ? W.became(called(b.before), called(b.after)) : b.wrong.join("; ")))))] : [],
        r.loose.after > r.loose.before ? el("p", {}, W.loose(r.loose)) : null,
        ...word ? [c.state === "ready" ? el("p", {}, W.wordYours) : null] : r.aim.map(pair)] : null,
      c.state === "yes" ? el("p", { class: "quiet" }, word ? W.wordInUse : W.inUse) : null,
      el("div", { class: "cardActions" }, word && waits ? test : null, c.state === "ready" ? button(W.yes, "yes", true) : null, c.decided ? null : button(W.no, "no"), c.may_undo ? button(W.back, "back") : null),
      el("p", { class: "said act", role: "status" }));
  }

  // Something that keeps going wrong: what was asked, and the one thing that can be done about it.
  function missCard(m) {
    const M = A.misses;
    const suggest = el("button", { class: "btn primary", type: "button", on: { click: async () => {
      const said = suggest.closest(".change").querySelector(".said");
      suggest.disabled = true; suggest.textContent = M.thinking; said.textContent = "";
      try { await api("/api/changes/suggest", { key: m.key }); load(); } catch (error) { said.textContent = error.message; suggest.disabled = false; suggest.textContent = M.suggest; }
    } } }, M.suggest);
    const copy = el("button", { class: "btn", type: "button", on: { click: async () => {
      try { await navigator.clipboard.writeText(M.request(M.kinds[m.kind], M.needs[m.need] ?? m.need, m)); copy.textContent = M.copied; } catch { /* no clipboard here */ }
    } } }, M.copy);
    const aside = el("button", { class: "btn", type: "button", on: { click: () => { const kept = readTodo(); kept.seen[m.key] = m.last; writeTodo(kept); load(); } } }, M.aside);
    return el("div", { class: "change" },
      el("p", {}, el("span", { class: "nm" }, M.kinds[m.kind]), " ", el("span", { class: "quiet" }, `${M.needs[m.need] ?? m.need} · ${M.times(m.times, stamp(m.last))}`)),
      m.missing.length ? el("p", { class: "quiet" }, `${M.missing}: ${m.missing.join("; ")}`) : null,
      el("div", { class: "kpiLabel" }, M.asked), el("ul", { class: "plainList" }, m.asked.map((a) => el("li", {}, a.question, a.note ? el("span", { class: "quiet" }, ` ${a.note}`) : null))),
      m.what === "line" ? null : el("p", { class: "quiet" }, M[m.what]),
      el("div", { class: "cardActions" }, m.what === "build" ? copy : m.what === "line" ? suggest : null, aside),
      el("p", { class: "said act", role: "status" }));
  }

  const answers = (rows, none) => rows.length ? table([
    { head: A.cols.question, cls: "wrap", cell: (r) => [el("span", { class: "nm" }, r.question), el("span", { class: "under" }, stamp(r.at))] },
    { head: A.cols.why, cls: "wrap", cell: (r) => r.flags.join(" · ") || (r.verdict === "wrong" ? A.states.wrong : "") },
    { head: A.cols.state, cell: state }], rows, { open: openAnswer }) : el("p", { class: "empty" }, none);

  // One week: what to read first, then what came up. Every count is made by code (week.ts).
  function weekView(w) {
    const K = A.week, c = w.counts, at = w.weeks.findIndex((x) => x.week === w.week);
    const go = (to, words) => to ? el("a", { class: "fullPage", style: "margin-right:16px", href: `#accuracy/week/${to.week}` }, words) : null;
    // in the shops' own time, or a question of Monday morning would carry Sunday's date for a reader in Europe
    const there = (iso) => new Date(iso).toLocaleString(LOCALE, { timeZone: "Asia/Jakarta", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const need = (key) => A.misses.needs[key] ?? key, back = el("a", { class: "fullPage back", href: "#accuracy" }, A.backHere);
    if (!w.week) return [back, el("p", { class: "empty" }, K.none)];
    return [back, el("h2", { class: "todoTitle" }, K.of(day(w.week)), w.so_far ? [" ", badge(K.soFar)] : null),
      el("p", { class: "quiet", style: "margin-bottom:12px" }, K.zone),
      el("p", {}, go(w.weeks[at + 1], K.before), go(w.weeks[at - 1], K.after)),
      el("div", { class: "kpiRow" },
        kpi(K.questions, number(c.questions), K.how(c.typed, c.tapped), "total"),
        kpi(K.full, c.counted ? A.of(c.full, c.counted) : "–", K.fullNote(c.kept, c.unlabelled)),
        kpi(K.days, A.of(c.owner_days, 7), K.daysNote(c.days)),
        kpi(K.told, number(c.decisions + c.corrections), K.toldNote(c.decisions, c.corrections))),
      c.first ? el("p", { class: "weekFirst" }, K.first(need(c.first), c.needs.find((n) => n.need === c.first))) : null,
      section(K.read, K.readAbout, w.read.length ? table([
        { head: A.cols.question, cls: "wrap", cell: (r) => [el("span", { class: "nm" }, r.question || K.gone), el("span", { class: "under" }, there(r.at))] },
        { head: A.cols.why, cls: "wrap", cell: (r) => [K.whys[r.why], ["not_answered", "partly"].includes(r.why) && (K.reasons[r.reason] || r.missing)
          ? el("span", { class: "under" }, [K.reasons[r.reason], r.missing].filter(Boolean).join(": ")) : null] },
        { head: A.cols.state, cell: state }], w.read, { open: (r, row) => openAnswer(r, row, there) }) : el("p", { class: "empty" }, K.nothing), w.more ? el("p", { class: "quiet" }, K.more(w.more)) : null),
      section(K.needs, K.needsAbout, c.needs.length ? table([{ head: K.need, cell: (n) => need(n.need) }, { head: K.asked, n: true, cell: (n) => number(n.asked) },
        { head: K.full, n: true, cell: (n) => n.counted ? A.of(n.full, n.counted) : "–" }], c.needs) : el("p", { class: "empty" }, K.noNeeds)),
      w.decided.length ? section(K.decided, null, table([{ head: K.said, cls: "wrap", cell: (r) => [el("span", { class: "nm" }, r.question || K.gone), el("span", { class: "under" }, there(r.at))] },
        { head: K.item, cell: (r) => r.told_item ?? "" }], w.decided, { open: (r, row) => openAnswer(r, row, there) }), w.more_decided ? el("p", { class: "quiet" }, K.more(w.more_decided)) : null) : null,
      c.ordered + c.changed + c.not_ordered ? el("p", {}, K.did(c)) : null].filter(Boolean);
  }

  async function load() {
    try {
      if (weekly) return body.replaceChildren(...weekView(await api(`/api/week?week=${encodeURIComponent(asked)}`)));
      const [{ changes, misses = [], failed }, waiting, d] = await Promise.all([api("/api/changes").catch((error) => ({ changes: [], failed: error.message })),      // the rest of the page still shows
        api("/api/accuracy"), listed ? null : api("/api/accuracy?all=1")]);
      const seen = readTodo().seen, W = A.changes;
      const undecided = changes.filter((c) => !c.decided), inUse = changes.filter((c) => c.state === "yes");      // turned down or taken back: kept in its file, off the page
      const again = misses.filter((m) => !(m.what === "line" && m.line) && seen[m.key] !== m.last), unread = waiting.rows.filter((r) => !r.verdict);
      const open = Object.fromEntries([...undecided.map((c) => [`change ${c.id}`, c.word ? W.word(c.word.word, S.learn.means[c.word.means]) : (c.line ?? c.was ?? c.id).replace(/^- /, "")]),
        ...again.map((m) => [`miss ${m.key}`, A.misses.kinds[m.kind]]), ...unread.map((r) => [`answer ${r.id}`, r.question])]);
      const { total, left, finished } = todoRound(open, (id) => failed && /^(change|miss) /.test(id), listed);
      if (listed) {
        body.replaceChildren(...[
        el("a", { class: "fullPage back", href: "#accuracy" }, A.backHere), el("h2", { class: "todoTitle" }, S.todo.title), howFar(total - left, total, S.todo.done(total - left, total)),
        left || failed ? null : el("p", { class: "todoEnd" }, total ? S.todo.allDone : S.todo.nothing),
        failed ? section(W.title, null, el("p", {}, failed)) : undecided.length ? section(W.title, W.about, ...undecided.map(changeCard)) : null,
        again.length ? section(A.misses.title, A.misses.about, ...again.map(missCard)) : null,
        unread.length ? section(A.review, A.reviewAbout, answers(unread)) : null,
        finished.length ? section(S.todo.finished, null, el("ul", { class: "todoDone" }, finished.map((words) => el("li", {}, words)))) : null].filter(Boolean));
        [...body.querySelectorAll(".change .primary")].slice(1).forEach((b) => b.classList.remove("primary"));      // one main step on a page
        return;
      }
      const t = d.totals, run = d.runs.find((r) => !r.partial) ?? d.runs[0];
      body.replaceChildren(
        ...[suggestionBox(S.todo.waits(left), total - left, total, () => { location.hash = "#accuracy/suggestions"; })].filter(Boolean),
        el("div", { class: "kpiRow" },
          kpi(C.test, run ? A.of(run.passed, run.questions) : C.noRun, run ? C.testNote(stamp(run.at), run.traced, run.questions) : C.noRunNote, "total"),
          kpi(C.clean, t.answers ? A.percent(t.clean, t.answers) : "–", C.cleanNote(t.answers)),
          kpi(C.auditor, d.agreement.judged ? A.percent(d.agreement.agreed, d.agreement.judged) : C.auditorNone, C.auditorNote(d.agreement)),
          kpi(C.waiting, number(t.waiting), C.waitingNote(t))),
        el("p", {}, el("a", { class: "fullPage", href: "#accuracy/week" }, A.week.open)),
        ...[failed ? section(W.title, null, el("p", {}, failed)) : inUse.length ? section(W.inUseTitle, null, ...inUse.map(changeCard)) : null].filter(Boolean),
        section(A.given, null, answers(d.rows, A.noneAll)),
        section(A.runs, A.runsAbout, d.runs.length ? table([
          { head: A.runCols.when, cell: (r) => [stamp(r.at), r.partial ? [" ", badge(A.partial)] : null] },
          { head: A.runCols.score, n: true, cell: (r) => A.of(r.passed, r.questions) },
          { head: A.runCols.traced, n: true, cell: (r) => A.of(r.traced, r.questions) },
          { head: A.runCols.long, n: true, cell: (r) => number(r.over_words) },
          { head: A.runCols.cost, cell: (r) => A.cost(r) },
          { head: A.runCols.failed, cls: "wrap", cell: (r) => r.results.filter((x) => !x.passed).map((x) => x.id).join(", ") || A.noneFailed }], d.runs)
          : el("p", { class: "empty" }, C.noRunNote)),
        section(A.auditorTitle, A.auditorAbout, el("div", { class: "kpiRow" },
          ["supported", "not_supported", "cannot_tell", "not_audited"].map((k) => kpi(A.verdicts[k], number(t[k]), "")))),
        section(A.flagsTitle, null, d.flags.length ? table([{ head: A.cols.why, cell: (f) => f.flag }, { head: A.weekCols.answers, n: true, cell: (f) => number(f.n) }], d.flags)
          : el("p", { class: "empty" }, A.noFlags)),
        ...(d.weeks.length ? [section(A.weeksTitle, null, table([
          { head: A.weekCols.week, cell: (w) => day(w.week) }, { head: A.weekCols.answers, n: true, cell: (w) => number(w.answers) },
          { head: A.weekCols.clean, n: true, cell: (w) => A.of(w.clean, w.answers) }, { head: A.weekCols.wrong, n: true, cell: (w) => number(w.wrong) }], d.weeks, { open: (w) => { location.hash = `#accuracy/week/${w.week}`; } }))] : []));
    } catch (error) { body.replaceChildren(el("p", { class: "act" }, error.message)); }
  }
  load();
  return listed || weekly ? [body] : [el("p", { class: "quiet", style: "margin-bottom:18px" }, A.about), body];
}
function openChat() {
  chat.replaceChildren(el("div", { class: "chatHead" }, el("span", {}, el("span", {}, "✦"), S.top.assistant),
    el("button", { type: "button", "aria-label": S.ask.close, on: { click: () => { chatOpen = false; show(); } } }, "✕")), ...askView(false, talk));
  chat.hidden = false;
  wrap.classList.add("chatting");
}
function hideChat() {
  chat.hidden = true; chat.replaceChildren();
  wrap.classList.remove("chatting");
}

// ---------------------------------------------------------------- Lists

const L = S.list, C = S.list.cols;
const stamp = (iso) => { if (!iso) return ""; const d = new Date(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const source = (r) => r.source_file ? `${r.source_file}, ${L.row(r.source_row)}` : "";
// A sales or purchase line: what and how much first, then where it is written down. The document
// carries the file and row it was read from underneath, and the date comes last.
const lineHead = [{ head: C.item, cls: "wrap", cell: itemCell },
  { head: C.qty, n: true, cell: (r) => r.line_type === "return" ? [badge("return"), " −" + qty(r.quantity, r.unit)] : qty(r.quantity, r.unit) }];
const lineTail = [{ head: C.doc, cell: (r) => [r.document_no, el("span", { class: "under" }, source(r))] }, { head: C.date, cell: (r) => day(r.date) }];
const checkCols = [
  { head: C.item, cls: "wrap", cell: itemCell }, { head: C.opening, n: true, cell: (r) => number(r.opening_qty) }, { head: C.bought, n: true, cell: (r) => number(r.purchased_qty) },
  { head: C.sold, n: true, cell: (r) => number(r.sold_qty) }, { head: C.adjusted, n: true, cell: (r) => number(r.adjustment_qty) },
  { head: C.expected, n: true, cell: (r) => number(r.expected) }, { head: C.stock, n: true, cell: (r) => r.in_stock === null ? "" : qty(r.in_stock, r.unit) },
  { head: C.result, cell: (r) => badge(r.result) },
];
const trendCols = [
  { head: C.item, cls: "wrap", cell: itemCell }, { head: C.now, n: true, cell: (r) => qty(r.sold_this_window, r.unit) },
  { head: C.before, n: true, cell: (r) => qty(r.sold_window_before, r.unit) },
  { head: C.change, n: true, cell: (r) => el("span", { style: `color:var(--${r.change > 0 ? "positive" : r.change < 0 ? "red" : "gray-400"})` }, (r.change > 0 ? "+" : "") + number(r.change)) },
];
const under = (text) => el("span", { class: "quiet" }, text);
// What each page of a list shows. Rows that are an item open the item window.
const LISTS = {
  running_out: { open: true, cols: [{ head: C.item, cls: "wrap", cell: itemCell }, { head: C.stock, n: true, cell: (r) => qty(r.in_stock, r.unit) }, { head: C.speed, cell: (r) => r.selling_speed },
    { head: C.days, n: true, cell: (r) => r.days_of_stock_left ?? "" }, { head: C.atRisk, n: true, cell: (r) => r.pieces_at_risk ? qty(r.pieces_at_risk, r.unit) : "" },
    { head: C.status, cell: (r) => badge(r.status) }] },
  to_order: { open: true, cols: [{ head: C.item, cls: "wrap", cell: itemCell }, { head: C.suggested, n: true, cell: (r) => r.suggested_order === null ? "" : r.at_least ? L.atLeast(qty(r.suggested_order, r.unit)) : qty(r.suggested_order, r.unit) },
    { head: C.stock, n: true, cell: (r) => qty(r.in_stock, r.unit) }, { head: C.speed, cell: (r) => r.selling_speed },
    { head: C.lastOrder, n: true, owner: true, cell: (r) => r.last_order_quantity ? [qty(r.last_order_quantity, r.unit), el("span", { class: "under" }, day(r.last_order_date))] : "" },
    { head: C.status, cell: (r) => badge(r.status) }] },
  check_first: { open: true, cols: [{ head: C.item, cls: "wrap", cell: itemCell }, { head: C.stock, n: true, cell: (r) => qty(r.in_stock, r.unit) }, { head: C.speed, cell: (r) => r.selling_speed },
    { head: C.lastSale, cell: (r) => r.last_sale ? day(r.last_sale) : S.analytics.never }, { head: C.status, cell: (r) => badge(r.status) }] },
  not_selling: { open: true, cols: [{ head: C.item, cls: "wrap", cell: itemCell }, { head: C.stock, n: true, cell: (r) => qty(r.in_stock, r.unit) },
    { head: C.lastSale, cell: (r) => r.last_sale ? day(r.last_sale) : S.analytics.never }] },
  selling_more: { open: true, cols: trendCols },
  selling_less: { open: true, cols: trendCols },
  items: { open: true, groups: "#data/items", cols: [{ head: C.item, cls: "wrap", cell: itemCell }, { head: C.stock, n: true, cell: (r) => qty(r.in_stock, r.unit) }, { head: C.speed, cell: (r) => r.selling_speed },
    { head: C.days, n: true, cell: (r) => r.days_of_stock_left ?? "" }, { head: C.lastSale, cell: (r) => r.last_sale ? day(r.last_sale) : S.analytics.never },
    { head: C.status, cell: (r) => badge(r.status) }] },
  sales: { open: true, filters: ["sale", "return"], after: () => shop?.role === "owner" ? el("p", { class: "note" }, S.analytics.amountNote(shop?.overview?.revenue_basis)) : null,
    cols: [...lineHead, { head: C.amount, n: true, cls: "n money", owner: true, cell: (r) => r.amount === null || r.amount === undefined ? "" : S.analytics.rupiah(r.line_type === "return" ? -r.amount : r.amount) },
      { head: C.channel, cell: (r) => say(r.channel ?? "") }, ...lineTail] },
  purchases: { open: true, filters: ["purchase", "return"], cols: [...lineHead, ...lineTail] },
  stock: { open: true, cols: checkCols },
  not_adding_up: { open: true, cols: checkCols },
  adjusted: { open: true, cols: checkCols },
  top_sellers: { open: true, cols: [{ head: C.item, cls: "wrap", cell: itemCell }, { head: C.times, n: true, cell: (r) => number(r.times_sold_in_window) },
    { head: C.now, n: true, cell: (r) => qty(r.sold_in_window, r.unit) }, { head: C.timesSince, n: true, cell: (r) => number(r.times_sold_since_start) },
    { head: C.sinceStart, n: true, cell: (r) => qty(r.sold_since_start, r.unit) }, { head: C.stock, n: true, cell: (r) => r.in_stock === null ? "" : qty(r.in_stock, r.unit) }] },
  categories: { cols: [{ head: C.category, cls: "wrap", cell: (r) => el("div", { class: "who" }, tile({ item_name: r.category, category: r.category }), el("span", { class: "nm" }, r.category)) }, { head: C.unit, cell: (r) => r.unit },
    { head: C.items, n: true, cell: (r) => number(r.items) }, { head: C.itemsSold, n: true, cell: (r) => number(r.items_sold_in_window) },
    { head: C.times, n: true, cell: (r) => number(r.times_sold_in_window) }, { head: C.now, n: true, cell: (r) => qty(r.sold_in_window, r.unit) },
    { head: C.before, n: true, cell: (r) => qty(r.sold_window_before, r.unit) }, trendCols[3]] },
  reorders: { open: true, cols: [{ head: C.item, cls: "wrap", cell: itemCell }, { head: C.timesBought, n: true, cell: (r) => number(r.times_bought) },
    { head: C.boughtQty, n: true, cell: (r) => qty(r.bought, r.unit) }, { head: C.lastBought, cell: (r) => r.last_purchase ? day(r.last_purchase) : "" },
    { head: C.daysSince, n: true, cell: (r) => r.days_since_last_purchase ?? "" }, { head: C.every, n: true, cell: (r) => r.days_between_purchases ?? "" },
    { head: C.supplier, cls: "wrap", cell: (r) => [r.last_supplier ?? "", r.suppliers > 1 ? under(` of ${r.suppliers}`) : ""] },
    { head: C.stock, n: true, cell: (r) => r.in_stock === null ? "" : qty(r.in_stock, r.unit) }] },
  suppliers: { cols: [{ head: C.name, cls: "wrap", cell: (r) => el("span", { class: "nm" }, r.supplier) }, { head: C.purchases, n: true, cell: (r) => number(r.purchases) },
    { head: C.items, n: true, cell: (r) => number(r.items) }, { head: C.onlySource, n: true, cell: (r) => number(r.only_source_items) },
    { head: C.firstBought, cell: (r) => day(r.first_purchase) }, { head: C.lastBought, cell: (r) => day(r.last_purchase) }] },
  prices: { open: true, after: () => el("p", { class: "note" }, S.analytics.priceNote(shop?.overview?.price_basis)), cols: [{ head: C.item, cls: "wrap", cell: itemCell },
    { head: C.unit, cell: (r) => r.unit ?? "" },
    { head: C.price, n: true, cell: (r) => r.selling_price === null ? under(S.analytics.noPrice) : S.analytics.rupiah(r.selling_price) },
    { head: C.stock, n: true, cell: (r) => r.in_stock === null ? "" : qty(r.in_stock, r.unit) }] },
  files: { open: (r) => { location.hash = fileAddress(r.section, r.source_file); }, after: () => el("p", { class: "note" }, L.filesGap),
    cols: [{ head: C.file, cell: (r) => el("span", { class: "nm" }, r.source_file) }, { head: C.section, cell: (r) => L.sections[r.section] ?? r.section },
    { head: C.lastLoaded, cell: (r) => r.last_loaded ? stamp(r.last_loaded) : under(L.notYet) },
    { head: C.lines, n: true, cell: (r) => number(r.lines) }, { head: C.docs, n: true, cell: (r) => number(r.documents) },
    { head: C.pieces, n: true, cell: (r) => number(r.pieces) }, { head: C.covers, cell: (r) => S.importing.span(day(r.first_date), day(r.last_date)) }] },
  loads: { after: () => el("button", { class: "replay", type: "button", on: { click: () => playReceipt() } }, S.receipt.replay), cols: [{ head: C.loaded, cell: (r) => stamp(r.loaded_at) }, { head: C.section, cell: (r) => L.sections[r.section] ?? r.section }, { head: C.file, cell: (r) => r.file },
    { head: C.made, cell: (r) => stamp(r.file_made_at) }, { head: C.rowsIn, n: true, cell: (r) => number(r.rows) },
    { head: C.state, cell: (r) => r.latest ? badge(L.current, "positive") : badge(L.replaced) }] },
};

// ---------------------------------------------------------------- The Items page: bubbles, tiles, and an item that opens in place

const nearlyOut = (r) => Number(r.in_stock) <= 0 ? L.left.none : r.days_of_stock_left === null ? L.left.still : r.days_of_stock_left < 1 ? L.left.today : L.left.days(number(r.days_of_stock_left));
/** How long the stock lasts, as a bar in the colour of the status. A full bar is 90 days or more. */
const leftBar = (r) => { const d = Number(r.in_stock) <= 0 ? 0 : r.days_of_stock_left ?? 0, tone = TONES[r.status] ?? "";
  return el("div", { class: "leftBar" }, el("div", { class: `track ${tone}`, "aria-hidden": "true" }, el("i", { style: `width:${d > 0 ? Math.max(3, Math.min(100, d / 90 * 100)) : 0}%` })), el("span", { class: "under" }, nearlyOut(r))); };
const bubbleCols = [{ head: C.item, cls: "wrap", cell: itemCell }, { head: C.stock, n: true, cell: (r) => el("b", { class: "nm" }, qty(r.in_stock, r.unit)) }, { head: C.days, cls: "left", cell: leftBar }, { head: C.status, cell: (r) => badge(r.status) }];
const askFresh = (question) => { if (talk.busy) return; newChat(); location.hash = "#ask"; ask(question); };

/** Pressing a bubble opens it where it stands. One is open at a time; pressing it again closes it. */
function openHere(r, tr) {
  const wasOpen = tr.getAttribute("aria-expanded") === "true", all = tr.parentNode;
  for (const other of all.querySelectorAll('[aria-expanded="true"]')) { other.setAttribute("aria-expanded", "false"); other.nextElementSibling.remove(); }
  if (wasOpen) return;
  const O = L.opened, fact = (k, v) => el("div", {}, el("span", { class: "under" }, k), v);
  const suggests = el("span", {}, "…");
  api(`/api/item?code=${encodeURIComponent(r.item)}`).then(({ advice: a }) => {
    if (!a) return suggests.parentNode.remove();
    suggests.textContent = a.advice !== "order" ? (r.last_sale ? O[a.advice] : O.never) : a.suggested_order === null ? L.round.noFigure : O.order(a.at_least ? L.atLeast(qty(a.suggested_order, r.unit)) : qty(a.suggested_order, r.unit));
  }).catch(() => { suggests.textContent = S.failed; });
  tr.setAttribute("aria-expanded", "true");
  tr.after(el("tr", { class: "unfolded" }, el("td", { colspan: String(tr.cells.length) }, el("div", { class: "moreIn" },
    fact(C.speed, r.selling_speed), fact(C.lastSale, r.last_sale ? day(r.last_sale) : S.analytics.never), fact(O.suggests, suggests),
    el("div", { class: "moreDo" }, el("button", { class: "btn", type: "button", on: { click: () => askFresh(O.question(r.item_name)) } }, O.ask),
      el("button", { class: "btn", type: "button", on: { click: () => openItem(r, tr) } }, O.more))))));
}
/** The items as a grid of cards in their category's colour. A card opens the panel beside the page, so the grid stays. */
const tileGrid = (rows) => el("div", { class: "tileGrid" }, rows.map((r) => {
  const card = el("button", { class: "itemCard", type: "button", style: `--c:${colourOf(r.category)}`, on: { click: () => openItem(r, card) } }, tile(r),
    el("span", { class: "nm" }, r.item_name), el("span", {}, L.inStock(qty(r.in_stock, r.unit))), el("span", {}, nearlyOut(r)), badge(r.status));
  return card; }));
const readView = () => { try { return localStorage.getItem("plumb-view") === "tiles" ? "tiles" : "bubbles"; } catch { return "bubbles"; } };

// ---------------------------------------------------------------- The order round: what to order, one card at a time

// What the person decided stays in this browser, for this shop and these stock figures. Quantities are never kept: they come from the server each time.
const ROUND = () => `plumb-round-${shop?.shop ?? ""}`;
let roundHere = null;      // for a browser that keeps nothing: used only once writing has failed
function readRound() {
  let kept = roundHere;
  if (!kept) try { kept = JSON.parse(localStorage.getItem(ROUND())); } catch { /* damaged or closed off */ }
  return { stock: shop?.overview?.data_date, said: kept?.stock === shop?.overview?.data_date && Array.isArray(kept?.said) ? kept.said.filter((x) => Array.isArray(x) && typeof x[0] === "string") : [] };
}
const writeRound = (kept) => { try { localStorage.setItem(ROUND(), JSON.stringify(kept)); roundHere = null; } catch { roundHere = kept; /* until the page is closed */ } };
async function allToOrder() {
  const page = (n) => api(`/api/data?list=to_order&page=${n}&q=`), first = await page(1);
  return [first, ...await Promise.all(Array.from({ length: first.pages - 1 }, (_, i) => page(i + 2)))].flatMap((d) => d.rows);
}
/** The box above the items. Nothing to order, no box. */
function roundBox() {
  const R = L.round, place = el("div", { class: "roundPlace" });
  const draw = async (back) => {
    const rows = await allToOrder(), said = new Map(readRound().said), done = rows.filter((r) => said.has(r.item)).length, mine = rows.filter((r) => said.get(r.item) === "yes").length;
    place.replaceChildren(rows.length ? el("button", { class: "suggestionBox", type: "button", on: { click: () => orderRound(rows, (back) => draw(back).catch(() => {})) } },
      el("span", { class: "boxTop" }, el("b", {}, R.title(number(rows.length))), el("span", { class: "go" }, done >= rows.length ? R.list : done ? R.goOn : R.start)),
      el("span", {}, mine ? R.chosen(number(mine)) : R.about), done ? howFar(done, rows.length, R.done(number(done), number(rows.length))) : null) : "");
    if (back) place.querySelector("button")?.focus();
  };
  draw().catch((error) => place.replaceChildren(el("p", { class: "act" }, error.message)));
  return place;
}
function orderRound(rows, after) {
  const R = L.round, box = el("dialog", { class: "round", "aria-label": R.name });
  const buy = (r) => r.suggested_order === null ? R.noFigure : r.at_least ? L.atLeast(qty(r.suggested_order, r.unit)) : qty(r.suggested_order, r.unit);
  // What was decided is read again at each press, so a second tab loses nothing. New stock figures end the round: its quantities are old.
  const stock = shop?.overview?.data_date;
  let dealt = 0;
  const set = (change) => {
    if (performance.now() - dealt < 300) return;      // the second half of a double press is not an answer about the next card
    if (shop?.overview?.data_date !== stock) return box.close();
    writeRound({ stock, said: change(readRound().said) }); draw(true); };
  const say = (code, what) => set((said) => [...said.filter(([c]) => c !== code), [code, what]]);
  const button = (cls, words, go) => el("button", { class: cls, type: "button", on: { click: go } }, words);
  function draw(moved) {
    const said = readRound().said.filter(([code]) => rows.some((r) => r.item === code)), known = new Map(said), r = rows.find((x) => !known.has(x.item));
    const mine = rows.filter((x) => known.get(x.item) === "yes"), back = said.length ? button("link", R.undo, () => set((now) => now.slice(0, -1))) : null;
    const top = el("header", {}, el("b", {}, R.name), button("btn", R.close, () => box.close()));
    const far = howFar(said.length, rows.length, R.done(number(said.length), number(rows.length)));
    let main;
    if (r) {
      main = button("btn primary", R.yes, () => say(r.item, "yes"));
      box.replaceChildren(...[top, far, el("div", { class: "roundCard" + (moved ? " dealt" : ""), style: `--c:${colourOf(r.category)}` }, tile(r), el("h2", { tabindex: "-1" }, r.item_name),
        el("p", {}, `${L.inStock(qty(r.in_stock, r.unit))}. ${nearlyOut(r)}. ${R.speed(r.selling_speed)}`),
        r.last_order_quantity ? el("p", {}, R.lastTime(qty(r.last_order_quantity, r.unit), day(r.last_order_date))) : null,
        el("p", { class: "buy" }, r.suggested_order === null ? buy(r) : L.opened.order(buy(r))), r.one_sale_leads ? el("p", {}, R.one) : null),
        el("div", { class: "roundTwo" }, button("btn", R.no, () => say(r.item, "no")), main), back].filter(Boolean));
    } else {
      main = button("btn primary", mine.length ? R.copy : R.again, async () => {
        if (!mine.length) return set(() => []);
        const text = [R.heading(day(stock)), ...mine.map((x) => `${x.item_name} (${x.item}): ${buy(x)}`)].join("\n");
        try { await navigator.clipboard.writeText(text); main.textContent = R.copied; }
        catch { const by = el("textarea", { readonly: true, "aria-label": R.byHand }); by.value = text; main.replaceWith(el("p", { class: "quiet" }, R.byHand), by); by.focus(); by.select(); } });
      box.replaceChildren(...[top, far, el("h2", { tabindex: "-1" }, R.end(number(mine.length))),
        mine.length ? el("ul", { class: "roundList" }, mine.map((x) => el("li", { style: `--c:${colourOf(x.category)}` }, tile(x), el("span", { class: "nm" }, x.item_name), el("b", {}, buy(x)),
          el("button", { class: "close", type: "button", "aria-label": R.take(x.item_name), on: { click: () => say(x.item, "no") } }, "×")))) : null,
        main, el("div", { class: "row" }, mine.length ? button("link", R.again, () => set(() => [])) : null, back), el("p", { class: "quiet" }, R.note)].filter(Boolean));
    }
    dealt = moved ? performance.now() : 0;
    box.querySelector("h2").focus();      // so a screen reader says the new item, and a held key presses nothing
  }
  const other = (e) => { if (e.key === ROUND()) draw(); }, left = () => box.close();
  addEventListener("storage", other); addEventListener("hashchange", left);
  box.addEventListener("keydown", (e) => { if (e.key === "Escape") e.stopPropagation(); else if (e.repeat && e.key === "Enter") e.preventDefault(); });
  box.addEventListener("close", () => { removeEventListener("storage", other); removeEventListener("hashchange", left); box.remove(); after(true); });
  document.body.append(box);
  box.showModal();
  draw();
}

/** Page numbers: the first, the last, and the ones around where you are. */
function pager(data, size, go) {
  if (data.pages <= 1) return "";
  const p = data.page, last = data.pages;
  let shown = [];
  if (last <= 7) shown = Array.from({ length: last }, (_, i) => i + 1);
  else {
    shown.push(1);
    if (p > 3) shown.push("…");
    for (let i = Math.max(2, p - 1); i <= Math.min(last - 1, p + 1); i++) shown.push(i);
    if (p < last - 2) shown.push("…");
    shown.push(last);
  }
  const step = (label, name, to, off) => el("button", { type: "button", "aria-label": name, disabled: off, on: { click: () => go(to) } }, label);
  return el("div", { class: "pager" }, el("span", {}, L.range(number((p - 1) * size + 1), number(Math.min(p * size, data.total)), number(data.total))),
    el("div", {}, step("‹", L.previous, p - 1, p <= 1),
      shown.map((n) => n === "…" ? el("span", { style: "padding:4px 6px" }, "…") : el("button", { type: "button", "aria-current": n === p ? "page" : null, on: { click: () => go(n) } }, String(n))),
      step("›", L.next, p + 1, p >= last)));
}

/** One list as a page of its own: search, a count, 25 rows, and page numbers. */
// A list with groups keeps the chosen group and family in the address, such as #data/items/Mirror/BEVEL,
// so each one is a page of its own that can be linked to and the back button works.
function listPage(name) {
  const def = LISTS[name];
  const [, , g, f] = def.groups ? location.hash.slice(1).split("/").map((part) => { try { return decodeURIComponent(part); } catch { return ""; } }) : [];
  const state = { page: 1, q: searchFor?.name === name ? searchFor.q : "", group: g ?? "", family: g && f ? f : "", filters: {} };
  searchFor = null;
  const address = (group, family) => def.groups + (group ? "/" + encodeURIComponent(group) + (family ? "/" + encodeURIComponent(family) : "") : "");
  const count = el("span", { class: "quiet" });
  const body = el("div");
  const foot = el("div");
  let rows = [], view = def.groups ? readView() : "";      // the Items page has two looks: bubbles and tiles
  const drawRows = () => body.replaceChildren(!rows.length ? el("p", { class: "empty" }, L.none) : view === "tiles" ? tileGrid(rows) : view ? table(bubbleCols, rows, { open: openHere, here: true })
    : table(def.cols.filter((c) => !c.owner || shop?.role === "owner"), rows, def.open ? { open: typeof def.open === "function" ? def.open : openItem } : {}));
  const pickView = view && el("div", { class: "figurePick", role: "group", "aria-label": L.view.label }, ["bubbles", "tiles"].map((v) => el("button", { type: "button", "aria-pressed": String(v === view), on: { click: (e) => {
    view = v; try { localStorage.setItem("plumb-view", v); } catch { /* not kept, that is all */ }
    for (const b of e.currentTarget.parentNode.children) b.setAttribute("aria-pressed", String(b === e.currentTarget));
    drawRows(); } } }, L.view[v])));
  const sum = def.filters ? el("div", { class: "kpiRow" }) : null;
  async function load() {
    try {
      const narrowed = Object.entries(state.filters).filter(([, v]) => v).map(([k, v]) => `&f_${k}=${encodeURIComponent(v)}`).join("");
      const data = await api(`/api/data?list=${name}&page=${state.page}&q=${encodeURIComponent(unsay(state.q))}&group=${encodeURIComponent(state.group)}&family=${encodeURIComponent(state.family)}${narrowed}`);
      count.textContent = state.q ? L.found(number(data.total), state.q) : L.rows(number(data.total));
      if (sum) sum.replaceChildren(...[
        data.total_amount === undefined || data.total_amount === null ? null
          : card(narrowed || state.q ? L.totalShown : L.totalAll, S.analytics.rupiah(data.total_amount), L.totalBasis(shop?.overview?.revenue_basis), { class: "kpiCard total" }),
        card(narrowed || state.q ? L.linesShown : L.linesAll, number(data.total), L.linesNote[name] ?? "")].filter(Boolean));
      rows = data.rows; drawRows();
      foot.replaceChildren(pager(data, 25, (to) => { state.page = to; load(); }));
    } catch (error) {
      body.replaceChildren(el("p", { class: "act" }, error.message));
    }
  }
  let timer;
  const search = el("input", { type: "text", id: `search-${name}`, "aria-label": L.search, placeholder: L.search, autocomplete: "off", maxlength: "100",
    on: { input: (e) => { clearTimeout(timer); timer = setTimeout(() => { state.q = e.target.value.trim(); state.page = 1; load(); }, 250); } } });
  search.value = state.q;
  // The bar of groups above the list: All, then one tab per group with how many rows it holds.
  const groupBar = def.groups ? el("nav", { class: "groupRow", "aria-label": L.groupsLabel }) : null;
  const familyBar = def.groups && state.group ? el("nav", { class: "chipRow", "aria-label": L.familiesLabel }) : null;
  const tab = (href, label, n, on, colour) => el("a", { href, "aria-current": on ? "page" : null, style: colour ? `--c:${colour}` : null }, label, el("span", { class: "n" }, number(n)));
  async function drawGroups() {
    try {
      const { groups } = await api(`/api/groups?list=${name}`);
      const all = groups.reduce((n, g) => n + g.rows, 0);
      groupBar.replaceChildren(tab(address(""), L.all, all, !state.group), ...groups.map((g) => tab(address(g.name), say(g.name), g.rows, state.group === g.name, colourOf(g.name))));
      if (!familyBar) return;
      // Inside a category: the families of items whose names start with the same word, and the rest as Other.
      const fam = await api(`/api/groups?list=${name}&group=${encodeURIComponent(state.group)}`);
      familyBar.replaceChildren(...(fam.families.length && !(fam.families.length === 1 && !fam.other) ? [tab(address(state.group), L.all, fam.total, true),
        ...fam.families.map((x) => tab(address(state.group, x.name), x.name, x.rows, false)),
        fam.other ? tab(address(state.group, fam.otherKey), L.other, fam.other, false) : null] : []));
    } catch (error) {
      groupBar.replaceChildren();
    }
  }
  // Filters: the kind of line, a range of dates and a category. Each one narrows the list on the server.
  let filterBar = null;
  if (def.filters) {
    const set = (key) => (e) => { state.filters[key] = e.target.value; state.page = 1; load(); };
    const pick = (key, label, options) => el("label", {}, el("span", {}, label), el("select", { on: { change: set(key) } }, el("option", { value: "" }, L.all), options.map(([v, t]) => el("option", { value: v }, t))));
    const date = (key, label) => el("label", {}, el("span", {}, label), el("input", { type: "date", on: { change: set(key) } }));
    const category = pick("category", L.filter.category, []);
    api("/api/groups?list=items").then(({ groups }) => category.querySelector("select").append(...groups.map((x) => el("option", { value: x.name }, say(x.name))))).catch(() => {});
    const clear = el("button", { class: "replay", type: "button", on: { click: () => { state.filters = {}; state.page = 1; for (const field of filterBar.querySelectorAll("select, input")) field.value = ""; load(); } } }, L.filter.clear);
    filterBar = el("div", { class: "filters", role: "group", "aria-label": L.filter.label },
      pick("type", L.filter.type, def.filters.map((v) => [v, L.filter.types[v]])), date("from", L.filter.from), date("to", L.filter.to), category, clear);
  }
  load();
  const list = [filterBar, el("div", { class: "bar" }, pickView || null, count, name === "files" || name === "loads" ? null : search), body, foot, def.after?.()].filter(Boolean);
  if (!def.groups) return { above: sum, inside: list, asList: true };
  if (state.family) {
    // A family is a page of its own: where it sits, its name, and only its items.
    const label = state.family === "~other" ? L.other : state.family;
    return { asList: true, title: label, sub: L.familyAbout(label, say(state.group), state.family === "~other"), inside: [
      el("nav", { class: "crumbs", "aria-label": L.crumbs }, el("a", { href: address("") }, S.tree.data.items), "›",
        el("a", { href: address(state.group) }, state.group), "›", el("span", {}, label)), ...list] };
  }
  drawGroups();
  return { inside: [state.group ? null : roundBox(), groupBar, familyBar, ...list].filter(Boolean), asList: true };
}

// ---------------------------------------------------------------- Pages that are not plain lists

// One drawn mark per section of the Sales dashboard, all in the same stroke.
const MARKS = {
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M12 2.5v2 M12 19.5v2 M2.5 12h2 M19.5 12h2 M5.3 5.3l1.4 1.4 M17.3 17.3l1.4 1.4 M5.3 18.7l1.4-1.4 M17.3 6.7l1.4-1.4", moon: "M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z",
  lines: "M6 3h12v18l-3-2-3 2-3-2-3 2z M9 8h6 M9 12h6",
  velocity: "M4 17a8 8 0 1 1 16 0 M12 17l4-6",
  trends: "M4 18l5-6 4 3 7-9 M15 6h5v5",
  sellers: "M4 20v-6h4v6 M10 20V7h4v13 M16 20v-9h4v9",
  buying: "M4 8l8-4 8 4v8l-8 4-8-4z M4 8l8 4 8-4 M12 12v8",
  prices: "M4 12V5h7l9 9-7 7z M8.5 9.5h.01",
  anomalies: "M12 4l9 16H3z M12 10v4 M12 17h.01",
  profit: "M6 11h12v9H6z M9 11V8a3 3 0 0 1 6 0v3",
};
const mark = (key) => { const NS = "http://www.w3.org/2000/svg", s = document.createElementNS(NS, "svg"), p = document.createElementNS(NS, "path");
  for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: "26", height: "26", fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) s.setAttribute(k, v);
  p.setAttribute("d", MARKS[key] ?? ""); p.setAttribute("pathLength", "1"); s.append(p); return s; };

// The overview of one analytics section: the few things worth knowing first, each with its leader in
// large type, the next two under it, and a link to the full list. Every figure is the top of a list
// the section already has, so the overview and the detail pages can never disagree.
const OVERVIEWS = {
  velocity: [
    { key: "running-out", list: "running_out", figure: (r) => qty(r.pieces_at_risk, r.unit), sub: (r) => S.overview.daysLeft(r.days_of_stock_left, r.status) },
    { key: "selling-more", list: "selling_more", figure: (r) => "+" + qty(r.change, r.unit), sub: (r) => S.overview.fromTo(qty(r.sold_window_before, r.unit), qty(r.sold_this_window, r.unit)) },
    { key: "selling-less", list: "selling_less", figure: (r) => qty(r.change, r.unit), sub: (r) => S.overview.fromTo(qty(r.sold_window_before, r.unit), qty(r.sold_this_window, r.unit)) },
    { key: "not-selling", list: "not_selling", figure: (r) => qty(r.in_stock, r.unit), sub: (r) => r.last_sale ? S.overview.lastSale(day(r.last_sale)) : S.analytics.never },
  ],
  sellers: [
    { key: "top", list: "top_sellers", figure: (r) => S.overview.times(number(r.times_sold_in_window)), sub: (r) => S.overview.sold(qty(r.sold_in_window, r.unit)) },
    { key: "categories", list: "categories", figure: (r) => S.overview.times(number(r.times_sold_in_window)), sub: (r) => S.overview.sold(qty(r.sold_in_window, r.unit)) },
  ],
};
function overviewPage(sectionKey) {
  const O = S.overview;
  const boxes = OVERVIEWS[sectionKey].map((d) => {
    const box = el("div", { class: "lead" }, el("div", { class: "kpiLabel" }, O.labels[d.key]), el("p", { class: "quiet" }, "…"));
    api(`/api/data?list=${d.list}&page=1&q=`).then(({ rows, total }) => {
      const name = (r) => r.item ? el("a", { href: itemAddress(r.item) }, r.item_name) : el("span", {}, r.category);
      const [first, ...rest] = rows.slice(0, 3);
      box.replaceChildren(el("div", { class: "kpiLabel" }, O.labels[d.key]),
        ...(first ? [el("div", { class: "leadName" }, name(first)), el("div", { class: "leadFigure" }, d.figure(first)), el("div", { class: "quiet" }, d.sub(first)),
          rest.length ? el("ol", { start: "2" }, rest.map((r) => el("li", {}, name(r), el("span", { class: "quiet" }, " " + d.figure(r))))) : null,
          el("a", { class: "seeAll", href: `#analytics/${sectionKey}/${d.key}` }, O.seeAll(number(total)))].filter(Boolean)
        : [el("p", { class: "quiet" }, O.none[d.key])]));
    }).catch((error) => box.replaceChildren(el("p", { class: "act" }, error.message)));
    return box;
  });
  return [el("div", { class: "leads" }, boxes)];
}

// Progress: one milestone per kind of data. Each is collected or not, from counts the server measured,
// and choosing one shows a card with the pages it unlocks. Below it, the files to keep sending.
function progressPage() {
  const P = S.imports.progress;
  let chosen = "";
  try { chosen = decodeURIComponent(location.hash.slice(1).split("/")[2] ?? ""); } catch { chosen = ""; }
  const body = el("div", {}, el("p", { class: "quiet" }, "…"));
  const ago = (iso, now) => { const d = Math.floor((new Date(now) - new Date(iso)) / 86400000); return d <= 0 ? P.today : d === 1 ? P.yesterday : P.daysAgo(d); };
  api("/api/progress").then(({ have: h, loaded, now }) => {
    // done: is it collected. figure: the measured fact shown on the card.
    const stones = [
      { key: "items", done: h.items > 0, figure: P.fig.items(number(h.items), number(h.with_category)), opens: ["#data/items", "#imports/suggestions"] },
      { key: "stock", done: h.stock > 0, figure: h.stock ? P.fig.stock(number(h.stock), day(h.stock_as_of)) : "", opens: ["#analytics/velocity/not-selling"] },
      { key: "sales", done: h.sales > 0, figure: h.sales ? P.fig.sales(number(h.sales), day(h.sales_to)) : "", opens: ["#analytics/lines", "#analytics/velocity/running-out", "#analytics/trends", "#analytics/sellers"] },
      { key: "purchases", done: h.purchases > 0, figure: h.purchases ? P.fig.purchases(number(h.purchases), number(h.with_supplier)) : "", opens: ["#data/purchases", "#analytics/buying"] },
      { key: "movements", done: h.movements > 0, figure: h.movements ? P.fig.movements(number(h.movements)) : "", opens: ["#data/stock", "#analytics/anomalies"] },
      { key: "prices", done: h.with_price > 0, figure: P.fig.prices(number(h.with_price), number(h.stock_items)), opens: ["#analytics/prices"] },
      { key: "tax", done: h.sales > 0 && h.tax_known === h.sales, figure: h.sales ? P.fig.tax(number(h.tax_known), number(h.sales)) : "", opens: ["#analytics/trends", "#analytics/lines"] },
      { key: "cost", done: false, figure: "", opens: [] },
    ];
    const got = stones.filter((s) => s.done).length;
    const pick = stones.find((s) => s.key === chosen) ?? stones.find((s) => !s.done) ?? stones[0];
    const label = (href) => { const [d, s, p] = href.slice(1).split("/"); return p ? `${S.tree[d][s]}: ${S.tree[s][p]}` : S.tree[d][s]; };
    const track = el("nav", { class: "stones", "aria-label": P.trackLabel }, stones.map((s, i) => el("a", {
      href: `#imports/progress/${s.key}`, class: (s.done ? "got" : "") + (s === pick ? " on" : ""), "aria-current": s === pick ? "true" : null },
      el("span", { class: "dot", "aria-hidden": "true" }, s.done ? "✓" : String(i + 1)), el("span", {}, P.names[s.key]))));
    const cardFor = (s) => el("div", { class: "stoneCard" + (s.done ? " got" : "") },
      el("div", { class: "kpiLabel" }, s.done ? P.collected : P.missing),
      el("b", {}, P.names[s.key]), el("p", {}, P.what[s.key]),
      s.figure ? el("p", { class: "fact" }, s.figure) : null,
      el("div", { class: "kpiLabel" }, s.done ? P.unlocked : P.wouldUnlock),
      el("ul", {}, [...s.opens.map((href) => el("li", {}, s.done ? el("a", { href }, label(href)) : el("span", {}, label(href)))),
        ...(P.also[s.key] ?? []).map((text) => el("li", { class: s.done ? null : "locked" }, text))]),
      s.done ? null : el("p", { class: "how" }, P.how[s.key]));
    const files = ["items", "stock", "sales", "purchases", "stock_rollforward"];
    const routine = el("div", { class: "routine" }, el("div", { class: "roomsHead" }, el("div", {}, el("b", {}, P.routineTitle), el("span", { class: "quiet" }, P.routineSub))),
      el("ol", {}, files.map((f) => { const at = loaded[f]; const old = at && (new Date(now) - new Date(at)) / 86400000 > 7;
        return el("li", {}, el("span", { class: "nm" }, L.sections[f]), el("span", { class: "quiet" }, P.why[f]),
          at ? badge(old ? P.due(ago(at, now)) : ago(at, now), old ? null : "positive") : badge(P.never)); })),
      el("a", { class: "replay", href: "#imports/new" }, P.goImport));
    body.replaceChildren(
      el("div", { class: "roomsHead" }, el("div", {}, el("b", {}, P.count(got, stones.length)), el("span", { class: "quiet" }, P.countSub)),
        el("div", { class: "meter", role: "img", "aria-label": P.count(got, stones.length) }, el("i", { style: `width:${Math.round(got / stones.length * 100)}%` }))),
      track, cardFor(pick), routine);
  }).catch((error) => body.replaceChildren(el("p", { class: "act" }, error.message)));
  return [body];
}

// What each load changed, one card per load, newest first. The sentences are built from counts the
// loader measured by comparing the shop's data just before the load with just after it.
function learnedPage() {
  const W = L.learned;
  const body = el("div", {}, el("p", { class: "quiet" }, "…"));
  const foot = el("div");
  let page = 1;
  const lines = (f) => {
    if (f.removed) return [["down", W.removed(f.removed.file, f.removed.section, number(f.removed.lines))]];
    const has = (p) => f.parts.includes(p), out = [];
    const grew = (part, x) => { if (!has(part)) return;
      const more = x.after - x.before;
      out.push([more > 0 ? "up" : more < 0 ? "down" : "same", W[part].lines(number(x.after), more, number(Math.abs(more)))]);
      if (x.to_after && x.to_after !== x.to_before) out.push(["up", W[part].reach(day(x.to_after), x.to_before ? day(x.to_before) : null)]); };
    if (f.first) out.push(["up", W.first]);
    if (has("items")) {
      if (!f.first && f.items.new) out.push(["up", [W.newItems(number(f.items.new)), el("span", { class: "quiet" }, " " + f.items.new_names.join(", ") + (f.items.new > f.items.new_names.length ? W.more : ""))]]);
      if (f.items.gone) out.push(["down", W.gone(number(f.items.gone))]);
      if (f.items.renamed) out.push(["same", W.renamed(number(f.items.renamed))]);
      if (f.first) out.push(["up", W.itemsFirst(number(f.items.after))]);
    }
    grew("sales", f.sales); grew("purchases", f.purchases);
    if (has("stock")) {
      if (f.stock.as_of_after !== f.stock.as_of_before && f.stock.as_of_after) out.push(["up", W.stockDate(day(f.stock.as_of_after), f.stock.as_of_before ? day(f.stock.as_of_before) : null)]);
      if (f.stock.changed) out.push(["same", [W.stockChanged(number(f.stock.changed)), el("ul", { class: "moved" }, f.stock.biggest.map((b) =>
        el("li", {}, el("a", { href: `#item/${encodeURIComponent(b.item)}` }, b.name), el("span", { class: "quiet" }, ` ${S.importing.span(qty(b.before, b.unit), qty(b.after, b.unit))}`))))]]);
    }
    if (!out.length || out.every(([kind]) => kind === "same") && !f.items.renamed && !f.stock.changed) out.push(["same", W.nothing]);
    return out;
  };
  async function load() {
    try {
      const data = await api(`/api/data?list=learned&page=${page}&q=`);
      body.replaceChildren(...(data.rows.length ? data.rows.map((r, i) => el("div", { class: "learnCard" + (i === 0 && page === 1 ? " latest" : "") },
        el("div", { class: "kpiLabel" }, stamp(r.loaded_at), i === 0 && page === 1 ? " · " + W.latest : ""),
        el("div", { class: "quiet" }, r.facts.removed ? W.tookOut : W.brought(r.facts.parts.map((p) => L.sections[p] ?? p).join(", "))),
        el("ul", { class: "learnt" }, lines(r.facts).map(([kind, text]) => el("li", { class: kind }, text))))) : [el("p", { class: "empty" }, W.none)]));
      foot.replaceChildren(data.pages > 1 ? pager(data, 25, (to) => { page = to; load(); }) : "");
    } catch (error) {
      body.replaceChildren(el("p", { class: "act" }, error.message));
    }
  }
  load();
  // The shop's own words stand above the loads: they are what the owner taught Plumb, and can be taken back here.
  const words = el("div");
  const loadWords = async () => {
    const { words: known, mayChange } = await api("/api/words").catch(() => ({ words: [] }));
    words.replaceChildren(...(known.length ? [el("div", { class: "learnCard" }, el("div", { class: "kpiLabel" }, W.words), el("div", { class: "quiet" }, W.wordsWhy),
      el("ul", { class: "wordList" }, known.map((w) => el("li", {}, el("span", {}, `"${w.said}" `, el("span", { class: "quiet" }, W.means), " ", el("a", { href: `#item/${encodeURIComponent(w.item)}` }, w.item_name)),
        !w.holds ? el("p", { class: "quiet" }, w.name_now ? W.renamedTo(w.name_now) : W.goneItem) : "",
        mayChange && !w.holds && w.name_now ? el("button", { type: "button", class: "link", on: { click: async (e) => { e.target.disabled = true; try { await api("/api/words", { said: w.said, item: w.item }); } catch (error) { e.target.textContent = error.message; return; } loadWords(); } } }, W.stillRight) : "",
        mayChange ? el("button", { type: "button", class: "link danger", on: { click: async (e) => { e.target.disabled = true; try { await api("/api/words/forget", { id: w.id }); } catch (error) { e.target.textContent = error.message; return; } loadWords(); } } }, W.forget) : ""))))] : []));
  };
  loadWords();
  // What this person keeps asking about, which decides what stands first in their suggestions, and what they put back.
  const order = el("div");
  const loadOrder = async () => {
    const { asked, fixed, enough, look_back } = await api("/api/order").catch(() => ({ asked: [], fixed: [] }));
    const all = [...asked, ...fixed.filter((need) => !asked.some((a) => a.need === need)).map((need) => ({ need, days: 0 }))];
    const moves = asked.find((a) => a.days >= enough && !fixed.includes(a.need))?.need;      // one at a time: the one asked about most
    const set = (need, usual) => async (e) => { e.target.disabled = true; try { await api("/api/order", { need, usual }); } catch (error) { e.target.textContent = error.message; return; } suggested = null; loadOrder(); };
    order.replaceChildren(...(all.length ? [el("div", { class: "learnCard" }, el("div", { class: "kpiLabel" }, W.order), el("div", { class: "quiet" }, W.orderWhy(number(enough), number(look_back))),
      el("ul", { class: "wordList" }, all.map((a) => { const put = fixed.includes(a.need); return el("li", {},
        el("span", {}, W.subject(S.ask.briefing.subjects[a.need]), " ", el("span", { class: "quiet" }, W.askedOn(number(a.days)))),
        put || a.need === moves ? el("button", { type: "button", class: "link", on: { click: set(a.need, !put) } }, put ? W.letMove : W.keepUsual) : ""); })))] : []));
  };
  loadOrder();
  return [words, order, body, foot, el("p", { class: "note" }, W.note)];
}

// One of the shop's own files as a page: what Plumb read from it, when it was loaded, and every line.
const fileAddress = (section, file) => `#imports/files/sources/${section}/${encodeURIComponent(file)}`;
function filesPage() {
  const parts = location.hash.slice(1).split("/");
  const section = parts[3];
  let file = "";
  try { file = decodeURIComponent(parts.slice(4).join("/")); } catch { file = ""; }
  if (!["sales", "purchases"].includes(section) || !file) return listPage("files");
  const F = L.filePage, key = encodeURIComponent(`${section}/${file}`);
  const tiles = el("div", { class: "kpiRow" });
  const dates = el("div", { class: "fileDates" });
  const body = el("div", {}, el("p", { class: "quiet" }, "…"));
  const foot = el("div");
  const count = el("span", { class: "quiet" });
  api(`/api/data?list=files&group=${key}`).then(({ rows: [r] }) => {
    if (!r) { tiles.replaceChildren(el("p", { class: "empty" }, F.gone)); return; }
    tiles.replaceChildren(
      card(F.lines, number(r.lines), F.documents(number(r.documents))),
      card(F.items, number(r.items), F.pieces(number(r.pieces))),
      card(F.covers, day(r.last_date), F.from(day(r.first_date))),
      card(F.loaded, r.last_loaded ? stamp(r.last_loaded) : F.notYet, r.last_loaded ? F.times(r.times_loaded) : F.notYetWhy));
  }).catch((error) => tiles.replaceChildren(el("p", { class: "act" }, error.message)));
  api(`/api/data?list=file_loads&group=${key}`).then(({ rows, total }) => {
    if (rows.length) dates.replaceChildren(el("div", { class: "kpiLabel" }, F.everyLoad(number(total))),
      el("ul", {}, rows.map((r) => el("li", {}, stamp(r.loaded_at), el("span", { class: "quiet" }, F.linesIn(number(r.rows)))))));
  }).catch(() => {});
  const cols = LISTS[section].cols.filter((c) => !c.owner || shop?.role === "owner");
  let page = 1;
  async function load() {
    try {
      const data = await api(`/api/data?list=${section}&page=${page}&q=&group=${encodeURIComponent(file)}`);
      count.textContent = F.read(number(data.total));
      body.replaceChildren(data.rows.length ? table(cols, data.rows, { open: openItem }) : el("p", { class: "empty" }, L.none));
      foot.replaceChildren(pager(data, 25, (to) => { page = to; load(); }));
    } catch (error) {
      body.replaceChildren(el("p", { class: "act" }, error.message));
    }
  }
  const counted = load();
  // Removing: owner only. The button opens a box that asks for the file's name before anything goes.
  const manage = el("div", { class: "manage" });
  const offer = () => manage.replaceChildren(el("button", { class: "replay danger", type: "button", on: { click: ask } }, F.remove));
  function ask() {
    const what = el("p", {}, "…");
    counted.then(() => { if (count.textContent) what.textContent = F.removeWhat(count.textContent, L.sections[section]); });      // how many lines is only known once the list is here
    const typed = el("input", { type: "text", "aria-label": F.typeName, placeholder: file, autocomplete: "off" });
    const problem = el("span", { class: "act" });
    const go = el("button", { class: "replay danger", type: "button", disabled: true, on: { click: async () => {
      go.disabled = true;
      try { await api("/api/files/remove", { section, file, confirm: typed.value }); shop = await api("/api/shop").catch(() => shop); location.hash = "#imports/files/learned"; }
      catch (error) { problem.textContent = error.message; go.disabled = false; }
    } } }, F.removeNow);
    typed.addEventListener("input", () => { go.disabled = typed.value.trim() !== file; });
    manage.replaceChildren(el("div", { class: "confirm", role: "group", "aria-label": F.remove },
      el("b", {}, F.removeTitle(file)), what, el("p", {}, F.typeName),
      el("div", { class: "row" }, typed, go, el("button", { class: "replay", type: "button", on: { click: offer } }, F.cancel)), problem));
    typed.focus();
  }
  if (shop?.role === "owner") offer();
  return { asList: true, title: file, sub: F.about(L.sections[section]), inside: [
    el("nav", { class: "crumbs", "aria-label": L.crumbs }, el("a", { href: "#imports/files/sources" }, F.back), "›", el("span", {}, file)),
    tiles, dates, el("div", { class: "bar" }, count), body, foot, el("p", { class: "note" }, F.note), manage] };
}

const card = (label, figure, note, attrs = {}) => el(attrs.href ? "a" : "div", { class: "kpiCard", ...attrs },
  el("div", { class: "kpiLabel" }, label), el("div", { class: "kpiValue" }, figure), el("div", { class: "kpiChange" }, note));

function trendsPage(period) {
  const A = S.analytics, o = shop?.overview;
  if (!o) return [el("p", { class: "act" }, S.failed)];
  const end = o.sales_through;
  const back = (days) => { const d = new Date(end + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() - days); return d.toISOString().slice(0, 10); };
  const from = { day: back(29), week: back(83), month: end.slice(0, 4) + "-01-01" }[period];
  const body = el("div", {}, el("p", { class: "quiet" }, "…"));
  const tiles = el("div", { class: "kpiRow" });
  // The owner sees revenue too, once the tax basis of the sale amounts is known. Staff see pieces only.
  const money = shop?.role === "owner" && o.revenue_basis && o.revenue_basis !== "unknown";
  const source = money ? "revenue_over_time" : "sales_over_time";
  let showMoney = money && sessionStorage.getItem("trendFigure") !== "pieces";
  const note = el("p", { class: "note" });
  const pickRow = el("div", { class: "figurePick", role: "group", "aria-label": A.figure });
  let seen = [];
  const drawChart = () => {
    body.replaceChildren(seen.length ? chart(seen, period, 1000, 260, showMoney) : el("p", { class: "empty" }, A.trendNone));
    note.textContent = showMoney ? A.revenueNote(o.revenue_basis) : A.salesNote;
    if (money) pickRow.replaceChildren(...[[true, A.revenue], [false, A.piecesWord]].map(([m, label]) => el("button", { type: "button", "aria-pressed": String(showMoney === m),
      on: { click: () => { showMoney = m; sessionStorage.setItem("trendFigure", m ? "revenue" : "pieces"); drawChart(); } } }, label)));
  };
  tool(source, { period, item_code: null, from, to: end }).then((all) => all.filter((r) => r.kind !== "total")).then((rows) => { seen = rows; drawChart(); })
    .catch((error) => body.replaceChildren(el("p", { class: "act" }, error.message)));
  tool(source, { period: "month", item_code: null, from: back(o.speed_window_days - 1), to: end }).then((rows) => tiles.replaceChildren(...[
    money ? card(A.tiles.revenue(o.speed_window_days), A.rupiah(rows.reduce((n, r) => n + Number(r.revenue), 0)), A.tiles.basis(o.revenue_basis)) : null,
    card(A.tiles.sold(o.speed_window_days), number(rows.reduce((n, r) => n + Number(r.pieces), 0)), A.tiles.through(day(end))),
    card(A.tiles.items, number(o.stock_items), A.tiles.asOf(day(o.data_date)))].filter(Boolean))).catch(() => {});
  return { above: tiles, inside: [money ? pickRow : "", body, note] };
}

// A suggestion in a list is one short row: the item and a few words on the problem. Everything else
// (what would change, why, who found it, the buttons) is in the panel that opens beside the list.
const suggestionRows = (rows, open, extra = []) => table([
  { head: S.imports.cols.item, cls: "wrap", cell: (r) => [el("span", { class: "nm" }, r.original_name ?? r.item), el("span", { class: "under" }, r.item)] },
  { head: S.imports.cols.problem, cls: "wrap", cell: (r) => S.imports.summary(r) }, ...extra], rows, { open });

/** The panel for one suggestion. buttons: what can be done with it from where it was opened. */
function drawSuggestion(r, buttons, place) {
  const I = S.imports, R = I.rooms;
  const field = r.field === "item_name" ? "Name" : r.field === "unit" ? "Unit" : "Category";
  const close = el("button", { class: "close", type: "button", "aria-label": S.item.close, on: { click: closeItem } }, "×");
  if (modal.hidden) cameFrom = document.activeElement;
  modal.replaceChildren(el("div", { class: "window suggestion", role: "complementary", "aria-label": r.original_name ?? r.item },
    el("header", {}, el("div", {}, el("h2", {}, r.original_name ?? r.item), el("div", { class: "quiet", style: "margin-top:4px" }, r.item)), close),
    el("div", { class: "body" },
      el("div", { class: "kpiLabel" }, I.panel.problem), el("b", { class: "kindName" }, R.names[r.kind] ?? r.kind), el("p", { class: "quiet" }, R.about[r.kind] ?? ""),
      el("div", { class: "kpiLabel" }, I.panel.change),
      r.suggested_value === null ? el("p", { class: "look" }, I.look)
        : el("div", { class: "change" }, el("span", { class: "quiet" }, field),
            el("div", { class: "was" }, r.current_value ?? ""), el("span", { class: "arrow", "aria-hidden": "true" }, "↓"), el("div", { class: "now" }, r.suggested_value)),
      el("div", { class: "kpiLabel" }, I.panel.why), el("p", { class: "why" }, r.reason), el("p", { class: "quiet" }, I.by[r.found_by] ?? ""),
      r.status === "open" ? null : el("p", {}, badge(I.status[r.status], r.status === "accepted" ? "positive" : null)),
      el("div", { class: "cardActions" }, buttons),
      el("a", { class: "fullPage", href: itemAddress(r.item), on: { click: closeItem } }, I.panel.item)),
    el("footer", {}, place ?? "", " ", R.note)));
  modal.hidden = false;
  document.body.classList.add("itemOpen");
}

function suggestionsPage(which) {
  const I = S.imports;
  const body = el("div", {}, el("p", { class: "quiet" }, "…"));
  async function load() {
    try {
      const rows = (await api("/api/suggestions")).rows.filter((r) => (r.status === "open") === (which === "open"));
      const undo = (r) => el("button", { class: "btn", type: "button", on: { click: async () => { await api("/api/suggestions", { id: r.id, action: "reopen" }); closeItem(); load(); drawCounts(); } } }, I.undo);
      body.replaceChildren(rows.length ? suggestionRows(rows, (r) => drawSuggestion(r, [undo(r)]),
        [{ head: I.cols.decision, cell: (r) => badge(I.status[r.status], r.status === "accepted" ? "positive" : null) }]) : el("p", { class: "empty" }, I.none));
    } catch (error) {
      body.replaceChildren(el("p", { class: "act" }, error.message));
    }
  }
  load();
  return [body];
}

/** Suggestions to decide, sorted into rooms by the kind of problem. Each room explains its problem in a
 *  sentence and shows how much of it is done. Inside a room one suggestion is shown at a time. */
function roomsPage() {
  const I = S.imports, R = I.rooms;
  const body = el("div", {}, el("p", { class: "quiet" }, "…"));
  const base = "#imports/suggestions/open";
  let room = null;
  try { room = decodeURIComponent(location.hash.slice(1).split("/")[3] ?? "") || null; } catch { room = null; }
  const fieldName = (r) => (r.field === "item_name" ? "Name" : r.field === "unit" ? "Unit" : "Category");
  const meter = (done, all) => el("div", { class: "meter", role: "img", "aria-label": R.done(done, all) }, el("i", { style: `width:${all ? Math.round(done / all * 100) : 0}%` }));
  const decide = async (ids, action) => { for (const id of ids) await api("/api/suggestions", { id, action }); await load(); drawCounts(); };

  function drawRooms(rows) {
    const kinds = [...new Set(rows.map((r) => r.kind))];
    const all = rows.length, done = rows.filter((r) => r.status !== "open").length;
    if (!all) return body.replaceChildren(el("p", { class: "empty" }, I.none));
    body.replaceChildren(
      el("div", { class: "roomsHead" }, el("div", {}, el("b", {}, done === all ? R.allDone : R.done(done, all)), el("span", { class: "quiet" }, R.lead)), meter(done, all)),
      el("div", { class: "rooms" }, kinds.map((k) => {
        const mine = rows.filter((r) => r.kind === k), open = mine.filter((r) => r.status === "open").length;
        return el("a", { class: "room" + (open ? "" : " cleared"), href: `${base}/${encodeURIComponent(k)}` },
          el("span", { class: "roomName" }, R.names[k] ?? k), el("span", { class: "roomAbout" }, R.about[k] ?? ""),
          meter(mine.length - open, mine.length), el("span", { class: "roomCount" }, open ? R.left(open) : R.cleared));
      })));
  }

  // Inside a room: one short row per suggestion. Clicking a row opens its details beside the list, and
  // deciding there moves straight on to the next one, so a room can still be cleared without the mouse.
  let showing = null;
  function openOne(r, rows) {
    const open = rows.filter((x) => x.kind === room && x.status === "open");
    const at = open.findIndex((x) => x.id === r.id), next = open[at + 1] ?? open[at - 1] ?? null;
    showing = r.id;
    const act = (label, cls, fn, key) => el("button", { class: "btn " + cls, type: "button", "data-key": key, on: { click: fn } }, label, key ? el("kbd", {}, key) : null);
    const then = async (action) => { showing = next?.id ?? null; await decide([r.id], action); };
    drawSuggestion(r, [
      r.suggested_value === null ? null : act(I.accept, "primary", () => then("accept"), "A"),
      act(r.suggested_value === null ? R.seen : I.ignore, "", () => then("ignore"), "I"),
      open.length > 1 ? act(R.next, "", () => openOne(open[(at + 1) % open.length], rows), "S") : null], R.place(at + 1, open.length));
  }

  function drawRoom(rows) {
    const mine = rows.filter((r) => r.kind === room), open = mine.filter((r) => r.status === "open");
    const head = el("div", { class: "roomTop" }, el("nav", { class: "crumbs", "aria-label": L.crumbs }, el("a", { href: base }, R.back), "›", el("span", {}, R.names[room] ?? room)),
      el("div", { class: "roomProgress" }, el("span", { class: "quiet" }, R.done(mine.length - open.length, mine.length)), meter(mine.length - open.length, mine.length)));
    if (!open.length) { closeItem(); return body.replaceChildren(head, el("div", { class: "card cleared" }, el("h3", {}, R.cleared), el("p", { class: "quiet" }, R.clearedNote),
      el("div", { class: "cardActions" }, el("a", { class: "btn", href: base }, R.back)))); }
    const byRule = open.length > 1 && open.every((x) => x.found_by === "rule" && x.suggested_value !== null);
    body.replaceChildren(...[head,
      el("p", { class: "roomAbout wide" }, R.about[room] ?? ""),
      suggestionRows(open, (r) => openOne(r, rows)),
      byRule ? el("button", { class: "acceptAll", type: "button", on: { click: () => { closeItem(); showing = null; decide(open.map((x) => x.id), "accept"); } } }, R.acceptAll(open.length)) : null,
      el("p", { class: "quiet", style: "margin-top:14px" }, R.pick)].filter(Boolean));
    const again = showing && open.find((x) => x.id === showing);
    if (again) openOne(again, rows);
  }

  async function load() {
    try {
      const rows = (await api("/api/suggestions")).rows;
      if (room && rows.some((r) => r.kind === room)) drawRoom(rows); else drawRooms(rows);
    } catch (error) { body.replaceChildren(el("p", { class: "act" }, error.message)); }
  }
  // A, I and S press the buttons, while this page is on screen and nothing is being typed.
  const keys = (e) => {
    if (!body.isConnected) return document.removeEventListener("keydown", keys);
    if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return;
    (modal.hidden ? body : modal).querySelector(`.btn[data-key="${e.key.toUpperCase()}"]`)?.click();
  };
  document.addEventListener("keydown", keys);
  load();
  return [body];
}

// ---------------------------------------------------------------- The loading screen of an import
// Dots moving in perfect circles. The outer ring stands still and fills up when the real progress is known.
function loading({ title, stage, lines, guess }) {
  const DOTS = 560, SIZE = 300, R = 112, slow = calm.matches;
  const canvas = el("canvas", { class: "globe", width: SIZE * 2, height: SIZE * 2, "aria-hidden": "true" }), pen = canvas.getContext("2d");
  const style = getComputedStyle(document.documentElement), accent = style.getPropertyValue("--accent").trim() || "#FF7A1A", plain = "#8b8b93";
  // Dots spread evenly over a ball. They light up in a mixed order, so the colour grows all around it.
  const dots = Array.from({ length: DOTS }, (_, i) => {
    const y = 1 - (2 * i + 1) / DOTS, ring = Math.sqrt(1 - y * y), turn = i * Math.PI * (3 - Math.sqrt(5));
    return { x: ring * Math.cos(turn), y, z: ring * Math.sin(turn), lit: 0, place: 0 };
  });
  [...dots].map((d) => [Math.random(), d]).sort((a, b) => a[0] - b[0]).forEach(([, d], i) => { d.place = i / DOTS; });
  const now = el("p", { class: "loadStage", role: "status" }, stage), line = el("p", { class: lines.length > 1 ? "loadLine" : "loadLine still" }, lines[0]);
  const node = el("div", { class: "loading" }, canvas, el("h3", {}, title), now, line);
  let part = 0, shown = 0, over = false, stopped = false, last = performance.now(), clock = Math.random() * 100;
  let [qw, qx, qy, qz] = [1, 0, 0, 0];                                 // how the ball is turned, as a quaternion
  function frame(time) {
    if (stopped) return;
    requestAnimationFrame(frame);
    const dt = Math.min((time - last) / 1000, 0.1); last = time;
    if (guess && !over) part += (0.85 - part) * (1 - Math.exp(-dt / 18));          // work that cannot say how far it is: ever slower, never full
    shown += Math.min(Math.max(part - shown, 0), dt * (over ? 1.1 : 0.16));       // dots come on one by one, also after a big step
    if (!node.isConnected) return;
    if (!slow) {
      clock += dt;
      // The axis itself wanders, so the ball never settles into turning one way.
      let ax = Math.sin(clock * 0.37) + 0.4 * Math.sin(clock * 0.83 + 1), ay = Math.cos(clock * 0.29) + 0.5, az = 0.8 * Math.sin(clock * 0.23 + 2);
      const len = Math.hypot(ax, ay, az) || 1, half = 0.55 * dt / 2, s = Math.sin(half) / len, c = Math.cos(half);
      ax *= s; ay *= s; az *= s;
      [qw, qx, qy, qz] = [c * qw - ax * qx - ay * qy - az * qz, c * qx + ax * qw + ay * qz - az * qy, c * qy - ax * qz + ay * qw + az * qx, c * qz + ax * qy - ay * qx + az * qw];
      const n = Math.hypot(qw, qx, qy, qz); qw /= n; qx /= n; qy /= n; qz /= n;
    }
    const mx = SIZE / 2 + (slow ? 0 : 7 * Math.sin(clock * 0.61)), my = SIZE / 2 + (slow ? 0 : 7 * Math.sin(clock * 0.47 + 1));
    const m = [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qz * qw), 2 * (qx * qz + qy * qw), 2 * (qx * qy + qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qx * qw),
      2 * (qx * qz - qy * qw), 2 * (qy * qz + qx * qw), 1 - 2 * (qx * qx + qy * qy)];
    for (const d of dots) {
      d.lit += ((shown > d.place || shown >= 0.999 ? 1 : 0) - d.lit) * Math.min(dt * 3.5, 1);
      d.a = m[0] * d.x + m[1] * d.y + m[2] * d.z; d.b = m[3] * d.x + m[4] * d.y + m[5] * d.z; d.c = m[6] * d.x + m[7] * d.y + m[8] * d.z;
    }
    pen.setTransform(2, 0, 0, 2, 0, 0);
    pen.clearRect(0, 0, SIZE, SIZE);
    const dot = (x, y, r, colour, alpha) => { pen.globalAlpha = alpha; pen.fillStyle = colour; pen.beginPath(); pen.arc(x, y, r, 0, 2 * Math.PI); pen.fill(); };
    for (const d of [...dots].sort((p, q) => p.c - q.c)) {              // far side first
      const near = (d.c + 1) / 2, big = 3.4 / (3.4 - d.c), x = mx + d.a * R * big, y = my + d.b * R * big, r = (0.7 + 1.35 * near) * big;
      if (d.lit < 0.98) dot(x, y, r, plain, (0.1 + 0.6 * near ** 1.6) * (1 - d.lit));
      if (d.lit > 0.02) {
        if (near > 0.5) dot(x, y, r * 2.6, accent, 0.13 * d.lit * near);
        dot(x, y, r * (1 + 0.15 * d.lit), accent, (0.18 + 0.82 * near ** 1.3) * d.lit);
      }
    }
  }
  requestAnimationFrame(frame);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const started = Date.now();
  let at = 0;
  const timer = lines.length > 1 && setInterval(() => { const next = el("p", { class: "loadLine" }, lines[++at % lines.length]); node.lastChild.replaceWith(next); }, 5000);
  return {
    node,
    at(text, done) {
      if (now.textContent !== text) now.textContent = text;
      if (done !== undefined) part = Math.max(part, Math.min(done, 0.98));      // the last dots are for when it is really finished
    },
    // Finished: the rest of the dots come on, and the full globe stays a moment. After an error it just goes.
    async end(failed) {
      if (!failed) { await wait(Math.max(0, 900 - (Date.now() - started))); over = true; part = 1; await wait(node.isConnected ? 900 + 1000 * (1 - shown) : 0); }
      clearInterval(timer); stopped = true;
    },
  };
}

// ---------------------------------------------------------------- Importing
// Three steps on one page: choose files, check them (nothing is saved), import. After the import the
// same table shows what Plumb now holds beside what the files held, part by part.

// Kept outside the page so the result is still there after the fresh figures redraw it. A folder import has its own.
const newImport = () => ({ files: [], id: null, sorted: null, asks: "", check: null, checked: null, done: null, busy: "", screen: null, failed: "", draw: () => {} });
const single = newImport();

/** The files picked in a file window, as { path, file }. */
const chosen = (picker) => [...picker.files].map((file) => ({ path: file.webkitRelativePath || file.name, file }));
/** Add files to a section, one of each path. Files a computer hides are not the owner's own. */
function addFiles(to, files) {
  const own = files.filter(({ path }) => !path.split("/").some((p) => p.startsWith(".") || p.startsWith("~$") || p === "__MACOSX"));
  to.files = [...to.files.filter((f) => !own.some((n) => n.path === f.path)), ...own];
}
/** The files waiting to be checked, each with its size and a way out. */
function pickedFiles(of, draw) {
  const size = (bytes) => bytes > 1e6 ? `${number(bytes / 1e6)} MB` : `${number(Math.max(1, Math.round(bytes / 1e3)))} KB`;
  return el("div", { class: "picked" }, of.files.slice(0, 12).map((f) => el("div", {}, el("span", {}, f.path), el("span", { class: "quiet" }, size(f.file.size)),
    el("button", { class: "link", type: "button", on: { click: () => { of.files.splice(of.files.indexOf(f), 1); draw(); } } }, S.importing.remove))),
    of.files.length > 12 ? el("div", {}, el("span", {}, `+ ${of.files.length - 12}`)) : "");
}

/** Send one file as it is, or a small message. */
async function post(path, payload) {
  const response = await fetch(path, payload instanceof Blob
    ? { method: "POST", headers: { "content-type": "application/octet-stream" }, body: payload, redirect: "manual" }
    : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), redirect: "manual" });
  signedIn(response);
  const data = localise(await response.json().catch(() => ({})));
  if (!response.ok) throw new Error(data.error || S.failed);
  return data;
}

/** Do one long step behind the loading screen. The state is outside the page, so the work goes on while another page is open. */
async function behind(state, name, work) {
  state.busy = name; state.failed = ""; state.screen = loading(S.loading[name]); state.draw();
  try { await work(state.screen); } catch (error) { state.failed = error.message; }
  await state.screen.end(state.failed);
  state.busy = ""; state.draw();
}

/** Ask how far a program on the server is, once a second, until the work is done. */
async function following(path, tell, work) {
  const ask = setInterval(async () => { const p = await api(path).catch(() => ({})); if (p.of) tell(p); }, 1000);
  try { return await work(); } finally { clearInterval(ask); }
}

const PLUMB_READS = /\.(csv|xlsx|xls|jpe?g|png|webp|gif|bmp|tiff?|heic|heif|zip|pdf)$/i;

/** Send files, whatever they are, and let Plumb say what each one is. files: [{ path, file }]. The screen fills up to `share`. */
async function sortFiles(files, screen, share) {
  const read = files.filter((f) => PLUMB_READS.test(f.path)), other = files.filter((f) => !read.includes(f)).map((f) => ({ file: f.path, pile: "skip", what: "", why: S.folder.notSent }));
  if (!read.length) return { id: "", sorted: { files: other, parts: {}, missing: [] } };
  let id = "";
  for (const [i, { path, file }] of read.entries()) {
    screen.at(S.loading.sending(i + 1, read.length), share * 0.4 * i / read.length);
    id = (await post(`/api/folder/file?name=${encodeURIComponent(path)}${id ? `&id=${id}` : ""}`, file)).id;
  }
  screen.at(S.loading.sort.stage, share * 0.4);
  const sorted = await following(`/api/folder/progress?id=${id}`, (p) => screen.at(S.loading.looking(p), share * (0.4 + 0.55 * p.number / p.of)), () => post("/api/folder/sort", { id }));
  sorted.files.push(...other);
  return { id, sorted };
}
const piles = (sorted, pile) => sorted.files.filter((f) => f.pile === pile);

/** What Plumb says, in a speech bubble. words: [what, why] pairs. */
const bubble = (words) => el("div", { class: "bubble", role: "status" }, words.map(([need, why]) => el("div", {}, el("h3", {}, need), typeof why === "string" ? el("p", {}, why) : why)));

/** Every file that was sent to Data or to Pictures, and what became of it. here: the pile this section uses. */
function whatBecame(sorted, here) {
  const F = S.folder, used = piles(sorted, here), order = [here, "fix", here === "data" ? "pictures" : "data", "skip"];
  const state = (f) => f.pile === here ? badge(F.states.used, "positive") : badge(F.states[f.pile], f.pile === "fix" ? "warning" : "");
  return el("details", { class: "report became", open: used.length < sorted.files.length }, el("summary", {}, F.used(used.length, sorted.files.length)),
    el("div", { class: "sorted" }, order.flatMap((pile) => piles(sorted, pile)).map((f) => el("div", {}, el("div", {}, el("b", {}, f.file.split("/").pop()), el("span", {}, [f.what, f.why].filter(Boolean).join(". "))), state(f)))));
}

/** Files sent to one section that belong in the other: say so, and take them there with one click. */
function belongsElsewhere(sorted, files, there) {
  const found = [...piles(sorted, there), ...(there === "data" ? (sorted.learn?.files ?? []).map((file) => ({ file })) : [])], F = S.folder.elsewhere[there];
  if (!found.length) return null;
  // A sheet is listed as "Book.xlsx › Sales", and a file from a zip as "Photos (zip)/1.jpg".
  const mine = files.filter(({ path }) => found.some((f) => f.file === path || f.file.startsWith(`${path} › `) || f.file.startsWith(`${path.replace(/\.zip$/i, "")} (zip)/`)));
  return [F.title(found.length), [el("p", {}, F.why(found.length)), el("button", { class: "primary", type: "button", on: { click: () => {
    const to = there === "data" ? single : album;
    to.files = [...to.files.filter((f) => !mine.some((m) => m.path === f.path)), ...mine];
    openWay(there); to.check();
  } } }, F.go(found.length))]];
}
let openWay = () => {};                                            // opens a section of the Data Integration page

/** A place to drop files. */
function dropZone(words, kinds, choose, pick, take) {
  const zone = el("div", { class: "drop", on: {
    dragover: (e) => { e.preventDefault(); zone.classList.add("over"); }, dragleave: () => zone.classList.remove("over"),
    drop: (e) => { e.preventDefault(); zone.classList.remove("over"); take(e.dataTransfer); } } },
    el("div", {}, words), el("button", { class: "btn", type: "button", on: { click: pick } }, choose), el("div", { class: "quiet" }, kinds));
  return zone;
}

// ---------------------------------------------------------------- The reports of a new shop
// Plumb proposes what each column is, beside real examples from the file. A person corrects it, answers what Plumb
// could not tell, sees the figures it gives, and says yes to each report. After that this shop is never asked again.
const newLearning = (id) => ({ id, answers: {}, draft: null, proof: null, at: 0, yes: {}, busy: false, failed: "", turn: 0, given: [], todo: false });

/** Offer it. words for the bubble, with the button that opens the screen and, when there is one, another way on. */
const learnOffer = (sorted, open, skip) => [S.learn.offer.title(sorted.learn.files.length), [el("p", {}, S.learn.offer.why), el("div", { class: "actions" },
  el("button", { class: "primary", type: "button", on: { click: open } }, S.learn.offer.go), skip ? el("button", { class: "link", type: "button", on: { click: skip } }, S.learn.offer.skip) : "")]];

/** The screen itself. done(sorted): every layout is confirmed and the folder was sorted again. back: leave without saving. */
function learnPage(state, done, back) {
  const T = S.learn, box = el("div", { class: "learn" });
  const FITS = {
    items: ["item_code", "item_name", "kind", "category", "unit", "price", "stock_qty", "stock_day"],
    sales: ["date", "document_no", "item_code", "item_name", "quantity", "unit", "amount"],
    purchases: ["date", "document_no", "item_code", "item_name", "quantity", "unit", "cost", "supplier"],
    stock_rollforward: ["item_code", "item_name", "opening", "bought", "sold", "adjusted", "closing"],
  };
  const every = [...new Set(Object.values(FITS).flat())];
  const layouts = () => state.draft.reports.filter((r) => !r.same_as && (r.parts.length || r.questions.length));
  const mark = (r) => JSON.stringify([r.parts, r.columns.map((c) => [c.column, c.means]), r.answers]);          // a yes counts for what was on screen
  const agreed = (r) => !r.questions.length && state.yes[r.key] === mark(r);
  const short = (file) => file.split("/").pop();
  const kindOf = (r) => FITS[r.parts[0]] ? r.parts[0] : r.parts[0] === "stock" ? "items" : null;

  // Read again with what was said. The columns come first, the figures a moment later.
  // before: what was answered until now. When the new answer cannot be read, that is what stands.
  async function read(before) {
    const turn = ++state.turn;
    state.busy = true; state.proof = null; state.failed = ""; draw();
    try {
      const { draft } = await post("/api/layouts/draft", { id: state.id, answers: state.answers });
      if (turn !== state.turn) return;
      state.draft = draft; before = null; draw();
      const proof = await post("/api/layouts/proof", { id: state.id });
      if (turn !== state.turn) return;
      state.proof = proof;
    } catch (error) { if (turn === state.turn) { state.failed = error.message; Object.assign(state, before); } }
    if (turn === state.turn) { state.busy = false; draw(); }
  }
  const asNow = () => ({ answers: structuredClone(state.answers), given: state.given });
  /** asked: the question this answers. Without one the person changed the report itself, and older answers about the same thing no longer say how it is. */
  function say(r, set, asked) {
    const before = asNow(), changed = Object.entries(set.columns ?? {}).flatMap(([h, m]) => [m, r.columns.find((c) => c.column === h)?.means]);
    if (asked) state.given = [...state.given.filter((g) => g.key !== r.key || g.id !== asked.id), { key: r.key, set, ...asked }];
    else state.given = state.given.filter((g) => g.key !== r.key || !("side" in set) && !changed.includes(g.about) && !Object.keys(set.columns ?? {}).some((h) => h in (g.set.columns ?? {})));
    const mine = state.answers[r.key] = structuredClone(state.answers[r.key] ?? {});
    for (const [k, v] of Object.entries(set)) mine[k] = v && typeof v === "object" ? { ...mine[k], ...v } : v;
    read(before);
  }
  // The AI is asked only when the person presses the button, and gets exactly what "What the AI sees" shows.
  async function askAi(r) {
    const turn = ++state.turn;
    state.busy = true; state.asking = r.key; state.failed = ""; draw();
    try {
      const { hints } = await post("/api/layouts/ai", { id: state.id, key: r.key, language: LANGUAGE });
      state.asking = null;
      if (turn === state.turn) say(r, { ai: hints });
    } catch (error) { if (turn === state.turn) { state.asking = null; state.busy = false; state.failed = error.message; draw(); } }
  }
  function aiOffer(r) {
    const a = r.for_ai;
    if (!a) {
      const none = r.answers?.ai && !r.columns.some((c) => c.by_ai || c.ai_refused) && !Object.values(r.answers.ai).some((h) => h.means);
      return none ? el("p", { class: "quiet aiNone" }, T.ai.none) : "";
    }
    const names = a.columns.map((c) => c.name);
    return el("section", { class: "aiOffer" }, el("h4", {}, T.ai.title(a.unknown.length)), el("p", {}, a.unknown.flatMap((n, i) => [i ? ", " : "", el("b", {}, n)])), el("p", {}, T.ai.how),
      el("div", { class: "actions" }, el("button", { class: "btn", type: "button", disabled: state.busy, on: { click: () => askAi(r) } }, state.asking === r.key ? T.ai.asking : T.ai.ask)),
      el("details", { open: state.seeOpen, on: { toggle: (e) => { state.seeOpen = e.target.open; } } }, el("summary", {}, T.ai.sees), el("p", {}, T.ai.seesWhy),
        el("div", { class: "sees" }, el("table", {}, el("thead", {}, el("tr", {}, names.map((n) => el("th", { class: a.unknown.includes(n) ? "open" : null }, n)))),
          el("tbody", {}, a.rows.map((row) => el("tr", {}, names.map((n) => el("td", { class: a.unknown.includes(n) ? "open" : null }, row[n] ?? "")))))),
        el("ul", {}, a.columns.filter((c) => c.facts.length).map((c) => el("li", {}, el("b", {}, c.name), " ", c.facts.join(", "))), a.sums.map((x) => el("li", {}, x))))));
  }
  async function save() {
    state.busy = true; state.failed = ""; draw();
    try { const sorted = await post("/api/layouts/save", { id: state.id, confirmed: layouts().filter(agreed).map((r) => r.key) }); state.busy = false; return done(sorted); } catch (error) { state.failed = error.message; }
    state.busy = false; draw();
  }

  // What a person still has to say, on a page of its own. An answer that was given stays there, and can be changed.
  const reportName = (r) => r.parts.map((p, i) => i ? L.sections[p].toLowerCase() : L.sections[p]).join(T.and) || T.unknown;
  const waiting = () => layouts().flatMap((r) => r.questions.map((q) => ({ r, q })));
  const parts = (set) => Object.entries(set).flatMap(([k, v]) => v && typeof v === "object" ? Object.entries(v).map(([n, x]) => [k, n, x]) : [[k, null, v]]);
  function given() {      // an answer counts while it still stands: not asked again, and not changed in the list of columns
    const open = new Set(waiting().map(({ r, q }) => `${r.key} ${q.id}`));
    const here = new Set(layouts().map((r) => r.key));      // a report that was left out has no answers to show, except the one that left it out
    return state.given.filter((g) => (g.set.leave || here.has(g.key)) && !open.has(`${g.key} ${g.id}`) && parts(g.set).every(([k, n, v]) => (n === null ? state.answers[g.key]?.[k] : state.answers[g.key]?.[k]?.[n]) === v));
  }
  function wordsOf(r, q) {
    const name = q.id.split(":")[0], words = name === "guess" ? T.ask.guess[q.means ?? q.v.means](q.v.header) : T.ask[name](q.v);
    const hint = name === "guess" && r.columns.find((c) => c.column === q.v.header && c.by_ai !== undefined);
    const answer = (o) => q.column && o.label !== "none" ? o.label : name === "guess" && o.set.columns && !Object.hasOwn(o.set.columns, q.v.header) ? T.instead(o.label) : q.id === "stock_day" ? T.say.no_stock : T.say[o.label] ?? o.label;
    return { asks: words[0], why: hint ? T.ai.said(hint.by_ai) : words[1], answer };
  }
  function todo() {
    const open = waiting(), done = given(), total = open.length + done.length, reports = [...new Set(open.map((x) => x.r))];
    const undo = (g) => {
      const before = asNow(), mine = state.answers[g.key];
      for (const [k, n] of parts(g.set)) if (n === null) delete mine[k]; else delete mine[k][n];
      state.given = state.given.filter((x) => x !== g);
      read(before);
    };
    const leave = () => { state.todo = false; draw(); box.scrollIntoView({ block: "start" }); };
    return [el("button", { class: "link", type: "button", on: { click: leave } }, T.toReports), el("h3", { class: "todoTitle", tabindex: "-1" }, S.todo.title), howFar(done.length, total, S.todo.done(done.length, total)),
      state.busy ? el("p", { class: "proofWait", role: "status" }, state.asking ? T.ai.asking : T.rereading) : open.length || state.failed ? "" : el("p", { class: "todoEnd", role: "status" }, S.todo.allDone),
      ...reports.map((r) => el("section", { class: "todoReport" }, el("header", {}, el("h4", {}, reportName(r)), el("span", {}, short(r.file)), el("button", { class: "link", type: "button", on: { click: () => { state.at = layouts().indexOf(r); leave(); } } }, T.seeReport)),
        r.questions.map((q) => { const w = wordsOf(r, q); return el("div", { class: "todoItem" }, el("b", {}, w.asks), w.why ? el("p", {}, w.why) : "",
          el("div", { class: "answers" }, q.options.map((o) => el("button", { type: "button", disabled: state.busy, on: { click: () => say(r, o.set, { id: q.id, about: q.about, asks: w.asks, said: w.answer(o) }) } }, w.answer(o))))); }), aiOffer(r))),
      done.length ? el("section", { class: "todoReport" }, el("header", {}, el("h4", {}, S.todo.finished)), el("ul", { class: "todoDone" }, done.map((g) => el("li", {}, g.asks, " ", el("b", {}, g.said), " ",
        el("button", { class: "link", type: "button", disabled: state.busy, "aria-label": T.changeIt(g.asks), on: { click: () => undo(g) } }, T.change))))) : "",
      state.failed ? el("p", { class: "act", style: "white-space:pre-wrap" }, state.failed) : "",
      open.length || state.busy ? "" : el("div", { class: "actions" }, el("button", { class: "primary", type: "button", on: { click: leave } }, T.toCheck))];
  }

  // What the columns give, held against what the report itself says.
  function figures(r) {
    const p = state.proof?.proof[r.file];
    if (!r.parts.length) return "";
    if (state.proof?.stopped) return el("p", { class: "act" }, state.proof.stopped === "needs items" ? T.needsItems : T.stopped);
    if (!p) return el("p", { class: "proofWait", role: "status" }, state.busy ? T.reading : T.noProof);
    const line = (ok, text) => el("li", { class: ok === null ? "plain" : ok ? "ok" : "look" }, text), out = [], P = T.proof;
    out.push(p.rejected || p.read < p.lines ? line(false, P.some(number(p.read - p.rejected), number(Math.max(p.lines, p.read)))) : line(true, P.all(number(p.read), p.files)));
    for (const x of p.aside) out.push(line(x.fix ? false : null, P.aside(short(x.file), x.why)));
    for (const why of p.why_rejected) out.push(line(false, P.why(why)));
    if (p.documents) out.push(line(p.documents[0] === p.documents[1], P.documents(number(p.documents[0]), number(p.documents[1]))));
    const totals = Object.entries(p.totals);
    if (totals.length > 2 && totals.every(([, t]) => !t.bad)) out.push(line(true, P.totals(totals.length)));
    else for (const [column, t] of totals) out.push(t.bad ? line(false, P.totalOff(column, number(t.printed), number(t.read))) : line(true, P.total(column, number(t.printed), t.ok)));
    if (p.adds_up) out.push(line(p.adds_up[0] === p.adds_up[1], P.addsUp(number(p.adds_up[0]), number(p.adds_up[1]))));
    if (r.adds.length) out.push(line(null, P.adds(r.adds.map((a) => T.means[a === "unit_cost" ? "cost" : a].toLowerCase()).join(T.and))));
    for (const x of r.adds.length ? [] : p.parts) {
      const used = x.rows + x.lost.reduce((n, l) => n + l.rows, 0);
      if (["sales", "purchases"].includes(x.part) && p.files > 1 && used < p.read - p.rejected) out.push(line(null, P.once(number(used))));
      if (x.lost.length) out.push(line(false, P.lost(number(x.lost.reduce((n, l) => n + l.rows, 0)), x.lost.slice(0, 3).map((l) => l.item).join(", "))));
      if (x.part === "items") out.push(line(x.priced > 0 ? null : false, P.items(number(x.rows), number(x.priced))));
      if (x.part === "stock") out.push(line(null, P.stock(number(x.quantity), day(x.first))));
      if (["sales", "purchases"].includes(x.part)) out.push(line(null, P.pieces(number(x.quantity), x.returns)), x.money === null ? "" : line(null, P.money(S.analytics.rupiah(x.money))));
    }
    if (!p.documents && !Object.keys(p.totals).length && !p.adds_up && !r.adds.length && ["sales", "purchases"].includes(r.parts[0])) out.push(line(null, P.noTotal));
    const days = p.parts.find((x) => ["sales", "purchases"].includes(x.part) && x.first && !r.adds.length) ?? (r.parts[0] === "stock_rollforward" && p.printed_days ? { first: p.printed_days[0], last: p.printed_days[1] } : null);
    return el("div", { class: "proof" }, days ? timeline({ lit: { from: days.first, to: days.last }, start: days.first }) : "", el("ul", {}, out));
  }

  function columns(r) {
    const can = FITS[kindOf(r)] ?? every, used = r.columns.filter((c) => can.includes(c.means)), rest = r.columns.filter((c) => !used.includes(c));
    const row = (c) => {
      const pick = el("select", { "aria-label": T.is(c.column), disabled: state.busy, on: { change: () => say(r, { columns: { [c.column]: pick.value } }) } },
        el("option", { value: "" }, T.unused), can.map((m) => el("option", { value: m, selected: m === c.means }, T.means[m])));
      const aside = c.by_ai !== undefined ? T.ai.said(c.by_ai) : c.ai_refused ? T.ai.refused(T.means[c.ai_refused]) : c.refused ? T.refused(T.means[c.refused]) : !can.includes(c.means) && T.aside[c.means] || (c.sure || !can.includes(c.means) ? "" : c.why);
      return el("div", { class: "column" }, el("div", {}, el("b", {}, c.column), el("span", {}, c.examples.length ? c.examples.join("  ·  ") : c.filled ? T.hidden : T.empty)),
        el("div", {}, pick, aside ? el("span", { class: c.refused ? "look" : null }, aside) : ""));
    };
    return [el("div", { class: "columns" }, el("div", { class: "column head", "aria-hidden": "true" }, el("span", {}, T.inFile), el("span", {}, T.meansHere)), used.map(row)),
      rest.length ? el("details", { class: "report", open: state.restOpen, on: { toggle: (e) => { state.restOpen = e.target.open; } } }, el("summary", {}, T.rest(rest.length)), el("div", { class: "columns" }, rest.map(row))) : ""];
  }

  function draw() {
    if (!state.draft) return box.replaceChildren(el("p", { class: "proofWait", role: "status" }, state.failed || T.first), state.failed ? el("button", { class: "link", type: "button", on: { click: back } }, T.back) : "");
    const list = layouts(), out = state.draft.reports.filter((r) => !r.same_as && !list.includes(r));
    state.at = Math.min(state.at, Math.max(0, list.length - 1));
    if (state.todo) {
      box.replaceChildren(...todo());
      if (document.activeElement === document.body) box.querySelector(".todoTitle").focus({ preventScroll: true });      // the pressed button is gone: the keyboard goes on from the top of the list
      return;
    }
    const r = list[state.at], ready = list.length && list.every(agreed) && state.proof && !state.proof.stopped;
    const open = waiting().length, answered = given().length, sure = list.filter(agreed).length;
    const kids = [suggestionBox(S.todo.waits(open), answered, open + answered, () => { state.todo = true; draw(); box.scrollIntoView({ block: "start" }); }) ?? "", el("p", { class: "quiet" }, T.intro),
      list.length ? howFar(sure, list.length, T.confirmed(sure, list.length)) : "", el("nav", { class: "learnTabs", "aria-label": T.reports }, list.map((x, i) => el("button", { type: "button", "aria-current": i === state.at ? "true" : null, on: { click: () => { state.at = i; draw(); } } },
      el("i", { class: agreed(x) ? "yes" : x.questions.length ? "asks" : null }), el("b", {}, reportName(x)), el("span", {}, agreed(x) ? T.state.yes : x.questions.length ? T.state.asks(x.questions.length) : T.state.look))))];
    if (r) {
      const same = state.draft.reports.filter((x) => x.same_as === r.file).length, lines = ["sales", "purchases"].includes(r.parts[0]) && !r.adds.length;
      kids.push(el("header", { class: "learnHead" }, el("h3", {}, r.parts.length ? T.looks[r.adds.length ? "invoices" : r.parts.length > 1 ? "items_stock" : r.parts[0]] : T.unsure),
        el("p", {}, short(r.file) + (same ? T.andMore(same) : ""), lines ? [" ", el("button", { class: "link", type: "button", disabled: state.busy, on: { click: () => say(r, { side: r.parts[0] === "sales" ? "purchases" : "sales" }) } }, T.other[r.parts[0]])] : "")),
        r.questions.length ? "" : aiOffer(r), figures(r), ...columns(r),
        el("div", { class: "actions" }, r.parts.length ? el("button", { class: agreed(r) ? "link" : "primary", type: "button", disabled: state.busy || r.questions.length > 0 || agreed(r) || !state.proof || Boolean(state.proof.stopped), on: { click: () => {
          state.yes[r.key] = mark(r);
          const next = list.findIndex((x) => !agreed(x));
          if (next >= 0) state.at = next;
          draw(); box.scrollIntoView({ block: "start", behavior: "smooth" });
        } } }, agreed(r) ? T.agreed : T.agree) : "", el("button", { class: "link", type: "button", disabled: state.busy, on: { click: () => say(r, { leave: true }) } }, T.leave)));
    } else kids.push(el("p", { class: "empty" }, T.none));
    if (out.length) kids.push(el("details", { class: "report", open: state.outOpen ?? (!list.length && out.some((x) => x.for_ai)), on: { toggle: (e) => { state.outOpen = e.target.open; } } }, el("summary", {}, T.notUsed(out.length)), el("div", { class: "sorted" }, out.map((x) => el("div", {}, el("div", {}, el("b", {}, short(x.file)), el("span", {}, x.not_used), aiOffer(x)),
      state.answers[x.key]?.leave ? el("button", { class: "link", type: "button", on: { click: () => say(x, { leave: false }) } }, S.folder.useIt) : "")))));
    kids.push(state.failed ? el("p", { class: "act", style: "white-space:pre-wrap" }, state.failed) : "", el("div", { class: "actions learnEnd" },
      el("button", { class: "primary", type: "button", disabled: !ready || state.busy, on: { click: save } }, ready ? T.save : T.left(list.filter((x) => !agreed(x)).length)), el("button", { class: "link", type: "button", on: { click: back } }, T.back)));
    box.replaceChildren(...kids);
  }
  if (state.draft) draw(); else read();
  return box;
}

/** flow: this step is part of a folder import. The files are already here, and flow.next goes on to the pictures. */
function importPage(flow, now = single) {
  const M = S.importing;
  const box = el("div");
  const count = (c) => c ? [M.rows(number(c.rows)), c.sum === null ? "" : el("span", { class: "under" }, M.total(number(c.sum))), c.to ? el("span", { class: "under" }, span(c.from, c.to)) : ""] : "";
  // What the owner has to know before pressing Import, in words. Empty when nothing is lost.
  function needs({ parts, changes: { days, suppliers, unlisted, rejected, stops } }) {
    const W = M.needs, sum = (list) => number(list.reduce((n, r) => n + r.rows, 0));
    const few = (list) => list.slice(0, 5).map((r) => r.item).join(", ") + (list.length > 5 ? W.more(number(list.length - 5)) : "");
    const key = (kind, words) => el("span", {}, el("i", { class: kind }), words);
    // Sales and purchases always show their days: what the file covers, and what Plumb has that it does not.
    const drawn = parts.filter((p) => p.inFile?.to && ["sales", "purchases"].includes(p.part)).map((p) => {
      const d = days.find((x) => x.part === p.part), start = earliest(p.inFile.from, p.now.from);
      return [W.covers(L.sections[p.part].toLowerCase()),
        [timeline({ lit: { ...p.inFile, days: d?.stretches }, held: p.now, start }), el("div", { class: "key" }, key("lit", M.line.file(number(p.inFile.rows))), d?.outside ? key("known", M.line.stays(number(d.outside))) : "",
          [p.inFile.to, p.now.to].filter(Boolean).sort().at(-1) < isoToday() ? key("", M.line.empty) : "")]];
    });
    const fewer = days.filter((d) => d.inside > parts.find((p) => p.part === d.part).inFile.rows);
    return [...drawn, ...fewer.map((d) => W.fewer(d.part === "purchases" ? "purchase" : "sales", number(d.inside), number(parts.find((p) => p.part === d.part).inFile.rows))),
      suppliers ? W.suppliers(number(suppliers)) : "", unlisted.length ? W.unlisted(sum(unlisted), few(unlisted)) : "",
      stops.length ? W.stops(sum(stops), few(stops)) : "", rejected ? W.rejected(number(rejected)) : ""].filter(Boolean);
  }
  const problem = el("p", { class: "act", style: "white-space:pre-wrap;margin-top:12px" });
  const picker = el("input", { type: "file", multiple: true, hidden: true, on: { change: () => { add(chosen(picker)); picker.value = ""; } } });
  function add(files) {
    addFiles(now, files);
    now.checked = now.done = now.sorted = now.learning = null; now.failed = now.asks = "";
    draw();
  }
  const check = () => behind(now, "check", async (screen) => {
    now.asks = ""; now.checked = now.done = null;
    if (!flow) {
      const { id, sorted } = await sortFiles(now.files, screen, 0.6);
      now.sorted = sorted; now.folder = id;
      if (sorted.learn) return;                                                   // reports of a new shop: the page offers to go through them first
      await takeData();
      if (!now.id) return;
    }
    await look(screen);
  });
  // nothing to import: no id, and the page says what the files are
  const takeData = async () => { now.id = piles(now.sorted, "data").length ? (await post("/api/folder/use", { id: now.folder, only: "data" })).data : null; };
  const carryOn = () => { now.learning = null; delete now.sorted.learn; behind(now, "check", async (screen) => { await takeData(); if (now.id) await look(screen); }); };
  const look = async (screen) => {
    screen.at(S.loading.check.stage, flow ? 0.3 : 0.6);
    const found = await post("/api/import/check", { id: now.id });
    if (found.needs) now.asks = found.needs; else now.checked = found;
  };
  const go = () => behind(now, "go", async () => {
    const result = await post("/api/import/run", { id: now.id });
    now.done = result; now.files = []; now.sorted = null;
  }).then(() => now.done && checkLoad());                    // the receipt of the load, and fresh figures everywhere
  const startAgain = () => { Object.assign(now, { files: [], checked: null, sorted: null, learning: null, asks: "", failed: "" }); draw(); };
  function draw() {
    if (now.busy) return box.replaceChildren(now.screen.node);
    if (now.learning) return box.replaceChildren(learnPage(now.learning, (sorted) => { now.sorted = sorted; carryOn(); }, () => { now.learning = null; draw(); }));
    const kids = [];
    problem.textContent = now.failed;
    if (!now.done && !flow) {
      kids.push(dropZone(M.drop, M.kinds, M.choose, () => picker.click(), (t) => filesIn(t).then(add).catch((e) => { now.failed = e.message; draw(); })), picker);
      if (now.files.length && !now.sorted) kids.push(pickedFiles(now, draw));
    }
    if (now.sorted && !now.done) {
      const words = [now.sorted.learn ? learnOffer(now.sorted, () => { now.learning = newLearning(now.folder); draw(); }, piles(now.sorted, "data").length ? carryOn : null) : !piles(now.sorted, "data").length && S.folder.noData, now.asks && M.needs[now.asks], ...(now.checked ? needs(now.checked) : []), belongsElsewhere(now.sorted, now.files, "pictures")].filter(Boolean);
      if (words.length) kids.push(bubble(words));
    }
    if (now.asks && !now.done && !now.sorted) kids.push(bubble([M.needs[now.asks]]));
    if (now.checked && !now.done) {
      const words = needs(now.checked);
      if (words.length && !now.sorted) kids.push(bubble(words));
      const around = (p) => now.checked.changes.days.find((d) => d.part === p.part);
      const will = (p) => !p.inFile ? badge(M.keep) : p.part === "items" && now.checked.merge ? badge(M.merge, "warning") : badge(around(p) ? (around(p).inside ? M.days : around(p).outside ? M.newDays : M.add) : p.now.rows ? M.replace : M.add, "positive");
      kids.push(table([{ head: M.cols.part, cell: (p) => L.sections[p.part] ?? p.part }, { head: M.cols.inFile, n: true, cell: (p) => count(p.inFile) },
        { head: M.cols.now, n: true, cell: (p) => count(p.now) }, { head: M.cols.will, cell: will }], now.checked.parts));
      if (now.sorted) kids.push(whatBecame(now.sorted, "data"));
      const sent = now.checked.parts.filter((p) => p.inFile).map((p) => p.part);
      if (sent.length < now.checked.parts.length) kids.push(beside(["sales", "purchases", "stock_rollforward", "stock"].find((p) => sent.includes(p)) ?? "items",
        Object.fromEntries(now.checked.parts.map((p) => [p.part, p.inFile ? { ...p.inFile, here: true } : p.now]))));
      if (now.checked.merge) kids.push(el("p", { class: "note" }, M.mergeNote));
      if (now.checked.report) kids.push(el("details", { class: "report" }, el("summary", {}, M.report), el("pre", {}, now.checked.report)));
    }
    if (now.sorted && !now.checked && !now.done) kids.push(whatBecame(now.sorted, "data"));
    if (now.done) {
      kids.push(el("p", { class: now.done.same ? "verdict good" : "verdict act" }, now.done.same ? M.allSame : M.someDiffer),
        table([{ head: M.cols.part, cell: (p) => L.sections[p.part] ?? p.part }, { head: M.cols.inFile, n: true, cell: (p) => count(p.inFile) },
          { head: M.cols.after, n: true, cell: (p) => count(p.inPlumb) },
          { head: M.cols.result, cell: (p) => p.same ? badge(p.merged ? M.merged : p.kept ? M.sameDays(number(p.kept)) : M.same, "positive") : badge(M.differs, "urgent") }], now.done.parts));
    }
    const skip = flow && el("button", { class: now.done ? "primary" : "link", type: "button", on: { click: flow.next } }, now.done ? flow.nextWords : flow.skipWords);
    kids.push(problem, el("div", { class: "actions" },
      now.done ? (flow ? skip : [el("a", { class: "primary", href: "#analytics/lines" }, M.see), el("button", { class: "link", type: "button", on: { click: () => { now.done = now.checked = null; draw(); } } }, M.again)])
        : now.sorted && !now.checked && !now.asks && !now.failed ? el("button", { class: "btn", type: "button", on: { click: startAgain } }, M.other)
        : now.checked ? [now.checked.changes.stops.length ? null : el("button", { class: "primary", type: "button", on: { click: go } }, now.checked.changes.suppliers || now.checked.changes.days.some((d) => d.inside > now.checked.parts.find((p) => p.part === d.part).inFile.rows) ? M.needs.goAnyway : M.go), skip || el("button", { class: "link", type: "button", on: { click: startAgain } }, M.other)]
        : flow ? [el("button", { class: "primary", type: "button", on: { click: check } }, S.folder.retry), skip]
        : el("button", { class: "primary", type: "button", disabled: !now.files.length, on: { click: check } }, M.check)));
    if (!flow && !now.checked && !now.done && !now.sorted) kids.push(held());
    box.replaceChildren(...kids);
  }
  // What is in Plumb already, part by part. A click opens the part beside the page.
  function held() {
    const node = el("div", { class: "held" });
    api("/api/progress").then(({ have: h, loaded }) => {
      const have = { items: { rows: h.items }, sales: { rows: h.sales, from: h.sales_from, to: h.sales_to }, purchases: { rows: h.purchases, from: h.purchases_from, to: h.purchases_to },
        stock: { rows: h.stock, from: h.stock_as_of, to: h.stock_as_of }, stock_rollforward: { rows: h.movements, from: h.movements_from, to: h.movements_to } };
      const rows = Object.keys(have).filter((p) => have[p].rows);
      node.replaceChildren(el("p", { class: "verdict" }, rows.length ? M.held : M.nothingHeld), rows.length ? el("p", { class: "quiet" }, M.heldHint) : "", rows.length ? table([{ head: M.cols.part, cell: (p) => L.sections[p] },
        { head: M.rowsHead, n: true, cell: (p) => M.rows(number(have[p].rows)) }, { head: M.covers, n: true, cell: (p) => have[p].to ? timeline({ lit: have[p], start: earliest(...rows.map((r) => have[r].from)), small: true }) : "" }], rows, { open: (p) => openPart(p, have, loaded[p]) }) : "");
    }).catch((error) => { problem.textContent = error.message; });
    return node;
  }
  now.draw = draw; now.check = check;
  if (flow && !now.checked && !now.done && !now.busy && !now.failed && !now.asks) check(); else draw();
  return [box];
}

// ---------------------------------------------------------------- Product pictures
const newPictures = () => ({ files: [], id: null, sorted: null, check: null, result: null, tab: "", accept: {}, replace: false, done: null,      // kept while Plumb is open, like an import
  busy: "", screen: null, failed: "", draw: () => {} });                  // a long reading goes on while another page is open
const album = newPictures();
let shortNames = {};                                                      // every item's short name, line and category

/** One picture, large, in the side panel, with everything known about it. The arrows go through the pictures beside it. */
function openPicture(list, at) {
  const P = S.pictures.panel, m = list[at], about = shortNames[m.code] ?? {};
  const fact = (k, v) => v ? [el("dt", {}, k), el("dd", {}, v)] : null;
  const step = (by, words, sign) => el("button", { class: "btn", type: "button", "aria-label": words, disabled: !list[at + by], on: { click: () => openPicture(list, at + by) } }, sign);
  if (modal.hidden) cameFrom = document.activeElement;
  modal.replaceChildren(el("div", { class: "window suggestion picture", role: "complementary", "aria-label": m.name ?? P.unsure },
    el("header", {}, el("div", {}, el("h2", {}, m.name ? about.short ?? m.name : P.unsure), el("div", { class: "quiet", style: "margin-top:4px" }, about.line ?? "")),
      el("button", { class: "close", type: "button", "aria-label": S.item.close, on: { click: closeItem } }, "×")),
    el("div", { class: "body" },
      el("a", { href: m.src, target: "_blank", rel: "noopener", title: P.large }, el("img", { src: m.src, alt: m.name ?? "" })),
      el("dl", {}, fact(P.name, m.name), fact(P.code, m.code), fact(P.category, about.category), fact(P.where, m.where), fact(m.name ? P.why : P.doubt, m.why), fact(P.state, m.saved ? P.has : "")),
      m.code ? el("a", { class: "fullPage", href: itemAddress(m.code) }, P.item) : null),
    el("footer", {}, el("span", {}, P.of(at + 1, list.length)), el("span", { class: "steps" }, step(-1, P.before, "‹"), step(1, P.after, "›")))));
  modal.hidden = false;
  document.body.classList.add("itemOpen");
}

function picturesPage(flow, pics = album) {
  const P = S.pictures, M = S.importing;
  const box = el("div");
  const problem = el("p", { class: "act", style: "white-space:pre-wrap;margin-top:12px" });
  const picker = el("input", { type: "file", multiple: true, hidden: true, on: { change: () => { add(chosen(picker)); picker.value = ""; } } });
  function add(files) {
    addFiles(pics, files);
    pics.result = pics.done = pics.sorted = null; pics.failed = ""; draw();
  }
  const known = async () => { const s = await api("/api/pictures"); shortNames = s.about; return s; };       // short names and categories
  const check = () => behind(pics, "pictures", async (screen) => {
    if (!flow) {
      const { id, sorted } = await sortFiles(pics.files, screen, 0.2);
      pics.sorted = sorted;
      if (!piles(sorted, "pictures").length) return;                              // no pictures, and the page says what the files are
      pics.id = (await post("/api/folder/use", { id, only: "pictures" })).pictures;
    }
    const from = flow ? 0.05 : 0.2;
    pics.accept = {}; pics.replace = false;
    screen.at(S.loading.pictures.stage, from);
    pics.result = await following(`/api/pictures/progress?id=${pics.id}`, (p) => {
      const part = p.pages ? (p.number - 1 + p.page / p.pages) / p.of : 0;
      screen.at(part === 1 ? S.loading.matching : S.loading.page(p), from + (0.95 - from) * part);
    }, () => post("/api/pictures/check", { id: pics.id }));
    pics.tab = pics.result.unsure.length ? "unsure" : "matched";
    await known();
  });
  const save = () => closeItem() || behind(pics, "save", async () => {
    pics.done = await post("/api/pictures/save", { id: pics.id, accept: Object.fromEntries(Object.entries(pics.accept).filter(([, code]) => code)), replace: pics.replace });
    pics.files = []; pics.result = pics.sorted = null;
    if (pics !== album && !album.busy && !album.result) album.draw();          // the Pictures section beside it shows them too
  });

  const fresh = (kind, name) => `/api/pictures/image?id=${pics.id}&kind=${kind}&name=${encodeURIComponent(name)}`;
  // A picture and its short name. Everything else about it is one click away, in the side panel.
  function grid(list) {
    const shown = el("div", { class: "photos" }), wrap = el("div", {}, shown);
    const tile = (m, i) => {
      const n = shortNames[m.code] ?? { short: m.name, line: "" };
      return el("button", { type: "button", class: "photo", title: m.name, on: { click: () => openPicture(list, i) } }, el("img", { src: m.src, alt: "", loading: "lazy" }), el("b", {}, n.short), el("span", {}, n.line));
    };
    const next = (from) => {
      shown.append(...list.slice(from, from + 60).map((m, i) => tile(m, from + i)));
      wrap.querySelector(".more")?.remove();
      if (list.length > from + 60) wrap.append(el("button", { class: "link more", type: "button", on: { click: () => next(from + 60) } }, P.more(list.length - from - 60)));
    };
    next(0);
    return wrap;
  }
  const row = (p) => el("details", { class: "photoProblem" }, el("summary", {}, el("b", {}, p.item_name || p.file), badge(P.kind[p.kind] ?? p.kind, p.group === "check" ? "warning" : "")),
    el("p", {}, p.what), el("p", {}, p.fix), p.file && p.item_name ? el("p", { class: "quiet" }, p.file) : "");
  const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1);
  const panes = {
    matched: (r) => grid(r.matched.map((m) => ({ ...m, why: sentence(m.why), src: fresh("matched", m.code) }))),
    unsure: (r) => {
      const list = r.unsure.map((u) => ({ src: fresh("unsure", u.id), why: sentence(u.why), where: u.where }));
      return el("div", { class: "asks" }, r.unsure.map((u, i) => {
        const picked = pics.accept[u.id], choose = (code) => () => { if (code === undefined) delete pics.accept[u.id]; else pics.accept[u.id] = code; draw(); };
        return el("div", { class: "ask1" }, el("button", { type: "button", class: "photo", title: P.panel.look, on: { click: () => openPicture(list, i) } }, el("img", { src: list[i].src, alt: P.panel.look })),
          el("div", {}, picked === undefined
            ? [el("p", {}, P.which), el("div", { class: "chips" }, u.items.map((i) => el("button", { type: "button", on: { click: choose(i.code) } }, i.name)), el("button", { type: "button", on: { click: choose("") } }, P.neither))]
            : el("p", {}, picked ? P.chosen(u.items.find((i) => i.code === picked).name) : P.skipped, " ", el("button", { class: "link", type: "button", on: { click: choose(undefined) } }, P.undo)),
            el("p", { class: "quiet" }, list[i].why + ".")));
      }));
    },
    missing: (r) => el("div", { class: "photoProblems" }, r.problems.filter((p) => p.group === "missing").map(row)),
    wrong: (r) => el("div", { class: "photoProblems" }, r.problems.filter((p) => p.group !== "missing").map(row)),
  };
  const startAgain = () => { Object.assign(pics, { files: [], result: null, sorted: null, failed: "" }); draw(); };
  // What came with the pictures: a bubble when something belongs in Data, then every file and what became of it.
  function sent() {
    if (!pics.sorted) return [];
    const words = [!piles(pics.sorted, "pictures").length && S.folder.noPictures, belongsElsewhere(pics.sorted, pics.files, "data")].filter(Boolean);
    return [words.length ? bubble(words) : "", whatBecame(pics.sorted, "pictures")];
  }
  function draw() {
    if (pics.busy) return box.replaceChildren(pics.screen.node);
    const r = pics.result, kids = [];
    problem.textContent = pics.failed;
    if (pics.done) kids.push(el("p", { class: "verdict good" }, P.done(pics.done)));
    if (!r) {
      if (!flow) kids.push(dropZone(P.drop, P.kinds, M.choose, () => picker.click(), (t) => filesIn(t).then(add).catch((e) => { pics.failed = e.message; draw(); })), picker);
      if (pics.files.length && !flow && !pics.sorted) kids.push(pickedFiles(pics, draw));
      kids.push(...sent());
      kids.push(problem);
      if (flow) kids.push(el("div", { class: "actions" }, pics.done ? "" : el("button", { class: "primary", type: "button", on: { click: check } }, S.folder.retry),
        el("button", { class: pics.done ? "primary" : "link", type: "button", on: { click: flow.next } }, pics.done ? flow.nextWords : flow.skipWords)));
      else if (pics.sorted && !pics.failed) kids.push(el("div", { class: "actions" }, el("button", { class: "btn", type: "button", on: { click: startAgain } }, M.other)));
      else if (pics.files.length) kids.push(el("div", { class: "actions" }, el("button", { class: "primary", type: "button", on: { click: check } }, P.check)));
      const saved = el("div", { class: "savedPhotos" });
      kids.push(saved);
      known().then((s) => saved.replaceChildren(el("p", { class: "verdict" }, P.have(s.have.length, s.items)),
        s.have.length ? grid(s.have.map((m) => ({ ...m, why: sentence(m.why), src: `/api/pictures/image?code=${encodeURIComponent(m.code)}` }))) : "")).catch((e) => { problem.textContent = e.message; });
    } else {
      const size = { matched: r.matched.length, unsure: r.unsure.length, missing: r.problems.filter((p) => p.group === "missing").length, wrong: r.problems.filter((p) => p.group !== "missing").length };
      const old = r.matched.filter((m) => m.saved).length;
      const keep = r.matched.length - (pics.replace ? 0 : old) + Object.values(pics.accept).filter(Boolean).length;
      kids.push(...sent().slice(0, 1), el("p", { class: "verdict" }, P.summary(r)), tabs(P.tabs, P.hint, size, pics.tab, (k) => { pics.tab = k; closeItem(); draw(); }),
        size[pics.tab] ? panes[pics.tab](r) : el("p", { class: "empty" }, P.none[pics.tab]),
        ...sent().slice(1), el("details", { class: "report" }, el("summary", {}, P.read), el("pre", {}, r.read.map((f) => `${f.file || "Pictures"}: ${f.what}`).join("\n"))));
      if (old) kids.push(el("label", { class: "replace" }, el("input", { type: "checkbox", checked: pics.replace, on: { change: (e) => { pics.replace = e.target.checked; draw(); } } }), P.replace(old)));
      kids.push(problem, el("div", { class: "actions" },
        el("button", { class: "primary", type: "button", disabled: !keep, on: { click: save } }, keep ? P.save(keep) : P.nothing),
        flow ? el("button", { class: "link", type: "button", on: { click: flow.next } }, flow.skipWords)
          : el("button", { class: "link", type: "button", on: { click: startAgain } }, P.again)));
    }
    box.replaceChildren(...kids);
  }
  pics.draw = draw; pics.check = check;
  if (flow && !pics.result && !pics.done && !pics.busy && !pics.failed) check(); else draw();
  return [box];
}

/** The five parts Plumb needs: which files they come from and the days they cover, or what each missing one is for. */
function captured(sorted, h) {
  const F = S.folder, order = ["items", "sales", "purchases", "stock", "stock_rollforward"];
  const held = { items: h?.items, sales: h?.sales, purchases: h?.purchases, stock: h?.stock, stock_rollforward: h?.movements };
  const start = earliest(...order.flatMap((p) => (sorted.parts[p]?.days ?? []).map((d) => d[0])));
  const names = (files) => files.length > 2 ? F.files(files.length) : files.map((f) => f.split("/").pop()).join(F.and);
  return el("div", { class: "captured" }, order.map((part) => {
    const p = sorted.parts[part];
    if (!p?.files.length) return el("div", { class: "absent" }, el("div", {}, el("b", {}, L.sections[part]), el("span", {}, F.why[part])), badge(held[part] ? F.inPlumb : F.notYet, held[part] ? "" : "warning"));
    return el("div", {}, el("div", {}, el("b", {}, L.sections[part]), el("span", {}, names(p.files))),
      p.days.length ? timeline({ lit: { from: p.days[0][0], to: p.days.at(-1)[1], days: p.days }, start, small: true }) : el("span", { class: "count" }, S.importing.rows(number(p.rows))));
  }));
}

/** Four boxes with a number each, that choose what is shown below them. */
const tabs = (names, hints, size, on, pick) => el("div", { class: "photoTabs", role: "tablist" }, Object.keys(size).map((k) => el("button", { type: "button", role: "tab", "aria-selected": String(k === on), on: { click: () => pick(k) } },
  el("span", {}, names[k]), el("b", {}, number(size[k])), el("small", {}, hints[k]))));

// ---------------------------------------------------------------- A whole folder
// Drop everything the company has. Plumb looks inside each file, says what it is, and then takes the data and
// the pictures through the same two steps as above, one after the other.
const bulk = { id: "", files: [], sorted: null, leave: new Set(), tab: "data", stage: "", ids: {}, data: null, pictures: null, busy: "", screen: null, failed: "", draw: () => {} };

/** Every file in what was dropped, folders inside folders included, each with its path. */
async function filesIn(transfer) {
  const roots = [...transfer.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean), out = [];
  const walk = async (entry, path) => {
    if (entry.isFile) return out.push({ path: path + entry.name, file: await new Promise((ok, no) => entry.file(ok, no)) });
    const reader = entry.createReader();
    for (;;) {                                                         // a browser hands over at most 100 at a time
      const some = await new Promise((ok, no) => reader.readEntries(ok, no));
      if (!some.length) break;
      for (const e of some) await walk(e, `${path}${entry.name}/`);
    }
  };
  for (const r of roots) await walk(r, "");
  return out;
}

function folderPage() {
  const F = S.folder;
  const box = el("div"), problem = el("p", { class: "act", style: "white-space:pre-wrap;margin-top:12px" });
  const picker = el("input", { type: "file", multiple: true, webkitdirectory: "", hidden: true,
    on: { change: () => { take(chosen(picker)); picker.value = ""; } } });
  function take(all) {
    bulk.files = []; addFiles(bulk, all);
    const seen = bulk.files;
    const top = seen[0]?.path.split("/")[0] + "/";                 // the folder's own name says nothing about a file
    if (seen.length && seen.every(({ path }) => path.startsWith(top))) for (const f of seen) f.path = f.path.slice(top.length);
    bulk.failed = ""; bulk.sorted = bulk.learning = null; bulk.leave.clear();
    if (seen.some(({ path }) => PLUMB_READS.test(path))) sort(); else { bulk.failed = F.nothing; draw(); }
  }
  const sort = () => behind(bulk, "sort", async (screen) => {
    const { id, sorted } = await sortFiles(bulk.files, screen, 1);
    bulk.id = id;
    bulk.have = await api("/api/progress").catch(() => null);
    bulk.sorted = sorted; bulk.files = []; bulk.stage = "sorted";
    bulk.tab = sorted.files.some((f) => f.pile === "fix") ? "fix" : sorted.files.some((f) => f.pile === "data") ? "data" : "pictures";
  });
  async function use() {
    try {
      bulk.ids = await post("/api/folder/use", { id: bulk.id, leave: [...bulk.leave] });
      // The two steps start clean, with the files that were just sorted.
      bulk.data = { ...newImport(), id: bulk.ids.data }; bulk.pictures = { ...newPictures(), id: bulk.ids.pictures };
      bulk.stage = bulk.ids.data ? "data" : "pictures"; bulk.failed = "";
    } catch (error) { bulk.failed = error.message; }
    draw();
  }
  const finish = () => { bulk.stage = "end"; closeItem(); draw(); };
  const flows = {
    data: () => importPage({ next: () => { if (bulk.ids.pictures) { bulk.stage = "pictures"; draw(); } else finish(); }, nextWords: bulk.ids.pictures ? F.toPictures : F.finish, skipWords: F.skipData }, bulk.data),
    pictures: () => picturesPage({ next: finish, nextWords: F.finish, skipWords: F.skipPictures }, bulk.pictures),
  };
  const row = (f) => {
    const out = bulk.leave.has(f.file), used = f.pile === "data" || f.pile === "pictures";
    return el("div", { class: out ? "out" : null }, el("div", {}, el("b", {}, f.file.split("/").pop()), el("span", {}, [f.what, f.rows ? S.importing.rows(number(f.rows)) : ""].filter(Boolean).join(", "), f.why ? `${f.what ? ". " : ""}${f.why}` : "")),
      used ? el("button", { class: "link", type: "button", on: { click: () => { if (out) bulk.leave.delete(f.file); else bulk.leave.add(f.file); draw(); } } }, out ? F.useIt : F.leaveIt) : "");
  };
  function draw() {
    if (bulk.busy) return box.replaceChildren(bulk.screen.node);
    if (bulk.learning) return box.replaceChildren(learnPage(bulk.learning, (sorted) => { bulk.sorted = sorted; bulk.learning = null; bulk.tab = "data"; draw(); }, () => { bulk.learning = null; draw(); }));
    problem.textContent = bulk.failed;
    if (!bulk.stage) return box.replaceChildren(dropZone(F.drop, F.kinds, F.choose, () => picker.click(), (t) => filesIn(t).then(take).catch((e) => { bulk.failed = e.message; draw(); })), picker, problem);
    if (bulk.stage === "end") return box.replaceChildren(el("p", { class: "verdict good" }, F.end), el("p", { class: "quiet" }, F.endNote),
      el("div", { class: "actions" }, el("a", { class: "primary", href: "#imports/progress" }, F.seeProgress), el("button", { class: "link", type: "button", on: { click: () => { bulk.stage = ""; draw(); } } }, F.again)));
    const at = ["sorted", "data", "pictures"].indexOf(bulk.stage);
    const way = el("ol", { class: "way" }, F.steps.map((name, i) => el("li", { class: i < at ? "past" : null, "aria-current": i === at ? "step" : null }, name)));
    if (bulk.stage !== "sorted") return box.replaceChildren(way, ...flows[bulk.stage]());
    const s = bulk.sorted, size = Object.fromEntries(["data", "pictures", "skip", "fix"].map((k) => [k, s.files.filter((f) => f.pile === k).length]));
    const keep = s.files.filter((f) => (f.pile === "data" || f.pile === "pictures") && !bulk.leave.has(f.file)).length;
    box.replaceChildren(way, el("p", { class: "verdict" }, F.summary(s.files.length, size.data + size.pictures)),
      s.learn ? bubble([learnOffer(s, () => { bulk.learning = newLearning(bulk.id); draw(); })]) : "",
      captured(s, bulk.have?.have),
      tabs(F.tabs, F.hint, size, bulk.tab, (k) => { bulk.tab = k; draw(); }),
      size[bulk.tab] ? el("div", { class: "sorted" }, s.files.filter((f) => f.pile === bulk.tab).map(row)) : el("p", { class: "empty" }, F.none[bulk.tab]),
      problem, el("div", { class: "actions" }, el("button", { class: s.learn ? "btn" : "primary", type: "button", disabled: !keep, on: { click: use } }, F.go(keep)),
        el("button", { class: "link", type: "button", on: { click: () => { bulk.stage = ""; draw(); } } }, F.again)));
  }
  bulk.draw = draw;
  draw();
  return [box];
}

// ---------------------------------------------------------------- Data Integration: three sections side by side
// Thin lines part the page in three. Nothing open: each section says what it is for. Click one and it takes the
// room, while the others shrink to an edge that explains itself when the mouse is on it. Several can stay open, so
// data and pictures can be compared. What is open is remembered while Plumb is open.
const openSections = new Set();

// Symbols drawn in the same dots as the loading globe. A "#" is a dot of the shape, the rest is the quiet background.
const SYMBOLS = {
  data: ["...............", "............##.", "............##.", "......##....##.", "......##....##.", "......##.##.##.", "...##.##.##.##.", "...##.##.##.##.", "##.##.##.##.##.", "##.##.##.##.##.", "##.##.##.##.##."],
  pictures: ["###############", "#.............#", "#..........##.#", "#..........##.#", "#....#........#", "#...###....#..#", "#..#####..###.#", "#.#############", "###############", "###############", "..............."],
  folder: ["...............", "######.........", "#######........", "###############", "###############", "...............", "###############", "###############", "###############", "###############", "###############"],
};
function symbol(name) {
  const NS = "http://www.w3.org/2000/svg", rows = SYMBOLS[name], svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 150 110"); svg.setAttribute("class", "symbol"); svg.setAttribute("aria-hidden", "true");
  rows.forEach((row, y) => [...row].forEach((c, x) => {
    const dot = document.createElementNS(NS, "circle");
    dot.setAttribute("cx", x * 10 + 5); dot.setAttribute("cy", y * 10 + 5); dot.setAttribute("r", c === "#" ? 3.4 : 1.3);
    if (c === "#") { dot.setAttribute("class", "on"); dot.style.transitionDelay = `${x * 22 + (rows.length - y) * 12}ms`; }      // the colour runs across the shape
    svg.append(dot);
  }));
  return svg;
}

function integrationPage(first) {
  const W = S.ways, names = S.tree.new, make = { data: () => importPage(), pictures: () => picturesPage(), folder: folderPage };
  if (make[first]) { openSections.add(first); history.replaceState(null, "", "#imports/new"); }        // an address can open a section, and closing it stays closed
  const tip = el("div", { class: "secTip", hidden: true });
  const parts = Object.keys(make).map((k) => {
    const face = el("button", { class: "face", type: "button", on: { click: () => toggle(k, true) } }, symbol(k), el("span", { class: "words" }, el("b", {}, names[k]), el("span", { class: "what" }, W[k].what), el("span", { class: "when" }, W[k].when), el("span", { class: "go" }, W.open)));
    const shut = el("button", { class: "min", type: "button", title: W.minimise, "aria-label": `${W.minimise}: ${names[k]}`, on: { click: () => toggle(k, false) } }, "–");
    const inside = el("div", { class: "inside" }), box = el("div", { class: "opened" }, el("header", {}, symbol(k), el("div", {}, el("h2", {}, names[k]), el("p", {}, W[k].what)), shut), inside);
    const sec = el("section", { class: "sec", "aria-label": names[k] }, face, box);
    const explain = () => {                                  // only an edge needs it: a wide section already says it
      if (!sec.classList.contains("edge")) return;
      const at = sec.getBoundingClientRect();
      tip.replaceChildren(el("b", {}, names[k]), el("p", {}, W[k].what), el("p", { class: "quiet" }, W[k].when));
      tip.hidden = false;
      tip.style.top = `${at.top + 70}px`;
      tip.style.left = `${at.left > 330 + page.getBoundingClientRect().left ? at.left - tip.offsetWidth - 10 : at.right + 10}px`;
    };
    for (const [event, act] of [["mouseenter", explain], ["focusin", explain], ["mouseleave", () => { tip.hidden = true; }], ["focusout", () => { tip.hidden = true; }]]) sec.addEventListener(event, act);
    return { k, sec, face, shut, inside };
  });
  function lay() {
    for (const { k, sec, face, inside } of parts) {
      const on = openSections.has(k);
      sec.className = `sec ${on ? "open" : openSections.size ? "edge" : "rest"}`;
      face.setAttribute("aria-expanded", String(on));
      if (on && !inside.childNodes.length) inside.append(...make[k]());       // made once, then only hidden, so nothing in it is lost
    }
    tip.hidden = true;
  }
  function toggle(k, on) {
    if (on) openSections.add(k); else openSections.delete(k);
    closeItem(); lay();
    const p = parts.find((x) => x.k === k);
    (on ? p.shut : p.face).focus({ preventScroll: true });
    tip.hidden = true;
  }
  openWay = (k) => toggle(k, true);
  lay();
  return el("div", { class: "secs" }, parts.map((p) => p.sec), tip);
}

// ---------------------------------------------------------------- The tree
// group (a heading in the sidebar) -> page (a line in the sidebar) -> view (cards or tabs at the top of the page).
// Every view has its own address, such as #analytics/velocity/running-out, so it can be linked to and the back button works.

const list = (name) => () => listPage(name);
const TREE = {
  ask: { page: askPage, icon: "✦" },
  analytics: { sections: {
    lines: { icon: "⇆", page: list("sales") },
    velocity: { icon: "⇅", pages: { overview: () => overviewPage("velocity"), "running-out": list("running_out"), "not-selling": list("not_selling"), "selling-more": list("selling_more"), "selling-less": list("selling_less") } },
    trends: { icon: "◫", pages: { month: () => trendsPage("month"), week: () => trendsPage("week"), day: () => trendsPage("day") } },
    sellers: { icon: "△", pages: { overview: () => overviewPage("sellers"), top: list("top_sellers"), categories: list("categories") } },
    buying: { icon: "⇣", pages: { reorders: list("reorders"), suppliers: list("suppliers") } },
    prices: { icon: "¤", pages: { "price-list": list("prices"), "stock-value": () => [el("p", { class: "empty" }, S.analytics.stockValueLocked)] } },
    anomalies: { icon: "◎", pages: { "not-adding-up": list("not_adding_up"), adjusted: list("adjusted") } },
    profit: { icon: "◇", page: () => [el("p", { class: "empty" }, S.ask.locked)] },
  } },
  data: { sections: { items: { icon: "▤", page: list("items") }, purchases: { icon: "↻", page: list("purchases") }, stock: { icon: "◈", page: list("stock") } } },
  imports: { sections: {
    progress: { icon: "◔", page: progressPage },
    new: { icon: "↥", whole: integrationPage },
    files: { icon: "⊡", pages: { sources: filesPage, learned: learnedPage, loads: list("loads") } },
    suggestions: { icon: "⬡", pages: { open: roomsPage, decided: () => suggestionsPage("decided") } },
  } },
  settings: { icon: "⚙", page: setupPage },
};

/** Setup: how long the supplier takes. The owner picks a number, sees what it would change, and only then says yes. */
function setupPage() {
  const D = S.settings, box = el("div", {}, el("p", { class: "quiet" }, "…"));
  let asked = 0;       // the newest preview asked for, so a slower, older one is not drawn over it
  const load = async () => {
    const now = await api("/api/delivery");
    const result = el("div", { class: "whatIf", "aria-live": "polite" });
    const field = el("input", { type: "number", inputmode: "numeric", min: now.least, max: now.most, step: "1", value: now.days, "aria-label": D.question });
    const save = async (what, button) => {
      button.disabled = true;
      try { await api("/api/delivery", what); } catch (error) { button.disabled = false; result.replaceChildren(el("p", { class: "act" }, error.message)); return; }
      counted.clear(); suggested = null;
      shop = await api("/api/shop").catch(() => shop);
      await load().catch((error) => box.replaceChildren(el("p", { class: "act" }, error.message)));
    };
    const look = async () => {
      const mine = ++asked, days = Number(field.value);
      for (const b of quick.children) b.setAttribute("aria-pressed", String(Number(b.dataset.days) === days));
      if (field.value !== "" && days === now.days) { result.replaceChildren(); return; }
      if (!field.value || !Number.isInteger(days) || days < now.least || days > now.most) { result.replaceChildren(el("p", { class: "quiet" }, D.range(now.least, now.most))); return; }
      result.replaceChildren(el("p", { class: "quiet" }, D.working));
      let p;
      try { p = await api(`/api/delivery?days=${days}`); } catch (error) { if (mine === asked) result.replaceChildren(el("p", { class: "act" }, error.message)); return; }
      if (mine !== asked) return;
      const count = (label, a, b) => el("li", {}, el("span", {}, label), el("b", {}, a === b ? D.same(number(a)) : D.fromTo(number(a), number(b))));
      const amount = (n, c) => n === null ? D.none : `${c.at_least ? D.atLeast : ""}${qty(n, c.unit)}`;
      const yes = el("button", { type: "button", class: "btn primary", on: { click: () => save({ days }, yes) } }, D.use(number(days)));
      result.replaceChildren(...[el("h3", {}, D.would(number(now.days), number(days))),
        el("ul", { class: "wordList" }, count(D.toOrder, p.now.to_order, p.then.to_order), count(D.urgent, p.now.urgent, p.then.urgent), count(D.warn, p.now.warn, p.then.warn)),
        p.changed ? el("h3", {}, D.orders) : el("p", { class: "quiet" }, D.noOrders),
        p.changed ? el("ul", { class: "wordList" }, p.changes.map((c) => el("li", {}, el("span", {}, el("a", { href: `#item/${encodeURIComponent(c.item)}` }, c.item_name)), el("b", {}, D.fromTo(amount(c.now, c), amount(c.then, c)))))) : null,
        p.changed > p.changes.length ? el("p", { class: "quiet" }, D.more(number(p.changed - p.changes.length))) : null,
        yes].filter(Boolean));
    };
    let wait;
    field.addEventListener("input", () => { clearTimeout(wait); asked++; result.replaceChildren(); wait = setTimeout(look, 400); });
    const quick = el("div", { class: "chips" }, D.quick.map(([days, name]) => el("button", { type: "button", "data-days": days, "aria-pressed": String(days === now.days), on: { click: () => { field.value = days; look(); } } }, name)));
    const back = now.last && now.mayChange ? el("button", { type: "button", class: "link", on: { click: () => save({ back: true }, back) } }, D.putBack(number(now.last.from))) : null;
    box.replaceChildren(...[
      el("p", { class: "bigSet" }, D.days(number(now.days))),
      el("p", { class: "whyText" }, D.means(number(now.days), number(now.covers), number(now.warn))),
      now.last ? el("p", { class: "quiet" }, D.changed(number(now.last.from), stamp(now.last.at)), " ", back) : null,
      now.mayChange ? el("div", { class: "setDays" }, el("h3", {}, D.pick), quick, el("label", {}, field, D.unit)) : el("p", { class: "quiet" }, D.ownerOnly),
      result].filter(Boolean));
  };
  load().catch((error) => box.replaceChildren(el("p", { class: "act" }, error.message)));
  const delivery = el("div", { class: "detail" }, el("div", { class: "detailTitle" }, D.question), el("div", { class: "detailSub" }, D.sub), box);
  return shop?.web && shop.role === "owner" ? el("div", {}, delivery, visitsBox()) : delivery;
}

/** When Plumb's own people looked at this shop. Only on the web, and only for the owner. */
function visitsBox() {
  const V = S.visits, list = el("div", {}, el("p", { class: "quiet" }, "…"));
  api("/api/visits").then(({ visits }) => list.replaceChildren(visits.length
    ? el("ul", { class: "wordList" }, visits.map((v) => el("li", {}, el("span", {}, v.actor), el("b", {}, stamp(v.at))))) : el("p", { class: "quiet" }, V.none)),
  (error) => list.replaceChildren(el("p", { class: "act" }, error.message)));
  return el("div", { class: "detail" }, el("div", { class: "detailTitle" }, V.title), el("div", { class: "detailSub" }, V.sub), list);
}

// The lists whose size is the figure on a card.
const COUNTED = { "running-out": "running_out", "not-selling": "not_selling", "selling-more": "selling_more", "selling-less": "selling_less",
                  "not-adding-up": "not_adding_up", adjusted: "adjusted",
                  top: "top_sellers", categories: "categories", reorders: "reorders", suppliers: "suppliers", "price-list": "prices" };
let drawCounts = () => {};

function treePage(doorKey, sectionKey, pageKey) {
  const section = TREE[doorKey].sections[sectionKey];
  if (section.whole) return section.whole(location.hash.split("/")[2]);          // a page that lays itself out, edge to edge
  let chooser = null;
  // The dashboard: one bar across the top with every analytics section, so the sidebar needs one line for all of them.
  const sectionBar = doorKey !== "analytics" ? null : el("nav", { class: "sectionBar", "aria-label": S.dash.title },
    Object.keys(TREE.analytics.sections).map((k) => el("a", { href: `#analytics/${k}`, "aria-current": k === sectionKey ? "page" : null }, mark(k), el("span", {}, S.tree.analytics[k]))));
  if (section.pages) {
    const keys = Object.keys(section.pages).filter((k) => k !== "overview");   // the overview is where a section opens, not a card
    const address = (k) => `#${doorKey}/${sectionKey}/${k}`;
    const current = (k) => k === pageKey ? "page" : null;
    if (keys.some((k) => S.hint[k])) {
      const cards = Object.fromEntries(keys.map((k) => [k, card(S.tree[sectionKey][k], "", S.hint[k], { href: address(k), "aria-current": current(k) })]));
      const figure = (k, n) => countTo(cards[k].querySelector(".kpiValue"), n, `${sectionKey}/${k}`);
      chooser = el("nav", { class: "kpiRow" + (visited.has(sectionKey) ? "" : " first"), "aria-label": S.tree[doorKey][sectionKey] }, Object.values(cards));
      drawCounts = async () => {
        if (sectionKey === "suggestions") {
          const rows = await api("/api/suggestions").then((r) => r.rows).catch(() => []);
          figure("open", rows.filter((r) => r.status === "open").length);
          figure("decided", rows.filter((r) => r.status !== "open").length);
        } else {
          const counts = await api(`/api/counts?lists=${keys.map((k) => COUNTED[k]).join(",")}`).catch(() => ({}));
          for (const k of keys) if (counts[COUNTED[k]] !== undefined) figure(k, counts[COUNTED[k]]);
        }
      };
      drawCounts();
    } else {
      chooser = el("nav", { class: "tabRow", "aria-label": S.tree[doorKey][sectionKey] }, keys.map((k) => el("a", { href: address(k), "aria-current": current(k) }, S.tree[sectionKey][k])));
    }
  }
  visited.add(sectionKey);
  const leafKey = section.pages ? pageKey : sectionKey;
  const made = (section.pages ? section.pages[pageKey] : section.page)();
  const leaf = Array.isArray(made) ? { inside: made } : made;
  return [sectionBar, chooser, leaf.above, el("div", { class: leaf.asList ? "detail asList" : "detail" },
    el("div", { class: "detailTitle" }, leaf.title ?? (section.pages ? S.tree[sectionKey][pageKey] : S.tree[doorKey][sectionKey])),
    el("div", { class: "detailSub" }, leaf.sub ?? S.about[leafKey]?.(shop?.overview ?? {}) ?? ""),
    leaf.inside, el("div", { class: "source" }, freshness()))];
}

function drawSidebar(doorKey, sectionKey) {
  const line = (href, icon, label, on, spark) => el("a", { href, "aria-current": on ? "page" : null },
    el("span", { class: "icon", "aria-hidden": "true" }, icon), label, spark && el("span", { class: "spark", "aria-hidden": "true" }, "✦"));
  doors.replaceChildren(...Object.entries(TREE).flatMap(([k, door]) => [el("div", { class: "group" }, S.groups[k]),
    ...(k === "analytics" ? [line("#analytics", "◫", S.dash.title, k === doorKey)]
      : door.sections ? Object.entries(door.sections).map(([s, section]) => line(`#${k}/${s}`, section.icon, S.tree[k][s], k === doorKey && s === sectionKey))
                      : k === "ask" ? [line("#ask", door.icon, S.doors.ask, k === doorKey && !sectionKey, true),
                                       line("#suggestions", "✧", S.suggestions.title, sectionKey === "suggested"),
                                       line("#sessions", "◷", S.sessions.title, sectionKey === "sessions"),
                                       shop?.role === "owner" && line("#accuracy", "◎", S.accuracy.title, sectionKey === "accuracy")].filter(Boolean)
                      : [line(`#${k}`, door.icon, S.settings.title, k === doorKey)])]));
}

/** Build the page again in the other language. A chat that is not saved would be lost, so it is carried over. */
function switchLanguage(language) {
  if (talk.busy || opened.busy) return;
  try { sessionStorage.setItem("plumb-talk", JSON.stringify({ conversation: talk.conversation, kept: talk.kept, exchanges: talk.exchanges.map(({ redraw, ...x }) => x) })); } catch { /* the chat then starts empty */ }
  chooseLanguage(language);
  location.reload();
}
try {
  const carried = JSON.parse(sessionStorage.getItem("plumb-talk"));
  sessionStorage.removeItem("plumb-talk");
  if (carried) Object.assign(talk, carried);
} catch { /* nothing carried over */ }

let accountOpen = false;
function drawTopbar(title, onAsk) {
  const o = shop?.overview;
  const toggle = onAsk ? null : el("button", { class: "chatToggle", type: "button", title: S.top.assistant, "aria-label": S.top.assistant, "aria-pressed": String(chatOpen),
    on: { click: () => { chatOpen = !chatOpen; show(); } } }, "✦");
  const account = el("button", { class: "account", type: "button", "aria-label": S.top.account, "aria-expanded": String(accountOpen),
    on: { click: (e) => { e.stopPropagation(); accountOpen = !accountOpen; drawTopbar(title, onAsk); } } }, (shop?.actor ?? "?").charAt(0).toUpperCase());
  // The button names the other language, in that language. The page is built again in it, and an open chat comes along.
  const other = Object.keys(LANGUAGES).find((k) => k !== LANGUAGE);
  const language = el("button", { class: "language", type: "button", lang: other, disabled: talk.busy, on: { click: () => switchLanguage(other) } }, LANGUAGES[other]);
  const light = document.documentElement.classList.contains("light"), named = light ? S.top.dark : S.top.light;
  const look = el("button", { class: "chatToggle look", type: "button", title: named, "aria-label": named, on: { click: () => {
    document.documentElement.classList.toggle("light", !light);
    try { localStorage.setItem("plumb-look", light ? "dark" : "light"); } catch { /* only until the page is closed */ }
    drawTopbar(title, onAsk); topbar.querySelector(".look").focus();
  } } }, mark(light ? "moon" : "sun"));
  topbar.replaceChildren(
    el("div", {}, el("div", { class: "title" }, title), el("div", { class: "sub" }, shop && o ? S.top.sub(shop.shop, day(o.sales_through)) : "")),
    el("div", { class: "tools" }, o && el("div", { class: "fresh" }, el("i"), S.top.stock(day(o.data_date))), language, look, toggle, account,
      accountOpen && shop && el("div", { class: "dropdown", on: { click: (e) => e.stopPropagation() } },
        el("div", { class: "name" }, shop.actor), el("div", { class: "role" }, `${S.top.roles[shop.role] ?? shop.role} · ${shop.shop}`), shop.web ? el("a", { class: "note", href: "/cdn-cgi/access/logout" }, S.top.signOut) : el("div", { class: "note" }, S.top.noSignIn))));
}
document.addEventListener("click", () => { if (accountOpen) { accountOpen = false; topbar.querySelector(".dropdown")?.remove(); topbar.querySelector(".account")?.setAttribute("aria-expanded", "false"); } });

function show() {
  if (moving()) document.startViewTransition(draw); else draw();
}
function draw() {
  const [d, s, p] = location.hash.slice(1).split("/");
  if (d === "data" && s === "sales") return location.replace("#analytics/lines");   // the list of sales now lives on the Sales page
  if (d === "imports" && s === "pictures") return location.replace("#imports/new/pictures");   // pictures moved into Data Integration
  const isItem = d === "item" && s;
  const isSessions = d === "sessions" || d === "history";   // the old address still opens it
  const doorKey = isItem ? "data" : TREE[d] ? d : "ask", door = TREE[doorKey];
  closeItem();
  let view, title, sectionKey = null;
  if (isSessions) {
    sectionKey = "sessions";
    title = S.sessions.title;
    view = sessionsTab(d === "sessions" ? s : undefined);
    document.title = `${title} · ${S.product}`;
  } else if (d === "suggestions") {
    sectionKey = "suggested";
    title = S.suggestions.title;
    view = suggestionsTab(s);
    document.title = `${title} · ${S.product}`;
  } else if (d === "accuracy") {
    sectionKey = "accuracy";
    title = S.accuracy.title;
    view = accuracyPage(s, p);
    document.title = `${title} · ${S.product}`;
  } else if (isItem) {
    sectionKey = "items";
    title = S.tree.data.items;
    let code = s;
    try { code = decodeURIComponent(s); } catch { /* keep it as typed */ }
    view = itemPage(code);
  } else if (door.page) {
    title = doorKey === "ask" ? S.doors.ask : S.settings.title;
    view = door.page();
  } else {
    sectionKey = door.sections[s] ? s : Object.keys(door.sections)[0];
    const pages = door.sections[sectionKey].pages;
    const pageKey = pages ? (pages[p] ? p : Object.keys(pages)[0]) : null;
    title = S.tree[doorKey][sectionKey];
    view = treePage(doorKey, sectionKey, pageKey);
    document.title = `${[pageKey && S.tree[sectionKey][pageKey], title].filter(Boolean).join(" · ")} · ${S.product}`;
  }
  if (door.page && !isSessions && !isItem) document.title = `${title} · ${S.product}`;
  drawSidebar(doorKey, sectionKey);
  drawTopbar(title, doorKey === "ask");
  const wantChat = chatOpen && doorKey !== "ask";
  if (!wantChat && !chat.hidden) hideChat();
  page.classList.toggle("whole", Boolean(door.sections?.[sectionKey]?.whole));
  page.replaceChildren(el("div", { class: "inner" }, view));
  if (wantChat && chat.hidden) openChat();      // after the page, so the conversation belongs to the panel
  page.scrollTop = 0;
  watchScroll(title);
}

/** Once the heading of a list has scrolled away, the top bar carries it, so you always know which list you are in. */
let watcher = null;
function watchScroll(title) {
  watcher?.disconnect();
  topbar.classList.remove("scrolled");
  const heading = page.querySelector(".detailTitle"), shown = topbar.querySelector(".title");
  if (!heading || !shown) return;
  watcher = new IntersectionObserver(([entry]) => {
    const away = !entry.isIntersecting;
    topbar.classList.toggle("scrolled", away);
    shown.replaceChildren(el("span", {}, away && heading.textContent !== title ? `${title} · ${heading.textContent}` : title));
  }, { root: page, threshold: 0 });
  watcher.observe(heading);
}

// ---------------------------------------------------------------- Motion helpers

const calm = matchMedia("(prefers-reduced-motion: reduce)");
const moving = () => !calm.matches && typeof document.startViewTransition === "function";
if (typeof document.startViewTransition === "function") document.documentElement.classList.add("vt");
const visited = new Set();     // sections whose cards have already made their entrance
const counted = new Map();     // figures already shown, so a number only counts up when it is new or has changed

/** Show a figure, counting up to it the first time it is seen or when it has changed. It always lands on the exact value. */
function countTo(node, target, key, ms = 600, delay = 0) {
  target = Number(target);
  if (calm.matches || counted.get(key) === target || !target) { node.textContent = number(target); counted.set(key, target); return; }
  const from = counted.get(key) ?? 0;
  counted.set(key, target);
  node.textContent = number(from);
  let start = null;
  const step = (now) => {
    start ??= now + delay;
    const t = Math.min(Math.max((now - start) / ms, 0), 1);
    node.textContent = number(Math.round(from + (target - from) * (1 - (1 - t) ** 3)));
    if (t < 1 && node.isConnected) requestAnimationFrame(step); else node.textContent = number(target);
  };
  requestAnimationFrame(step);
}

// ---------------------------------------------------------------- The receipt of a load
// When new data has been loaded, the page shows once what came in and where it went: each part of the load
// with its real row count, lines running to the sections that use it, and what those sections now say.
// It is a receipt, not a progress bar: it plays only after the load has finished.

const R = S.receipt;
const PARTS = ["items", "sales", "purchases", "stock", "stock_rollforward"];
const FEEDS = { items: ["data", "analytics", "imports"], sales: ["data", "analytics"], purchases: ["data"], stock: ["data", "analytics"], stock_rollforward: ["analytics"] };

async function playReceipt() {
  document.getElementById("receipt")?.remove();
  const loads = (await api("/api/data?list=loads&page=1")).rows.filter((r) => r.latest);
  if (!loads.length) return;
  const o = shop?.overview ?? {};
  const open = shop?.role === "owner" ? await api("/api/suggestions").then((r) => r.rows.filter((x) => x.status === "open").length).catch(() => null) : null;
  const parts = PARTS.map((p) => loads.find((r) => r.section === p)).filter(Boolean);
  const dests = [
    ["data", [o.sales_through && R.salesTo(day(o.sales_through)), o.data_date && R.stockAt(day(o.data_date))]],
    ["analytics", [o.running_out !== undefined && R.runningOut(number(o.running_out)), o.not_selling !== undefined && R.notSelling(number(o.not_selling))]],
    ...(open === null ? [] : [["imports", [R.suggestions(open)]]]),
  ].map(([k, lines]) => [k, lines.filter(Boolean)]).filter(([, lines]) => lines.length);
  const svgNode = (tag, attrs) => { const n = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };
  const lines = svgNode("svg", { "aria-hidden": "true" });
  // Drawn once the boxes are on the page, so each line starts and ends at the middle of the box it joins.
  const drawLines = () => {
    const frame = lines.getBoundingClientRect();
    if (!frame.width) return;
    lines.setAttribute("viewBox", `0 0 ${frame.width} ${frame.height}`);
    const middle = (node) => { const b = node.getBoundingClientRect(); return b.top + b.height / 2 - frame.top; };
    const lanes = [...box.querySelectorAll(".lane")], ends = [...box.querySelectorAll(".dest")];
    parts.forEach((part, i) => {
      if (!Number(part.rows)) return;                       // nothing came in, so nothing flows
      for (const to of FEEDS[part.section] ?? []) {
        const j = dests.findIndex(([k]) => k === to);
        if (j < 0) continue;
        const y1 = middle(lanes[i]), y2 = middle(ends[j]), w = frame.width;
        const d = `M0 ${y1} C ${w / 2} ${y1}, ${w / 2} ${y2}, ${w} ${y2}`;
        for (const cls of ["glow", "", "spark"]) lines.append(svgNode("path", { d, pathLength: "1", class: cls, style: cls === "spark" ? `animation-delay:${1.35 + i * 0.08}s` : "" }));
      }
    });
  };
  const close = () => { clearTimeout(timer); document.removeEventListener("keydown", onKey); box.remove();
    for (const a of doors.querySelectorAll('a[href^="#data"], a[href^="#analytics"]')) a.classList.add("pulse"); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  const box = el("div", { id: "receipt", role: "dialog", "aria-modal": "true", "aria-label": R.title, on: { click: (e) => { if (e.target === box) close(); } } },
    el("div", { class: "receipt" },
      el("button", { class: "close", type: "button", "aria-label": R.close, on: { click: close } }, "×"),
      el("div", { class: "when" }, el("i"), R.loaded(stamp(loads[0].loaded_at))),
      el("h2", {}, R.title),
      el("div", { class: "flow" },
        el("div", { class: "lanes" }, parts.map((part, i) => {
          const figure = el("b");
          counted.delete(`load/${part.section}`);
          countTo(figure, part.rows, `load/${part.section}`, 700, 350 + i * 120);
          return el("div", { class: "lane" + (Number(part.rows) ? "" : " zero"), style: `animation-delay:${0.3 + i * 0.12}s` },
            el("span", {}, L.sections[part.section] ?? part.section, el("small", {}, Number(part.rows) ? part.file : R.none)), figure);
        })),
        lines,
        el("div", { class: "dests" }, dests.map(([k, facts], j) => el("div", { class: "dest", style: `animation-delay:${1.9 + j * 0.1}s` },
          el("strong", {}, R.to[k]), facts.map((f) => el("span", {}, f)))))),
      el("footer", {}, R.skip, el("a", { href: "#imports/files/learned", on: { click: close } }, R.history))));
  document.body.append(box);
  drawLines();
  document.addEventListener("keydown", onKey);
  box.querySelector(".close").focus();
  const timer = setTimeout(close, 12000);
}

/** Ask when data was last loaded. The first time, only remember it. After that, a newer time means a load has just arrived. */
async function checkLoad() {
  if (!shop || document.hidden) return;
  const at = (await api("/api/load").catch(() => null))?.at;
  if (!at) return;
  const key = `plumb.load.${shop.shop}`, seen = localStorage.getItem(key);
  localStorage.setItem(key, at);
  if (!seen || at <= seen) return;
  shop = await api("/api/shop").catch(() => shop);
  counted.clear(); suggested = null;
  draw();
  playReceipt();
}

window.addEventListener("hashchange", show);
api("/api/shop").then((s) => { shop = s; }).catch(() => {}).finally(() => { draw(); checkLoad(); setInterval(checkLoad, 5000); });
