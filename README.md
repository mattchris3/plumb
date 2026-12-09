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
- `db/schema.sql`, `db/views.sql` and `db/load.py` put the standard data into Postgres. One database
  serves every shop. Row level security is on for every table.

**The figures, defined once in SQL** (`db/views.sql`)
- Selling speed is measured over a look-back window that ends on the last day with a sale entered,
  not the stock date, so a week of unentered sales does not make every item look slower.
- Each shop sets its own delivery time and warning line (`db/settings.py`). An item with less stock
  than the delivery time covers is "order now"; inside the warning line it is "order soon".
- An item that has not sold for a long time is "check first" instead of urgent.
- The running-out list is ordered by pieces at risk: what the shop would fail to sell while waiting
  for a reorder placed today.
- No view shows money. Revenue and margin stay locked until the shop confirms its tax basis.

**Ask Plumb** (`assistant/`)
- `src/tools.ts` holds the only things the assistant can do: seven read-only tools, each tied to one
  shop, checked against the caller's role, and written to a tamper-evident log before any rows come back.
  The model never writes SQL and connects with a login that can read the views and nothing else.
- `src/ask.ts` is a conversation on the command line using the Claude API. It answers first, keeps
  the answer short, and offers one way to narrow. It asks before answering only when a question is unclear.
- `src/mcp.ts` serves the same tools over the Model Context Protocol.

**Suggestions** (`assistant/src/suggest.ts`, `decide.ts`)
- Plumb looks through the item list for things that look wrong. Plain code finds stray spaces, a
  category typed two ways and two codes with one name. Claude finds what needs to know what the words
  mean: an item filed under the wrong category, a misspelt name.
- The model only proposes. Code checks each proposal (a category must be one the shop already uses,
  a name fix may not change a number), and nothing changes until a person accepts it.
- Accepting changes what Plumb shows, never the shop's own data. The original is kept, the decision
  is logged, and it can be undone.

**Evals** (`evals/`)
- `questions.yaml` holds questions with the correct answer worked out directly in SQL.
  `run.py` asks each one through the real command line and reports the pass rate, what failed,
  and tokens and time per question.

**Not built yet:** the interface (`docs/ui-plan.md` is the plan), money figures, a second data source.

## Run it

Needs Python 3 with `pyyaml` (and `openpyxl` for the engine), `psql`, a Postgres database, and Node 20 or later.
Put `DATABASE_URL` and `ANTHROPIC_API_KEY` in `.env.local` (see `.env.example`).

    python3 demo/make_demo_data.py                       # made-up shop "toko contoh"
    python3 db/load.py "toko contoh" demo/made_up        # load it
    python3 db/settings.py "toko contoh" delivery_days=30 running_out_days=45
    python3 db/make_reader.py                            # once: the assistant's read-only login
    python3 db/check.py "toko contoh"                    # health report, including the audit log

    cd assistant && npm install
    npm run ask                                          # a conversation
    npm run ask -- "What is about to run out?"           # one question
    npm run suggest                                      # look for things that seem wrong
    npm run decide -- accept 1                           # or ignore, or reopen

    cd .. && python3 evals/run.py "toko contoh" --dry    # the questions and their correct answers
    python3 evals/run.py "toko contoh"                   # ask them all and score the answers

To read a retailer's own exports into the standard:

    python3 plumb_engine.py shopping_list.yaml recipes/<recipe>.yaml <folder of exports> <output folder>

## Data

No real retailer data is in this repo, and none will be. Demo data is made up and labelled as such.
Real recipes, exports, eval reports and connection details are git-ignored.
