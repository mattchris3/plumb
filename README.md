# Plumb

Plumb lets a small retailer ask plain questions about their own stock and sales.
It reads the messy exports their accounting software produces, turns them into one standard shape,
and answers from that, with every number traceable to a query.

This is an early version. Everything below runs on made-up data that ships with the repo.

## What works today

**Getting the data in**
- `shopping_list.yaml` is the fixed list of data Plumb needs, and which features each piece unlocks.
- `plumb_engine.py` follows a recipe (one per data source) to read a retailer's files into the standard,
  checks that stock adds up (opening + purchases - sales +/- adjustments = closing), and reports which
  features are unlocked and what is missing for the rest.
- A report can come in on its own once Plumb has the item list. Parts without a file are left as they are, and
  the check before an import says what goes with the report. Sales and purchases replace only the days they
  cover, so a day, a month or a year can be sent, and sending the same days again corrects them.
- `folder_sorter.py` takes a whole company folder, looks inside every file, and says which hold data, which
  hold pictures, which are not needed and why. A report is recognised by its columns and rows, so its file
  name does not matter. Every sheet of a workbook is read, old .xls files too. Several files of one report, such
  as one per month, are used together: each day comes from one file, so nothing counts twice. Files dropped on
  Data or on Pictures go through it as well. `python3 demo/make_company_folder.py --check` tests it on a made-up
  messy folder.
- The app speaks English and Bahasa Indonesia. The button at the top right switches, and each browser remembers its own.
  The words are in `assistant/web/strings.js` and `strings.id.js`; `node assistant/web/check_strings.mjs` says whether any
  line is missing in Indonesian. Ask Plumb answers in the language of the question, and
  `python3 evals/run.py <shop> --only id-` tests the Indonesian ones.
- `layout_learner.py` works out the reports of a shop Plumb has never seen: which column is the item, the date, the
  quantity, the money. It judges each column by its name and by what is in it, and drafts a recipe. No AI is used. A
  column whose name says nothing is only a guess, and is always asked about.
  In the app, Data Integration then shows every column with examples from the file, and the figures it gives beside the
  totals printed in the report. A person corrects or confirms it once, and the recipe is saved in `recipes/private/`,
  which is never committed. `python3 demo/make_new_shops.py --check` tests the drafts on three made-up shops with their
  own layouts, and `--confirm` tests that a person's corrections lead to the true figures.
- When a column still has no place, a person can press "Ask the AI" on the confirm screen (`assistant/src/columns.ts`).
  The AI gets the column names, a few counts and four rows with every letter and digit masked, and the page shows
  exactly that before anything is sent. Its answer is dropped when the column cannot hold it, and is otherwise a question
  to a person. `python3 evals/columns.py "toko contoh"` measures how many more columns it gets right than the code alone.
- `picture_engine.py` matches product pictures to the item list, from any mix of picture files, a list, a
  spreadsheet with pictures pasted in, a zip and PDF catalogues. Names that are only part of a picture are
  read on your own computer; no page is sent anywhere. It reports what is missing, what it is not
  sure of and what looks wrong, and never puts a picture on a guessed item. Saved pictures stay in the
  git-ignored `data/` folder.
- `db/schema.sql`, `db/views.sql` and `db/load.py` put the standard data into Postgres. One database
  serves every shop. Row level security is on for every table.

**The figures, defined once in SQL** (`db/views.sql`)
- Selling speed is measured over a look-back window that ends on the last day with a sale entered,
  not the stock date, so a week of unentered sales does not make every item look slower.
- Each shop sets its own delivery time and warning line (`db/settings.py`). An item with less stock
  than the delivery time covers is "order now"; inside the warning line it is "order soon".
- An item that has not sold for a long time is "check first" instead of urgent.
- A suggested order covers what the item sells during the delivery and a set number of days after it
  (`order_covers_days`, 30 to start with), minus what is on the shelf. The database works it out, not the model.
- The running-out list is ordered by pieces at risk: what the shop would fail to sell while waiting
  for a reorder placed today.
- Money is shown exactly as the shop's own files give it: the selling price (Analytics, Prices) and the
  amount on each sales line. Revenue (Analytics, Trends; the owner's Sales page; the `revenue_over_time`
  tool) unlocks only when every sales line says whether it includes PPN, and each figure is labelled with
  that basis. The owner sees revenue; staff do not. Cost prices never enter the database, so margin and
  stock value at cost stay locked. `python3 db/settings.py <shop> prices_include_ppn=yes` records what
  the owner said about the price list.

**Ask Plumb** (`assistant/`)
- `src/tools.ts` holds the only things the assistant can do: sixteen read-only tools, each tied to one
  shop, checked against the caller's role, and written to a tamper-evident log before any rows come back.
  The model never writes SQL and connects with a login that can read the views and nothing else.
- `src/ask.ts` is a conversation on the command line. It answers first, keeps
  the answer short, and offers one way to narrow. It asks before answering only when a question is unclear.
- `src/ai.ts` is the only place that talks to the AI: DeepSeek, for every shop. Questions and the rows the
  tools return are sent to it, so load a real shop only once its owner has agreed to that.
- In the web app a conversation is listed under Sessions only when someone presses Save as session. Every
  question and answer is still recorded in `plumb.answers`, because the accuracy checks read it.
- `src/mcp.ts` serves the same tools over the Model Context Protocol.

**Suggestions** (`assistant/src/suggest.ts`, `decide.ts`)
- Plumb looks through the item list for things that look wrong. Plain code finds stray spaces, a
  category typed two ways and two codes with one name. The AI finds what needs to know what the words
  mean: an item filed under the wrong category, a misspelt name.
- The model only proposes. Code checks each proposal (a category must be one the shop already uses,
  a name fix may not change a number), and nothing changes until a person accepts it.
- Accepting changes what Plumb shows, never the shop's own data. The original is kept, the decision
  is logged, and it can be undone.

**Evals** (`evals/`)
- `questions.yaml` holds questions with the correct answer worked out directly in SQL.
  `run.py` asks each one through the real command line and reports the pass rate, what failed,
  and tokens and time per question.
- `conversations.yaml` holds twelve conversations an owner would have, such as a customer waiting or a figure they do not
  believe. `talks.py` holds each one in English and Indonesian and checks every reply, not only the last.
  `test_talks.py` checks the checks, with good and bad replies written by hand and no AI.

**Learning from real use** (`assistant/src/checks.ts`, `review.ts`)
- Every answer Ask Plumb gives is saved with its question and tool calls, and checked on the spot:
  a number no tool returned, an answer given without calling a tool, a tool that failed, an over-long answer.
- A second model call, the auditor (`audit.ts`), then reads the answer against the tool results and says
  whether every claim is supported. It is given nothing else, it must quote the sentence it objects to
  (code drops any quote the answer does not contain), and it only reports. `npm run review` shows how
  often it agrees with the answers people judged by hand, which is how far to trust it.
- In a conversation the owner can type `/wrong` and why. `npm run review` lists the answers that were
  flagged or marked wrong, and `npm run review -- test <number>` turns one into a test question in
  `evals/private/`, where a person writes its correct answer as SQL. `run.py` asks those too.
- Every answer also gets a note of what the owner was trying to do, whether they got it, and if not, why (`plumb.needs`,
  written in `assistant/src/needs.ts`). Counted by day, week and month, it shows which needs Plumb should meet next.
  A person reads the notes and decides. Nothing in Plumb changes by itself because of them.
- The Accuracy page opens one week at a time (`src/week.ts`): what to read first, what people came for, and how much of it got
  a full answer. `npm run week -- --shop "<shop>"` holds every count on that page against the database.
- The day after order advice, the owner is asked once, with one tap, what they did (`src/followup.ts`). At most one a day.
- Words are kept for 12 months. After that questions and answers are emptied and only the labels stay (`plumb.forget_old_words`
  in `db/assistant.sql`). The audit log keeps its look-ups, because it cannot be changed, and a question you turned into a private test
  yourself stays in `evals/private` until you delete it there. Ask Plumb says that questions are saved.
- When Plumb lacks what a question needs, the app says it was saved, once it really is. An owner who says what they decided, or
  that a figure is wrong, gets the same line (`src/told.ts`). Nothing they say changes a figure; a correction goes to the review.
- This is not model training and nothing adjusts itself. Real questions decide what gets tested; a
  person decides what to change; the tests show whether the change helped.

**Changing how Plumb talks** (`assistant/playbook/`, `assistant/src/playbook.ts`)
- How Plumb talks and which next questions it offers are plain lines in `talking.md` and `next-questions.md`, for every shop.
  A line is only words to the AI. Figures, access, the number check and the tests are kept by the tools, the database and
  the code, whatever a line says.
- A change is one line, waiting as a small file in `playbook/changes/`, with what it is for in a form code can measure.
- `python3 evals/compare.py <change> "<shop>"` asks every test question with and without it. One question that was right and
  comes out wrong stops it. So does a change that does not do what it is for.
- The Accuracy page then shows both answers, and a person presses Use it or Leave it. The line goes into the file; the commit
  is theirs. The page shows this only in a copy that has its git folder.
- Plumb also says what keeps going wrong in the questions people really asked (`notice.ts`): the same miss three times in 90
  days, or one answer marked wrong. Code counts them. When something has to be built, it only writes the request. When a line
  may help, a person can ask for one: the AI drafts it, and it then waits for the same test and the same yes.
- A drafted line waits in `evals/private/changes/`, which git ignores, because it holds a shop's real questions. Only the line
  itself goes into the playbook. The AI is never shown the test questions.
- Words for columns in files (`column-words.md`): when a person tells Plumb which column of an item list is the price, the
  category, the unit or the stock, and its name was new, such as "Bandrol" for the selling price, that word waits on the
  same page. Try it puts the word on every column of three made-up shops, also where it does not belong, without any AI. One
  column or report that was right and comes out wrong, or a wrong meaning nobody was asked about, stops it. It cannot tell
  whether the word really means that: the person who says yes does. After a yes, Plumb asks "Is this the
  selling price?" in any shop's item list, once it has settled everything else by itself. The word changes nothing until a
  person there says yes. Columns that say what kind of report it is, such as
  a day, a supplier or a quantity, are never left to a learned word. Names with a digit, a title such as Ibu, or a word that
  stands in the file's own lines are not kept. A person's bare name is not recognised as one.

**What Plumb may adjust** (`assistant/src/words.ts`)
- The shop's own words: when an owner calls an item "the oak one" and it is clear which item that is, the app asks once
  whether to remember it. Only the owner's tap saves it (`plumb.shop_notes`), it stays with that shop, and it can be
  taken back under What Plumb learned. A word decides which item a question is about. It never changes a figure.
- The supplier's delivery time (`assistant/src/delivery.ts`): the owner sets it on the Setup page. Before saving, the page
  shows which orders would change and by how much, worked out by the same views with the new number in place and then taken
  back. The warning line keeps its distance to it. Every change is in the audit log and can be put back.
- What someone sees first (`assistant/src/order.ts`): when they type questions about one subject on three different days in a
  month, the suggestion for the subject they ask about most moves to the front for them. The page says why, and one tap puts it back. Only this changes without
  asking: no suggestion is left out, no figure changes, and an answer keeps the usual order. Tapped questions do not count,
  because those were Plumb's own idea. `PLUMB_ORDER_AFTER=1` moves it after one day, to try it out.

**The interface** (`assistant/src/server.ts`, `assistant/web/`)
- A small local web server and four plain files: no framework, no build step. A dark dashboard with a
  grouped sidebar: Ask Plumb; Analytics (Velocity, Trends, Sellers, Buying, Prices, Anomalies, Profit, locked); Data (Items, Sales,
  Purchases, Stock check); Imports (Progress, Data Integration, Files uploaded, Item list fixes); Setup. Inside a page, cards with a count
  or a row of tabs choose the view, for example Velocity: running out, not selling, selling more, selling
  less; Sellers: top sellers, by category; Buying: reorder history, suppliers (owner only); Prices: price
  list, stock value (locked). Every view has its own address, so a link can open one list directly.
- Ask Plumb opens with a welcome and up to four boxes on what to look out for today; pressing one asks its
  question. The Suggestions page holds all of them: the list on the right, the chosen one with why it matters,
  questions to ask and the items behind it. No AI writes them: each is a list the app already has, read
  fresh for that role, so nothing is stored and a suggestion goes away once the data no longer shows it.
- Ask Plumb is a page of its own and also a panel that opens at the right of any other page, with the
  same conversation in both.
- When the page sees that new data has been loaded, it shows a receipt once: each part of the load with its
  real row count, lines running to the sections that use it, and what those sections now say. It is a
  receipt of a finished load, not a progress bar, and can be replayed from Load history.
- Lists are searched and paged on the server, 25 rows at a time. Clicking an item opens its details in a window.
- Files uploaded shows which source file each sale and purchase came from, the dates it covers and what it
  added. Each run of `db/load.py` is recorded in `plumb.loads`, so the load history starts from the next load.
  Original file names are not yet kept for the item list and stock, and the page says so.
- The pages work out nothing themselves. Answers come through the same checked and saved path as the
  command line, lists through the same role-checked, logged tools the assistant uses.
- Under each answer: what it was worked out from and how fresh the data is, what the auditor found,
  and Right / Wrong for the owner.
- No sign-in yet. Who is asking is fixed when the server starts, and it answers only to the computer it runs on.

**Not built yet:** guided setup (Settings), sign-in, money figures, a second data source.

## Run it

Needs Python 3 with `pyyaml` (and `openpyxl` and `xlrd` for Excel files, `pillow`, `pypdfium2`, `rapidocr` and `onnxruntime` for pictures), `psql`, a Postgres database, and Node 20 or later.
Put `DATABASE_URL` and `DEEPSEEK_API_KEY` in `.env.local` (see `.env.example`).

    python3 demo/make_demo_data.py                       # made-up shop "toko contoh"
    python3 demo/make_picture_pack.py --check            # match the made-up picture pack, compare with the planted answers
    python3 db/load.py "toko contoh" demo/made_up        # load it
    python3 db/settings.py "toko contoh" delivery_days=30 running_out_days=45
    python3 db/make_reader.py                            # once: the assistant's read-only login
    python3 db/check.py "toko contoh"                    # health report, including the audit log
    python3 db/check_analytics.py "toko contoh" demo/made_up   # Sellers, Buying, Prices worked out again from the files

    cd assistant && npm install
    npm run ask                                          # a conversation
    npm run ask -- "What is about to run out?"           # one question
    npm run web                                          # the interface, at http://localhost:4173
    npm run suggest                                      # look for things that seem wrong
    npm run decide -- accept 1                           # or ignore, or reopen
    npm run review                                       # answers flagged by the checks or marked wrong
    npm run review -- wrong 12 "why"                     # or right 12, or test 12 to make it a test

    cd .. && python3 evals/run.py "toko contoh" --dry    # the questions and their correct answers
    python3 evals/run.py "toko contoh"                   # ask them all and score the answers
    python3 evals/talks.py "toko contoh"                 # twelve whole conversations, in English and Indonesian
    python3 evals/compare.py                             # changes to how Plumb talks that wait for a test

To read a retailer's own exports into the standard:

    python3 plumb_engine.py shopping_list.yaml recipes/<recipe>.yaml <folder of exports> <output folder>

How the same app runs on a server, with a sign-in and a database for each shop: [docs/on-the-web.md](docs/on-the-web.md). It has not been put online yet.

## Data

No real retailer data is in this repo, and none will be. Demo data is made up and labelled as such.
Real recipes, exports, eval reports, real questions and connection details are git-ignored.
