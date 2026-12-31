"""Make the three database logins of a Plumb that runs on the web, for one shop.

    DATABASE_URL=<the shop's own database, as its owner> python3 db/make_logins.py <shop name>

plumb_reader   answers questions: it reads the views and nothing else
plumb_web      runs the pages: it reads, and writes only what a person does there. It cannot make or drop anything,
               and it can add to the audit log but not change it
plumb_loader   loads an import: the shop's data, nothing that was said, asked or logged
The last two only see and write the lines of this one shop. The database must hold no other shop,
and the Postgres server no other Plumb database: a login counts for the whole server.

New passwords are made each time. The addresses are saved in .env.web, which git ignores. They go into the settings of
the server, and the file can be deleted after that. The owner's own DATABASE_URL never goes to the server.
"""
import os, subprocess, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from load import sql_file
from make_reader import address_for, new_password, reader_sql

FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".env.web")

WEB = {   # table: what plumb_web may do there besides reading
    "shops": "update (delivery_days, running_out_days)", "answers": "update (conversation)", "sessions": "insert, delete", "usual_order": "insert, delete",
    "shop_notes": "insert, update (ended_at, ended_by)", "followups": "insert, update (did, at)", "suggestions": "update (status, decided_by, decided_at)",
    "sales": "delete", "purchases": "delete", "learned": "insert", "needs": "", "items": "", "stock": "", "stock_rollforward": "", "loads": "", "file_loads": "", "audit_log": "",
}
LOADER = {
    "shops": "select, insert", "items": "select, insert, update, delete", "sales": "select, insert, delete", "purchases": "select, insert, delete",
    "stock": "select, insert, delete", "stock_rollforward": "select, insert, delete", "loads": "insert", "file_loads": "insert", "learned": "insert",
}
FUNCTIONS = ("log_call(text, text, text, text, jsonb, boolean, integer)", "forget_old_words()", "ai_question(text, text, integer)",
             "ai_reserve(text, text, numeric, numeric)", "ai_settle(bigint, text, numeric)")


def login(name, password, shop):
    """The login itself, starting from nothing: rights and rules it had before are taken away first."""
    return f"""
do $$ declare r record; begin
  if not exists (select 1 from pg_roles where rolname = '{name}') then create role {name} login; end if;
  for r in select tablename, policyname from pg_policies where schemaname = 'plumb' and policyname like '{name}%' loop
    execute format('drop policy %I on plumb.%I', r.policyname, r.tablename);
  end loop;
end $$;
alter role {name} with login password '{password}';
revoke all on all tables in schema plumb from {name};
revoke all on all functions in schema plumb from {name};
revoke all on schema plumb from {name};
grant usage on schema plumb to {name};
"""


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    shop, url = sys.argv[1], os.environ.get("DATABASE_URL")
    if not url:
        sys.exit("Give the address of the shop's own database as DATABASE_URL. It is not read from .env.local, so the logins of your own computer are never changed by mistake.")
    quoted = shop.replace("'", "''")
    sql = "\\set ON_ERROR_STOP on\nset client_min_messages = warning;\n" + "".join(sql_file(f) for f in ("schema.sql", "assistant.sql", "web.sql", "views.sql"))
    sql += f"""begin;
do $$ begin
  if exists (select 1 from plumb.shops where shop <> '{quoted}') then raise exception 'This database holds another shop. Each shop on the web has a database of its own.'; end if;
  if exists (select 1 from pg_roles where rolname in ('plumb_reader', 'plumb_web', 'plumb_loader') and not has_schema_privilege(oid, 'plumb', 'usage')) then
    raise exception 'This Postgres server already has logins of another Plumb database. A login counts for the whole server, so each shop on the web needs a server of its own, such as its own Supabase project.';
  end if;
end $$;
"""
    passwords = {name: new_password() for name in ("plumb_reader", "plumb_web", "plumb_loader")}
    sql += reader_sql(passwords["plumb_reader"]) + login("plumb_web", passwords["plumb_web"], quoted) + login("plumb_loader", passwords["plumb_loader"], quoted)
    sql += "grant select on all tables in schema plumb to plumb_web;\ngrant insert on plumb.log_copies to plumb_web;\n"
    sql += "create policy plumb_web_copies on plumb.log_copies to plumb_web using (true) with check (true);\n"
    for name, tables in (("plumb_web", WEB), ("plumb_loader", LOADER)):
        for table, rights in tables.items():
            if rights:
                sql += f"grant {rights} on plumb.{table} to {name};\n"
            sql += f"create policy {name}_shop on plumb.{table} to {name} using (shop = '{quoted}') with check (shop = '{quoted}');\n"
    sql += "".join(f"grant execute on function plumb.{f} to plumb_web;\n" for f in FUNCTIONS) + "commit;\n"
    if subprocess.run(["psql", url, "-q"], input=sql, text=True, stdout=subprocess.DEVNULL).returncode != 0:
        sys.exit("The logins were not made.")
    keys = {"plumb_reader": "READER_DATABASE_URL", "plumb_web": "PLUMB_WEB_DATABASE_URL", "plumb_loader": "PLUMB_LOADER_DATABASE_URL"}
    if os.path.exists(FILE):
        os.unlink(FILE)
    with os.fdopen(os.open(FILE, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as f:      # readable by you alone
        f.write("".join(f"{keys[name]}={address_for(url, name, password)}\n" for name, password in passwords.items()))
    print(f"Three logins are ready for {shop}. Their addresses are in .env.web.")


if __name__ == "__main__":
    main()
