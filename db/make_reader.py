"""Create the assistant's own database login and save its connection string.

    python3 db/make_reader.py

The login is called plumb_reader. It can read the views, add entries to the audit log, and record answers and verdicts on them.
It cannot read or change any table. A new random password is made each time this runs, and
READER_DATABASE_URL in .env.local is updated to match.
"""
import os, re, secrets, subprocess, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from load import from_env_file, sql_file

HERE = os.path.dirname(os.path.abspath(__file__))
ENV = os.path.join(HERE, "..", ".env.local")


def new_password():
    return secrets.token_urlsafe(24).replace("-", "x").replace("_", "y")   # letters and digits only


def reader_sql(password):
    """Make the login, or give it a new password, and set exactly what it may do."""
    return f"""
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'plumb_reader') then
    create role plumb_reader login;
  end if;
end $$;
alter role plumb_reader with login password '{password}';
revoke all on all tables in schema plumb from plumb_reader;
grant usage on schema plumb to plumb_reader;
do $$ declare v text; begin
  for v in select table_name from information_schema.views where table_schema = 'plumb' loop
    execute format('grant select on plumb.%I to plumb_reader', v);
  end loop;
end $$;
grant execute on function plumb.log_call(text, text, text, text, jsonb, boolean, integer) to plumb_reader;
grant execute on function plumb.log_answer(text, text, text, integer, text, text, jsonb, text[], text[], integer, integer, integer, text, jsonb) to plumb_reader;
grant execute on function plumb.log_need(bigint, text, text, text, text, text, text, boolean, text) to plumb_reader;
grant execute on function plumb.log_told(bigint, text, text, text) to plumb_reader;
grant execute on function plumb.judge_answer(bigint, text, text, text, text, text) to plumb_reader;
"""


def address_for(url, login, password):
    """Same server and database as url, with another user and password."""
    m = re.match(r"(postgres(?:ql)?://)([^:@/]+)(?::[^@]*)?@(.*)$", url)
    if m:
        user = m.group(2)
        name = login + "." + user.split(".", 1)[1] if "." in user else login    # a pooler wants user.project
        return f"{m.group(1)}{name}:{password}@{m.group(3)}"
    return url + ("&" if "?" in url else "?") + f"user={login}&password={password}"    # a local url such as postgresql:///name


def main():
    url = os.environ.get("DATABASE_URL") or from_env_file("DATABASE_URL")
    if not url:
        sys.exit("put DATABASE_URL in .env.local")
    password = new_password()
    sql = "\\set ON_ERROR_STOP on\nset client_min_messages = warning;\n" + sql_file("assistant.sql") + reader_sql(password)
    if subprocess.run(["psql", url, "-q"], input=sql, text=True).returncode != 0:
        sys.exit("the login was not created")
    reader_url = address_for(url, "plumb_reader", password)

    lines = []
    if os.path.exists(ENV):
        lines = [l for l in open(ENV, encoding="utf-8").read().splitlines() if not l.startswith("READER_DATABASE_URL=")]
    lines.append(f"READER_DATABASE_URL={reader_url}")
    with open(ENV, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    print("plumb_reader is ready. READER_DATABASE_URL saved to .env.local")


if __name__ == "__main__":
    main()
