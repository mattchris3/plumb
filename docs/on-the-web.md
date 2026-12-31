# Plumb on the web

On your own computer nothing changes: `npm run web` answers only that computer. With `PLUMB_WEB=1` the same app runs on a server for one shop. It does not start when a setting is missing or looks wrong.

**Who gets in.** Cloudflare Access sends a code to the person's email and passes each request on with a signed pass. Plumb checks that pass itself on every request, also for the first page: the signature, which app it was made for, until when it holds, and whether the email is on the shop's list. People are `owner`, `staff` or `support`. Support sees what the owner sees, and every visit is written in the audit log and shown to the owner under Setup.

**One shop, one database.** Each shop has its own copy of Plumb and its own database, on a Postgres server without any other Plumb database (such as its own Supabase project), because a login counts for the whole server. `db/make_logins.py` makes three logins for it, none of which can change tables, the audit log or another shop's lines. The owner's own `DATABASE_URL` never goes to the server, and Plumb refuses to start if it is there.

**A limit on the AI.** 100 questions a day and 10 dollars a month for a shop. Each call first sets aside the most it can cost, so the limit holds with many questions at once.

**Uploaded files** go when an import is done, when Plumb stops, and within the hour when nobody uses them.

**A copy of the log.** Every hour the new lines of the audit log go to an S3 store with a lock on it. `npm run logcheck` compares the copies with the log, and finds a change even when someone rewrote the whole log. What it cannot see: a change made to a line before it was copied, so in the last hour, by someone with the full database login. The web logins cannot change or remove a line, but they can add one.

## Settings

| Setting | What it is |
| --- | --- |
| `PLUMB_WEB` | `1` |
| `PLUMB_HOST` | the web address, without `https://` |
| `PLUMB_SHOP` | the shop's name, as it was loaded |
| `PLUMB_ACCESS_TEAM`, `PLUMB_ACCESS_AUD` | the team address and the AUD tag of the Cloudflare Access application |
| `PLUMB_PEOPLE` | `email=owner:Name;email=staff:Name;email=support:Name` |
| `READER_DATABASE_URL`, `PLUMB_WEB_DATABASE_URL`, `PLUMB_LOADER_DATABASE_URL` | from `.env.web`, made by `db/make_logins.py`; each ends in `sslmode=verify-full&sslrootcert=/full/path/ca.crt`, with the path of the certificate on the server |
| `DEEPSEEK_API_KEY` | the AI key |
| `PLUMB_COPY_URL`, `PLUMB_COPY_KEY`, `PLUMB_COPY_SECRET` | where the log is copied to, or `PLUMB_COPY=off` |
| `PLUMB_AI_QUESTIONS_A_DAY`, `PLUMB_AI_DOLLARS_A_MONTH` | only to change the limits |

After a change to the files in `db/`, run `db/make_logins.py` again: it brings the database up to date and makes new passwords.

## Tests

`npm test` runs everything that needs no database, once `READER_DATABASE_URL` is set (in `.env.local`). With `PLUMB_TEST_DATABASE=postgresql://you@localhost:5432/postgres` it also starts the whole app against a throwaway database with made-up data. Use a Postgres that has no other Plumb database.
