# Plumb UI plan

Draft 1, 8 December 2026. Written for a shop owner who has never used an analytics tool and gets a
30-minute walkthrough. Matthew owns these decisions: everything here is a proposal.

The rule behind every choice below: **Plumb is a thing you ask, not a wall of charts you read.**
An owner opens it with a question in their head. The screen's job is to take that question, and to
let them check the answer. Charts are evidence, not decoration.

---

## 1. Navigation: five doors, and never more

Decided by Matthew, 8 Dec 2026. A single left sidebar. Five items. No right-hand bar anywhere in the product.

| Door | What lives there | Who uses it |
|---|---|---|
| **Ask Plumb** | The question box, and the answer below it. Nothing else. It is the first screen and the highlight of the product, so it carries the product's name. | The owner, daily |
| **Analytics** | The standing figures that help the owner decide what to do next: selling fastest, not selling, selling more or less than before, and most and least profitable (locked until the PPN basis is known). Short ranked lists, each linking to the full list in Data. | The owner, weekly |
| **Data** | Items, Sales, Purchases, Stock check. One table each. | The owner, when they want to see behind an answer |
| **Imports** | Files received, what was fixed or rejected, which features are locked. | The owner weekly, Matthew during setup |
| **Settings** | Businesses and PPN, sources (Accurate, Tokopedia, Shopee, TikTok), people. | Once at setup, rarely after |

**Second level never goes in the sidebar.** It appears as tabs across the top of the page it belongs
to. "Data" opens with four tabs: Items / Sales / Purchases / Stock check. This keeps the sidebar at
five lines forever, however many features we add, and it is the single rule that stops Plumb turning
into the apps the owner finds overwhelming.

Integrations are a tab inside Settings, not another door. An owner connects Shopee once a year.

**Names.** Matthew chose "Ask Plumb" over "Ask" (too general for the product's main feature) and
kept "Analytics" as its own door for decision figures.

---

## 2. Depth: three levels, and the owner chooses when to go deeper

Nothing on a screen shows detail the owner did not ask for.

- **Level 1 — the list.** A table, at most six columns. Item, category, stock, sold in 30 days, days
  left, status. Nothing else. No row shows money unless money is the subject of the table.
- **Level 2 — the panel.** Clicking a row slides a panel in from the right over the table, which
  stays visible and dimmed behind it. The panel holds everything about that one item: stock now,
  bought, sold, written off, and its movements newest first. Closing it returns to the same scroll
  position. (This is the pattern in Productboard and Linear; it keeps the owner from losing their
  place, which a full-page jump does.)
- **Level 3 — the full page.** One link at the top of the panel, "Open full history", for the rare
  case where someone wants every movement of one item since the beginning.

The same three levels work everywhere: a sales table opens an invoice panel, an imports table opens
a file panel listing what was fixed and rejected.

---

## 3. The Ask Plumb screen

What the owner sees first, top to bottom, on one screen with no scrolling needed:

1. **The heading**, "Ask Plumb about your shop".
2. **One question box**, wide, with the cursor already in it, and example questions under it as
   plain text links they can click ("what's running out?", "what isn't moving?", "does my stock add up?",
   "what did I sell this month?"). The links teach the product in the first ten seconds of the
   walkthrough.
3. **The answer**: a heading that states the finding, one sentence, a short table, and a line
   saying which files and dates it was worked out from. Standing figures live in Analytics.
4. **Locked features**, only if any are locked, as a quiet strip at the bottom: "Revenue is locked.
   We need to know whether your sales prices include PPN." with one button to fix it.

An answer appears under the question box on a white region: the number first, the sentence second, then a
small table or a single chart, then one line in grey saying which files it was measured from and the
dates it covers. The owner can click that line to open the file in Imports.

---

## 4. Locked features: the game pattern

A locked feature is never hidden and never greyed out with no explanation. It shows as a plain line in its
normal place, with its content replaced by:

> **Margin — locked**
> To unlock, we need: whether your sales prices include PPN.
> *[Tell us]*

One sentence saying what is missing, in the owner's words (not "sales.amount_includes_ppn"), and one
button. The features table in the shopping list already produces exactly this list, so the UI reads
it rather than hard-coding anything.

This turns setup into progress instead of error messages, and it gives the walkthrough a natural
ending: "here is what is still locked, and here is how to unlock it."

---

## 5. Colour: the 60 / 30 / 10 ratio

Three options. **Matthew chose A on 8 Dec 2026**: it sits well with both retailers' own colours, and bright colours read as spirit and optimism to Indonesian retailers.

### A — Workshop (chosen)

| Share | Role | Colour |
|---|---|---|
| 60% | Page, tables, space | Paper `#F7F6F3`, white `#FFFFFF` for a raised region, ink `#16181A` |
| 30% | Sidebar, primary buttons, the active tab line | Deep pine `#11322B` |
| 10% | The one action on a screen | Signal lime `#C8F031` |

Deep pine reads as goods, materials and trust rather than as a software product, which fits a shop
selling panels and flooring. Lime on pine is a genuinely bright pairing, so the 10% feels alive
without a gradient anywhere. Lime also reads well to someone who is red-green colour blind, which
amber-on-navy does not.

### B — Night market

60% warm sand `#FAF7F2` with ink `#1B1A17` · 30% deep indigo `#1B2A6B` · 10% hot amber `#FF9F1C`.
Warmer and more Indonesian in feel. The risk: amber is close to the colour we need for warnings, so
the accent and the warning state start competing.

### C — Clean slate

60% cool white `#F8F9FB` with ink `#0F1115` · 30% graphite `#1F2937` · 10% electric cyan `#00E0C6`.
Safe, and the most like every other dashboard on the internet.

### Rules that make the ratio real

- **60% is background, not a colour you notice.** If someone can describe the main colour, there is
  too much of it.
- **30% carries structure**: the sidebar fill, the top of a table, headings, and filled bars in a
  chart. It is also the primary button colour, because a primary button is structure, not emphasis.
- **10% appears once per screen.** One accent object in view at a time. Never as a block of
  background larger than a button, never two competing on the same screen.
- **Status is written in words, not coloured.** "Adds up", "Written off 450". The whole palette is
  paper, white, ink, one grey `#5E6360` for quiet text, pine, lime, and one red `#B4443A` kept for a
  figure the owner must act on. No tints, no transparency.
- **Charts get their own set**, derived from the 30% colour: one strong series plus two muted
  neighbours. Charts never use the 10% accent except to mark a single highlighted point.
- **Dark mode** is the same three roles, not an inversion: ink `#121412` as the 60%, pine lightened
  to `#1D4C41` for structure, the same lime, which stays legible on both.

### Type

One family (IBM Plex Sans in the mock-up), two weights (400 and 600), four sizes, default letter
spacing, sentence case everywhere, and tabular figures where numbers sit in a column. No monospace:
nothing in the owner's interface is code.

---

## 6. Language

**Decided by Matthew, 8 Dec 2026: the interface is in English.** The project exists to show FDE
work to an international audience, so English is the main language and comes first. Keep every
label in one strings file so another language can be added later without touching the screens.
Money stays in Rupiah (`Rp 1.234.500`); dates are written in English (`5 Dec 2026`).

---

## 7. What this design refuses to do

The list the build is held to:

1. No purple-to-blue gradient, no glass panels, no glow, no animated background.
2. No emoji as icons. One icon set, drawn at one stroke weight.
3. No cards. No bordered boxes, no shadows. Space groups things; a region that must stand apart
   gets a solid white fill. Only tables keep row rules and only form fields keep an outline.
4. No chart that a sentence could say better. A number with a date beats a sparkline.
5. No empty state that says "No data". It says what to do next and gives the button.
6. No metric on a screen without its date and its source line.
7. No second sidebar, no nested sidebar menus, no more than five top-level items, ever.
8. No invented numbers anywhere, including in demos. Demo data is generated and labelled as made up.
9. No screen that needs scrolling before the owner sees the thing they came for.
10. No feature that exists because the data allows it. It exists because an owner asked the question.

---

## 7b. House style: the no-slop rules

From 8 Dec 2026 every screen is held to Matthew's no-slop-design skill (twenty banned patterns).
For Plumb that means, on top of the list above: no pills, badges or chips (suggested questions are
text links, status is a table cell); no label above a heading; no uppercase labels; no tightened
letter spacing; no gradients or transparent colours; no dividers where space will do; no icons in
tiles; no invented interface detail; headings without a full stop; each thing said once.

Before any screen is shown, search its CSS and markup for: `letter-spacing`, `uppercase`, `italic`,
`mono`, `gradient`, `rgba`, `opacity`, `999px`, and any `border` that is not a table rule or a form
field.

---

## 8. Build order (fits the UI-last plan)

1. Ask Plumb screen with the locked strip, then Analytics with its four lists, reading the engine's `features.csv`.
2. Data → Stock check table and its right-hand panel. This is the screen that proves the whole model.
3. Data → Items, Sales, Purchases, same table and panel pattern, mostly reused.
4. Imports: files, fixed and rejected, locked features.
5. Settings: businesses, PPN, sources.

One table component and one panel component serve all four Data tabs. Building them once is what
makes the rest of the UI a day's work rather than a week's.
