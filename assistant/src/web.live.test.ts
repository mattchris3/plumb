// The whole app as it runs on the web, against a database of its own made for this and thrown away after: made-up data only.
// The Postgres must have no other Plumb database, because logins count for the whole server.
//   PLUMB_TEST_DATABASE=postgresql://admin@localhost:5432/postgres npm test        (a Postgres on this computer, as its owner)
// Without that address these are skipped. Cloudflare, the AI and the store outside are stand-ins.
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { generateKeyPairSync, sign as seal } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";

const ADMIN = process.env.PLUMB_TEST_DATABASE, HERE = dirname(fileURLToPath(import.meta.url)), REPO = join(HERE, "..", "..");
const LOCAL = ADMIN && ["localhost", "127.0.0.1"].includes(new URL(ADMIN).hostname);
const skip = LOCAL ? false : "set PLUMB_TEST_DATABASE to a Postgres on this computer";
const SHOP = "toko contoh", HOST = "shop.example.com", TEAM = "made-up.cloudflareaccess.com", AUD = "a".repeat(64), DB = `plumb_test_${process.pid}`;
const key = generateKeyPairSync("rsa", { modulusLength: 2048 }), thief = generateKeyPairSync("rsa", { modulusLength: 2048 });
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
function pass(email: string, says: object = {}, k = key) {
  const now = Date.now() / 1000, text = `${b64({ alg: "RS256", kid: "one" })}.${b64({ iss: `https://${TEAM}`, aud: [AUD], email, iat: now - 5, exp: now + 900, ...says })}`;
  return `${text}.${seal("RSA-SHA256", Buffer.from(text), k.privateKey).toString("base64url")}`;
}

let dir = "", admin: pg.Pool, url = "", web: ChildProcess | undefined, said = "", port = 0, ai: Server, store: Server;
const LOGINS = ["plumb_reader", "plumb_web", "plumb_loader"];
const logins: Record<string, string> = {}, files = new Map<string, string>();
let aiAsked: { model: string; tools?: { name: string }[] }[] = [], aiDoes: "answer" | "fail" | "drop" | "busy" | "gateway" = "answer", aiWaits = 0;

const listen = (server: Server) => new Promise<number>((ok) => server.listen(0, "127.0.0.1", () => ok((server.address() as AddressInfo).port)));
const python = (args: string[], env: Record<string, string>) => spawnSync("python3", args, { cwd: REPO, env: { PATH: process.env.PATH!, ...env }, encoding: "utf8" });

/** Send a request the way Cloudflare passes one on. */
function go(path: string, { as = "budi@example.com" as string | null, body, raw, headers = {}, method, token }: { as?: string | null; body?: unknown; raw?: Buffer | string; headers?: Record<string, string>; method?: string; token?: string } = {}) {
  const sends = body !== undefined || raw !== undefined;
  return new Promise<{ status: number; text: string; json: any; headers: Record<string, unknown> }>((ok, no) => {
    const req = request({ host: "127.0.0.1", port, path, method: method ?? (sends ? "POST" : "GET"), headers: { host: HOST, ...(as && { "cf-access-jwt-assertion": token ?? pass(as) }),
      ...(sends && { origin: `https://${HOST}`, "sec-fetch-site": "same-origin", "content-type": raw !== undefined ? "application/octet-stream" : "application/json" }), ...headers } }, (res) => {
      let text = ""; res.on("data", (d) => { text += d; }); res.on("end", () => { let json; try { json = JSON.parse(text); } catch { json = null; } ok({ status: res.statusCode!, text, json, headers: res.headers }); });
    });
    req.on("error", no); req.end(raw ?? (body === undefined ? undefined : JSON.stringify(body)));
  });
}
async function start(more: Record<string, string> = {}): Promise<{ up: boolean; said: string }> {
  await stop();
  said = ""; port = await (async () => { const s = createServer(), p = await listen(s); await new Promise((r) => s.close(r)); return p; })();
  web = spawn(process.execPath, ["--import", "tsx", "--import", join(dir, "cloudflare.mjs"), join(HERE, "server.ts")], { cwd: join(HERE, ".."), env: { PATH: process.env.PATH!, HOME: dir, TMPDIR: dir, PORT: String(port),
    PLUMB_WEB: "1", PLUMB_HOST: HOST, PLUMB_SHOP: SHOP, PLUMB_ACCESS_TEAM: TEAM, PLUMB_ACCESS_AUD: AUD, PLUMB_PEOPLE: "budi@example.com=owner:Budi;sari@example.com=staff:Sari;help@example.com=support:Matthew",
    ...logins, DEEPSEEK_API_KEY: "made-up", DEEPSEEK_BASE_URL: `http://127.0.0.1:${(ai.address() as AddressInfo).port}`, PLUMB_COPY: "off", ...more } });
  const process_ = web;
  for (const out of [web.stdout!, web.stderr!]) out.on("data", (d) => { said += d; });
  const up = await new Promise<boolean>((ok) => { const t = setInterval(() => { if (/Plumb is on the web/.test(said)) { clearInterval(t); ok(true); } }, 30); process_.on("exit", () => { clearInterval(t); ok(false); }); });
  return { up, said };
}
async function stop() { if (web && web.exitCode === null && web.signalCode === null) { const gone = new Promise((r) => web!.once("exit", r)); web.kill("SIGTERM"); await gone; } web = undefined; }
const ask = (question: string, as = "budi@example.com", conversation?: string) => go("/api/ask", { as, body: { question, conversation } });
const count = async (sql: string, ...values: unknown[]) => Number((await admin.query(sql, values)).rows[0].n);

before(async () => {
  if (skip) return;
  dir = await mkdtemp(join(tmpdir(), "plumb-live-"));
  await writeFile(join(dir, "cloudflare.mjs"), `const real = fetch; globalThis.fetch = (u, o) => String(u) === "https://${TEAM}/cdn-cgi/access/certs" ? Promise.resolve(new Response(${JSON.stringify(JSON.stringify({ keys: [{ ...key.publicKey.export({ format: "jwk" }), kid: "one" }] }))})) : real(u, o);`);
  ai = createServer((req, res) => {
    let text = ""; req.on("data", (d) => { text += d; }); req.on("end", () => setTimeout(() => {
      const wants = JSON.parse(text); aiAsked.push(wants);
      if (aiDoes === "drop") return void req.socket.destroy();
      if (aiDoes === "gateway") { res.writeHead(504, { "content-type": "application/json" }); return res.end("{}"); }
      if (aiDoes === "busy") { aiDoes = "answer"; res.writeHead(503, { "content-type": "application/json" }); return res.end("{}"); }
      if (aiDoes === "fail") { res.writeHead(400, { "content-type": "application/json" }); return res.end('{"error":{"message":"secret detail"}}'); }
      res.writeHead(200, { "content-type": "application/json" });
      const report = wants.tools?.[0]?.name === "report";
      res.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: wants.model, stop_reason: report ? "tool_use" : "end_turn", usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0 },
        content: report ? [{ type: "tool_use", id: "t", name: "report", input: { verdict: "supported", problems: [] } }] : [{ type: "text", text: "A made-up answer." }] }));
    }, aiWaits));
  });
  store = createServer((req, res) => {
    const at = new URL(req.url!, "http://x"); let text = ""; req.on("data", (d) => { text += d; }); req.on("end", () => {
      if (!/^AWS4-HMAC-SHA256 /.test(req.headers.authorization ?? "")) { res.writeHead(403); return res.end(); }
      const name = decodeURIComponent(at.pathname.replace(/^\/logs\/?/, ""));
      if (req.method === "PUT") { const there = files.has(name) && req.headers["if-none-match"] === "*"; if (!there) files.set(name, text); res.writeHead(there ? 412 : 200); return res.end(); }
      if (!name) { res.writeHead(200); return res.end(`<R>${[...files.keys()].filter((k) => k.startsWith(at.searchParams.get("prefix") ?? "")).map((k) => `<Key>${k}</Key>`).join("")}<IsTruncated>false</IsTruncated></R>`); }
      res.writeHead(files.has(name) ? 200 : 404); res.end(files.get(name));
    });
  });
  await listen(ai); await listen(store);
  const first = new pg.Pool({ connectionString: ADMIN }); await first.query(`create database ${DB}`); await first.end();
  url = Object.assign(new URL(ADMIN!), { pathname: `/${DB}` }).toString();
  assert.equal(python(["db/load.py", SHOP, "demo/made_up"], { DATABASE_URL: url }).status, 0);
  const was = await readFile(join(REPO, ".env.web"), "utf8").catch(() => null);
  const made = python(["db/make_logins.py", SHOP], { DATABASE_URL: url });
  assert.equal(made.status, 0, made.stderr);
  for (const line of (await readFile(join(REPO, ".env.web"), "utf8")).trim().split("\n")) logins[line.slice(0, line.indexOf("="))] = line.slice(line.indexOf("=") + 1);
  if (was === null) await rm(join(REPO, ".env.web")); else await writeFile(join(REPO, ".env.web"), was, { mode: 0o600 });
  admin = new pg.Pool({ connectionString: url });
  await admin.query("analyze");       // a database this new knows nothing about its tables yet, which makes the figures slow
  const s = await start(); assert.ok(s.up, s.said);
});
after(async () => {
  if (skip) return;
  await stop(); ai.close(); store.close(); await admin.end();
  const last = new pg.Pool({ connectionString: ADMIN }); await last.query(`drop database ${DB} with (force)`); for (const n of LOGINS) await last.query(`drop role if exists ${n}`); await last.end();
  await rm(dir, { recursive: true, force: true });
});

test("a stranger gets nothing: no page, no file, no figure, not even the shop's name", { skip }, async () => {
  const bad: [string, Parameters<typeof go>[1]][] = [["no pass", { as: null }], ["a pass of their own making", { token: pass("budi@example.com", {}, thief) }], ["a pass for another shop", { token: pass("budi@example.com", { aud: ["b".repeat(64)] }) }],
    ["a pass that ran out", { token: pass("budi@example.com", { exp: 1 }) }], ["a real pass, but nobody Plumb knows", { as: "thief@example.com" }], ["the pass as a cookie", { as: null, headers: { cookie: `CF_Authorization=${pass("budi@example.com")}` } }],
    ["only says who it is", { as: null, headers: { "cf-access-authenticated-user-email": "budi@example.com" } }]];
  for (const [what, how] of bad) for (const path of ["/", "/app.js", "/api/shop", "/api/data?list=sales", "/api/nothing", "/api/pictures/image?code=1", "/../.env.local"]) {
    const r = await go(path, how);
    assert.ok(r.status === 401 || r.status === 403, `${what} ${path}: ${r.status}`);
    assert.ok(!/toko|contoh|Budi/i.test(r.text), what);
  }
  assert.equal((await go("/api/ask", { as: null, body: { question: "How is stock?" } })).status, 401);
  assert.equal(aiAsked.length, 0);
});

test("the owner and staff get their own view, with the safety headers", { skip }, async () => {
  const boss = await go("/api/shop"), staff = await go("/api/shop", { as: "sari@example.com" }), first = await go("/");
  assert.deepEqual([boss.json.shop, boss.json.role, boss.json.actor, boss.json.web, boss.json.support], [SHOP, "owner", "Budi", true, false]);
  assert.deepEqual([staff.json.role, staff.json.actor], ["staff", "Sari"]);
  assert.equal(first.status, 200);
  assert.match(String(first.headers["content-security-policy"]), /script-src 'self';.*frame-ancestors 'none'/);
  assert.equal((await go("/api/data?list=suppliers", { as: "sari@example.com" })).status, 403);
  assert.equal((await go("/api/visits", { as: "sari@example.com" })).status, 403);
  assert.equal((await go("/api/import/file?name=a.csv", { as: "sari@example.com", raw: "x" })).status, 403);
});

test("many at once are never mixed up", { skip }, async () => {
  const got = await Promise.all(Array.from({ length: 40 }, (_, i) => go("/api/shop", { as: i % 2 ? "sari@example.com" : "budi@example.com" })));
  got.forEach((r, i) => assert.equal(r.json.actor, i % 2 ? "Sari" : "Budi"));
});

test("another site cannot use someone's sign-in, and another name for the server gets nothing", { skip }, async () => {
  for (const headers of [{ origin: "https://thief.example.com" }, { "sec-fetch-site": "cross-site" }, { host: "plumb.fly.dev" }] as Record<string, string>[])
    assert.equal((await go("/api/order", { body: { need: "x" }, headers })).status, 403, JSON.stringify(headers));
  assert.equal((await go("/%2e/api/followup", { headers: { "sec-fetch-site": "cross-site" } })).status, 403);
});

test("every page's figures work with the weaker logins", { skip }, async () => {
  for (const path of ["/api/briefing", "/api/delivery", "/api/delivery?days=21", "/api/order", "/api/followup", "/api/progress", "/api/words", "/api/sessions", "/api/pictures", "/api/data?list=items", "/api/data?list=sales", "/api/data?list=purchases", "/api/item?code=200101", "/api/groups?list=items", "/api/visits", "/api/counts", "/api/learned", "/api/files", "/api/suggestions", "/api/accuracy", "/api/week", "/api/dashboard"]) {
    const r = await go(path);
    assert.ok(r.status === 200 || (r.status === 404 && r.json.error === "No such route."), `${path}: ${r.status} ${r.text.slice(0, 200)}\n${said.slice(-600)}`);
  }
  assert.equal((await go("/api/delivery", { body: { days: 21 } })).status, 200);
  assert.equal((await go("/api/delivery", { body: { back: true } })).status, 200);
  assert.equal((await go("/api/order", { body: { need: "what_to_buy" } })).status, 200);
  assert.equal((await go("/api/order", { body: { need: "what_to_buy", usual: false } })).status, 200);
});

test("a visit by support is written down once, before anything is shown, and the owner sees it", { skip }, async () => {
  await Promise.all([1, 2, 3].map(() => go("/api/shop", { as: "help@example.com" })));
  const { visits } = (await go("/api/visits")).json;
  assert.equal(visits.length, 1);
  assert.equal(visits[0].actor, "Matthew (Plumb support)");
});

test("a conversation, a check and a file belong to the person who started them", { skip }, async () => {
  const mine = (await ask("How is stock doing?")).json;
  assert.equal(mine.text, "A made-up answer.");
  const theirs = (await ask("And now?", "sari@example.com", mine.conversation)).json;
  assert.notEqual(theirs.conversation, mine.conversation);
  assert.equal((await go(`/api/checked?token=${mine.check}`, { as: "sari@example.com" })).status, 404);
  assert.equal((await go(`/api/checked?token=${mine.check}`)).status, 200);
  const { id } = (await go("/api/folder/file?name=a.csv", { raw: "a,b\n1,2\n" })).json;
  assert.equal((await go("/api/folder/sort", { as: "help@example.com", body: { id } })).status, 404);
});

test("an import works with the loader's login, and its files are gone afterwards", { skip }, async () => {
  let id = "";
  for (const name of ["items.csv", "sales.csv", "purchases.csv", "stock.csv", "stock_rollforward.csv"]) {
    const r = await go(`/api/import/file?name=${name}&id=${id}`, { raw: await readFile(join(REPO, "demo/made_up", name)) });
    assert.equal(r.status, 200, r.text); id = r.json.id;
  }
  const waiting = async () => (await readdir(dir)).filter((n) => n.startsWith("plumb-import-")).length;
  assert.equal(await waiting(), 1);
  const check = await go("/api/import/check", { body: { id } }); assert.equal(check.status, 200, check.text);
  const ran = await go("/api/import/run", { body: { id } }); assert.equal(ran.status, 200, ran.text);
  assert.equal(ran.json.same, true);
  assert.equal(await waiting(), 0);
});

test("nothing written in a file is ever run", { skip }, async () => {
  const mark = join(dir, "was-run"), text = await readFile(join(REPO, "demo/made_up/items.csv"), "utf8"), at = text.indexOf("\n");
  for (const nasty of [`x" text); \\! touch ${mark} #"`, `x\\! touch ${mark}`, `x"); drop table plumb.items; --`]) {
    const { id } = (await go("/api/import/file?name=items.csv", { raw: text.split("\n").map((l, i) => l.trim() ? `${l.trimEnd()},${i ? "1" : nasty}` : l).join("\n") })).json;
    await go("/api/import/check", { body: { id } }); await go("/api/import/run", { body: { id } });
    assert.ok(!(await readdir(dir)).includes("was-run"), nasty);
    assert.equal(await count("select count(*) as n from plumb.items"), text.slice(at + 1).trim().split("\n").length);
  }
});

const demo = (name: string) => readFile(join(REPO, "demo/made_up", name), "utf8");
const send = async (name: string, raw: string | Buffer, id = "") => { const r = await go(`/api/import/file?name=${encodeURIComponent(name)}&id=${id}`, { raw }); assert.equal(r.status, 200, r.text); return r.json.id as string; };

test("the same file imported twice at the same moment counts once", { skip }, async () => {
  const sales = await demo("sales.csv"), lines = sales.trim().split("\n").length - 1;
  const [one, two] = [await send("sales.csv", sales), await send("sales.csv", sales)];
  for (const id of [one, two]) assert.equal((await go("/api/import/check", { body: { id } })).status, 200);
  const done = await Promise.all([one, two, two].map((id) => go("/api/import/run", { body: { id } })));
  assert.equal(done.filter((r) => r.status === 200 && r.json.same).length, 2, "one of the same two is told it is already running");
  assert.equal(await count("select count(*) as n from plumb.sales"), lines);
});

test("a number or day no shop can have is refused at the check, with its row", { skip }, async () => {
  const [head, first, ...rest] = (await demo("sales.csv")).split("\n") as [string, string, ...string[]], columns = head.trim().split(",");
  for (const [column, value, what] of [["quantity", "NaN", "number"], ["quantity", "Infinity", "number"], ["amount", "1e30000", "number"], ["quantity", "lots", "number"], ["date", "infinity", "day"], ["date", "9999-01-01", "day"], ["date", "2126-12-05", "day"], ["date", "2026-13-45", "day"], ["date", "2026-02-30", "day"], ["date", "2026-01-05 BC", "day"]] as const) {
    const cells = first.trim().split(","); cells[columns.indexOf(column)] = value;
    const id = await send("sales.csv", [head, cells.join(","), ...rest].join("\n")), r = await go("/api/import/check", { body: { id } });
    assert.deepEqual([r.status, r.json.error], [400, `sales.csv, row 2: "${value}" is not a ${what} Plumb can use.`]);
  }
  assert.equal((await go("/api/briefing")).status, 200);
});

test("a file with quoted headings and the mark Excel puts in front loads like any other", { skip }, async () => {
  const sales = await demo("sales.csv"), at = sales.indexOf("\n");
  const id = await send("sales.csv", `\uFEFF${sales.slice(0, at).trim().split(",").map((c) => `"${c}"`).join(",")}\n${sales.slice(at + 1)}`);
  assert.equal((await go("/api/import/check", { body: { id } })).status, 200);
  const r = await go("/api/import/run", { body: { id } }); assert.equal(r.status, 200, r.text); assert.equal(r.json.same, true);
});

test("headings with spaces and strange periods are refused, and nothing is counted twice", { skip }, async () => {
  const sales = await demo("sales.csv"), [head, ...rows] = sales.trim().split("\n") as [string, ...string[]], lines = rows.length;
  for (const h of [head.trim().split(",").join(", "), head.trim().replace("quantity", " quantity"), `${head.trim()},date`]) {
    const id = await send("sales.csv", [h, ...rows.map((l) => h.endsWith(",date") ? `${l.trim()},x` : l)].join("\n"));
    assert.equal((await go("/api/import/check", { body: { id } })).status, 400, h);
  }
  for (const covers of ["sales,-infinity,infinity", "sales,2026-11-01,2026-10-01", "sales,abc,2026-10-01"]) {
    const id = await send("sales.csv", sales); await send("covers.csv", `section,first,last\n${covers}\n`, id);
    const r = await go("/api/import/check", { body: { id } }); assert.equal(r.status, 400, covers); assert.match(r.json.error, /^covers\.csv, row 2/);
  }
  assert.equal(await count("select count(*) as n from plumb.sales"), lines);
});

test("days with a time zone load, and stopping while files come in leaves none behind", { skip }, async () => {
  const [head, ...rows] = (await demo("sales.csv")).trim().split("\n") as [string, ...string[]], at = head.trim().split(",").indexOf("date");
  const timed = rows.map((l, i) => { const c = l.trim().split(","); c[at] += ["T10:00:00Z", " 9:05", "T08:00:00+07:00"][i % 3]!; return c.join(","); }), id = await send("sales.csv", [head, ...timed].join("\n"));
  const r = await go("/api/import/check", { body: { id } }); assert.equal(r.status, 200, r.text);
  const { id: folder } = (await go("/api/folder/file?name=0.csv", { raw: "a\n" })).json;
  const sending = (async () => { for (let i = 1; ; i++) await go(`/api/folder/file?name=${i}.csv&id=${folder}`, { raw: Buffer.alloc(200_000) }); })().catch(() => {});
  await new Promise((r) => setTimeout(r, 60)); await stop(); await sending;
  assert.deepEqual((await readdir(dir)).filter((n) => n.startsWith("plumb-")), []);
  assert.ok((await start()).up);
});

test("stopping Plumb or running out of time stops the programs and what they started", { skip }, async () => {
  const lock = await admin.connect(), psql = () => count("select count(*) as n from pg_stat_activity where usename = 'plumb_loader'");
  const id = await send("sales.csv", await demo("sales.csv")); await go("/api/import/check", { body: { id } });
  try {
    await lock.query("begin"); await lock.query("lock table plumb.sales in access exclusive mode");
    void go("/api/import/run", { body: { id } }).catch(() => {});
    for (let i = 0; i < 60 && !await psql(); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(await psql()); await stop();
    assert.deepEqual((await readdir(dir)).filter((n) => n.startsWith("plumb-")), []);
    assert.equal(spawnSync("pgrep", ["-f", `${DB}.*-q -A -t`]).status, 1, "no psql is left");
  } finally { await lock.query("rollback"); lock.release(); }
  assert.ok((await start()).up);
});

test("an Excel list still gives pictures their items", { skip }, async () => {
  const { id } = (await go("/api/pictures/file?name=picture_pack.zip", { raw: await readFile(join(REPO, "demo/made_up/picture_pack.zip")) })).json;
  const r = await go("/api/pictures/check", { body: { id } }); assert.equal(r.status, 200, r.text);
  assert.ok(!/This list could not be opened/.test(r.text)); assert.match(r.text, /trims with pictures\.xlsx","what":"3 pictures pasted in rows/);
});

test("a small Excel file that counts as billions of cells is read at once, or refused at once", { skip }, async () => {
  const made = python(["-c", `import openpyxl
for name, far in (("far", 1), ("empty", None)):
    b = openpyxl.Workbook(); w = b.active; w["A1"] = "a"; w["B2"] = 1; c = w["XFD1048576"]; c.value = far
    c.font = openpyxl.styles.Font(bold=True); b.save("${dir}/" + name + ".xlsx")
b = openpyxl.Workbook(); b.active["A1"] = "a"; b.active["B2"] = 1; b.active.merge_cells("A1:B1"); b.save("${dir}/m.xlsx")
import zipfile
with zipfile.ZipFile("${dir}/m.xlsx") as z, zipfile.ZipFile("${dir}/merged.xlsx", "w") as to:
    for n in z.namelist(): to.writestr(n, z.read(n).replace(b"A1:B1", b"A1:XFD1048576"))`], {});
  assert.equal(made.status, 0, made.stderr);
  for (const name of ["far.xlsx", "empty.xlsx", "merged.xlsx"]) {
    const began = Date.now(), { id } = (await go(`/api/folder/file?name=${name}`, { raw: await readFile(join(dir, name)) })).json, r = await go("/api/folder/sort", { body: { id } });
    assert.equal(r.status, 200, r.text); assert.ok(Date.now() - began < 10_000);
  }
});

test("a very long name and a sign the database cannot keep do no harm", { skip }, async () => {
  assert.equal((await go(`/api/folder/file?name=${encodeURIComponent("報".repeat(140))}.csv`, { raw: "a,b\n" })).status, 200);
  const before_ = await count("select count(*) as n from plumb.answers"); assert.equal((await ask("How is \0 stock?")).status, 200);
  for (let i = 0; i < 50 && await count("select count(*) as n from plumb.answers") === before_; i++) await new Promise((r) => setTimeout(r, 40));
  assert.equal(await count("select count(*) as n from plumb.answers"), before_ + 1);
  assert.equal((await go("/api/data?list=items&q=%00oak")).status, 200);
  const two = await Promise.all(["1", "2"].map((n) => go(`/api/folder/file?name=${"x".repeat(240)}${n}.csv`, { raw: "a\n" }))); assert.notEqual(two[0]!.json.name, two[1]!.json.name);
  assert.equal((await go(`/api/folder/file?name=${"d/".repeat(3000)}a.csv`, { raw: "a\n" })).status, 400);
});

test("a database connection that drops at work does not stop Plumb", { skip }, async () => {
  const lock = await admin.connect();
  try {
    await lock.query("begin"); await lock.query("select 1 from plumb.shops for update");
    const stuck = go("/api/delivery", { body: { days: 25 } });
    await new Promise((r) => setTimeout(r, 300));
    assert.ok((await admin.query("select pg_terminate_backend(pid) from pg_stat_activity where usename = 'plumb_web' and wait_event_type = 'Lock'")).rowCount! > 0);
    assert.notEqual((await stuck).status, 200);
  } finally { await lock.query("rollback"); lock.release(); }
  assert.equal((await go("/api/shop")).status, 200);
});

test("a file that arrives after its folder was used is refused and not kept", { skip }, async () => {
  const { id } = (await go("/api/folder/file?name=items.csv", { raw: await readFile(join(REPO, "demo/made_up/items.csv")) })).json;
  let end = () => {};
  const late = new Promise<number>((ok, no) => {
    const req = request({ host: "127.0.0.1", port, path: `/api/folder/file?name=late.csv&id=${id}`, method: "POST", headers: { host: HOST, origin: `https://${HOST}`, "cf-access-jwt-assertion": pass("budi@example.com"), "content-type": "application/octet-stream" } }, (res) => { res.resume(); ok(res.statusCode!); });
    req.on("error", no); req.write("a,b\n"); end = () => req.end("1,2\n");
  });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await go("/api/folder/sort", { body: { id } })).status, 200);
  assert.equal((await go("/api/folder/use", { body: { id } })).status, 200);
  const folders = async () => (await readdir(dir)).filter((n) => n.startsWith("plumb-folder-")).length, had = await folders();
  end(); assert.equal(await late, 404); assert.equal(await folders(), had);
});

test("staff cannot judge the owner's answer", { skip }, async () => {
  const { check } = (await ask("Whose answer is this?")).json;
  let id = 0; for (let i = 0; i < 50 && !id; i++) { id = (await go(`/api/checked?token=${check}`)).json.id ?? 0; await new Promise((r) => setTimeout(r, 40)); }
  assert.equal((await go("/api/judge", { body: { id, verdict: "right" } })).status, 200);
  assert.equal((await go("/api/judge", { as: "sari@example.com", body: { id, verdict: "wrong" } })).status, 404);
  assert.equal((await admin.query("select verdict from plumb.answers where id = $1", [id])).rows[0].verdict, "right");
});

test("a file that cannot be read says so without naming folders of the server", { skip }, async () => {
  const { id } = (await go("/api/import/file?name=sales.csv", { raw: "nonsense" })).json;
  const checked = await go("/api/import/check", { body: { id } }), ran = checked.status === 200 ? await go("/api/import/run", { body: { id } }) : checked;
  assert.ok(!/\/(tmp|home|root|usr|var)\//.test(checked.text + ran.text), checked.text + ran.text);
});

test("files that were sent and left are gone when Plumb stops, also after it was cut off", { skip }, async () => {
  await go("/api/import/file?name=items.csv", { raw: "x" }); await go("/api/folder/file?name=a.csv", { raw: "x" });
  const left = async () => (await readdir(dir)).filter((n) => /^(plumb-|tmp)/.test(n)).length;
  assert.ok(await left() >= 2);
  await stop(); assert.equal(await left(), 0);
  await start(); await go("/api/folder/file?name=a.csv", { raw: "x" });
  const gone = new Promise((r) => web!.once("exit", r)); web!.kill("SIGKILL"); await gone;
  assert.equal(await left(), 1);
  assert.ok((await start()).up); await new Promise((r) => setTimeout(r, 200)); assert.equal(await left(), 0);
});

test("the logins cannot do more than they should, and see one shop only", { skip }, async () => {
  await admin.query("insert into plumb.shops (shop) values ('toko lain')");
  await admin.query("insert into plumb.items (shop, item_code, item_name, item_kind) values ('toko lain', 'X1', 'Secret item', 'stock')");
  try {
    const as = (name: string) => new pg.Pool({ connectionString: logins[name], max: 1 });
    const page = as("PLUMB_WEB_DATABASE_URL"), loader = as("PLUMB_LOADER_DATABASE_URL"), reader = as("READER_DATABASE_URL");
    const no = async (pool: pg.Pool, sql: string) => assert.rejects(pool.query(sql), (e: { code?: string }) => e.code === "42501", sql);
    for (const sql of ["update plumb.audit_log set actor = 'x'", "delete from plumb.audit_log", "truncate plumb.audit_log", "insert into plumb.audit_log (shop, actor, role, tool, input, allowed, prev_hash, hash) values ('a','b','c','d','{}',true,'x','y')", "drop table plumb.items", "create table plumb.x (a int)",
      "update plumb.answers set answer = 'x'", "update plumb.sales set quantity = 1", "delete from plumb.answers", "delete from plumb.ai_use", "update plumb.ai_use set dollars = 0", "insert into plumb.stock (shop, item) values ('toko contoh', 'x')", "delete from plumb.log_copies",
      "alter table plumb.shops disable row level security", "create role boss", "set role admin"]) await no(page, sql);
    for (const sql of ["select * from plumb.answers", "select * from plumb.audit_log", "delete from plumb.learned", "update plumb.shops set delivery_days = 1", "select plumb.log_call('a','b','c','d','{}',true,1)", "create table plumb.x (a int)", "insert into plumb.shops (shop) values ('nieuw')",
      "insert into plumb.items (shop, item_code, item_name, item_kind) values ('toko lain', 'X2', 'y', 'stock')"]) await no(loader, sql);
    for (const sql of ["select * from plumb.items", "select plumb.ai_question('a','b',1)", "delete from plumb.sales"]) await no(reader, sql);
    for (const pool of [page, loader]) {
      assert.equal((await pool.query("select 1 from plumb.items where shop = 'toko lain'")).rowCount, 0);
      assert.ok((await pool.query("select 1 from plumb.items")).rowCount! > 0);
    }
    assert.equal((await loader.query("delete from plumb.items where shop = 'toko lain'")).rowCount, 0);
    await Promise.all([page, loader, reader].map((p) => p.end()));
    const twice = await start(); assert.equal(twice.up, false); assert.match(twice.said, /holds another shop/);
    assert.notEqual(python(["db/make_logins.py", SHOP], { DATABASE_URL: url }).status, 0);
    // Another Plumb database on the same Postgres server would share its logins with this one.
    await admin.query(`create database ${DB}_two`);
    try {
      const second = python(["db/make_logins.py", "toko dua"], { DATABASE_URL: url.replace(DB, `${DB}_two`) });
      assert.notEqual(second.status, 0); assert.match(second.stderr, /needs a server of its own/);
    } finally { await admin.query(`drop database ${DB}_two with (force)`); }
  } finally {
    await admin.query("delete from plumb.items where shop = 'toko lain'"); await admin.query("delete from plumb.shops where shop = 'toko lain'");
  }
  for (const [a, b] of [["PLUMB_WEB_DATABASE_URL", "PLUMB_LOADER_DATABASE_URL"], ["PLUMB_WEB_DATABASE_URL", "READER_DATABASE_URL"]] as const) {
    const mixed = await start({ [a]: logins[b]!, [b]: logins[a]! }); assert.equal(mixed.up, false); assert.match(mixed.said, /are mixed up/);
  }
  const strong = await start({ PLUMB_WEB_DATABASE_URL: url }); assert.equal(strong.up, false); assert.match(strong.said, /can do more than/);
});

test("question 101 is refused, also when they all come at once, and the count survives a restart", { skip }, async () => {
  await admin.query("delete from plumb.ai_use"); aiAsked = [];
  assert.ok((await start({ PLUMB_AI_DOLLARS_A_MONTH: "1000" })).up);
  await admin.query("insert into plumb.ai_use (shop, actor, what) select $1, 'Budi', 'question' from generate_series(1, 90)", [SHOP]);
  const got = await Promise.all(Array.from({ length: 25 }, (_, i) => ask("How many?", i % 2 ? "sari@example.com" : "budi@example.com")));
  assert.equal(got.filter((r) => r.status === 200).length, 10);
  const no = got.find((r) => r.status !== 200)!;
  assert.deepEqual([no.status, no.json.error], [429, "Plumb has answered all 100 questions for today. You can ask again tomorrow. Your lists and suggestions still work."]);
  assert.ok((await start({ PLUMB_AI_DOLLARS_A_MONTH: "1000" })).up);
  const before_ = aiAsked.length; assert.equal((await ask("One more?")).status, 429); assert.equal(aiAsked.length, before_);
  assert.equal((await go("/api/briefing")).status, 200);
  await admin.query("update plumb.ai_use set at = at - interval '1 day'"); assert.equal((await ask("The next day?")).status, 200);
});

test("two at the very same moment are counted one after the other", { skip }, async () => {
  for (const [sql, no] of [["select plumb.ai_question('two', 'x', 1) as got", false], ["select plumb.ai_reserve('two', 'x', 1, 1.5) as got", null]] as const) {
    const [one, two] = [await admin.connect(), await admin.connect()];
    try {
      await one.query("begin"); assert.ok((await one.query(sql)).rows[0].got);
      const second = two.query(sql); await new Promise((r) => setTimeout(r, 100));
      await one.query("commit"); assert.equal((await second).rows[0].got, no);
    } finally { one.release(); two.release(); }
  }
});

test("the month's money is never passed, a failed call costs nothing, and an answer already given is still saved", { skip }, async () => {
  assert.ok((await start({ PLUMB_AI_DOLLARS_A_MONTH: "0.30" })).up);
  await admin.query("delete from plumb.ai_use");
  aiDoes = "fail"; const failed = await ask("Will this fail?"); aiDoes = "answer";
  assert.equal(failed.status, 500); assert.ok(!/secret detail/.test(failed.text));
  assert.equal(await count("select coalesce(sum(dollars), 0) as n from plumb.ai_use"), 0);
  aiDoes = "busy"; assert.equal((await ask("Try again by yourself?")).status, 200);
  await new Promise((r) => setTimeout(r, 300)); await admin.query("delete from plumb.ai_use");
  // The line drops after the question arrived: that may be billed, so it stays counted, and it is not asked again uncounted.
  aiAsked = []; aiDoes = "drop"; assert.equal((await ask("Will the line drop?")).status, 500); aiDoes = "answer";
  assert.equal(aiAsked.length, 1); assert.ok(await count("select sum(dollars) as n from plumb.ai_use") > 0.05);
  await admin.query("delete from plumb.ai_use");
  // Something in between gave up waiting: the answer may have been made.
  aiAsked = []; aiDoes = "gateway"; assert.equal((await ask("Will it take too long?")).status, 500); aiDoes = "answer";
  assert.equal(aiAsked.length, 1); assert.ok(await count("select sum(dollars) as n from plumb.ai_use") > 0.05);
  await admin.query("delete from plumb.ai_use");
  aiWaits = 200; const got = await Promise.all(Array.from({ length: 8 }, () => ask("How many?"))); aiWaits = 0;
  const yes = got.filter((r) => r.status === 200).length;
  assert.ok(yes >= 1 && yes < 8, String(yes));
  assert.match(got.find((r) => r.status === 429)!.json.error, /^Plumb has used all of this month's AI answers/);
  await new Promise((r) => setTimeout(r, 500));
  const spent = await count("select sum(dollars) as n from plumb.ai_use"); assert.ok(spent > 0 && spent <= 0.3, String(spent));
  await admin.query("insert into plumb.ai_use (shop, actor, what, dollars) values ($1, 'x', 'call', 0.30 - $2::numeric - 0.12)", [SHOP, spent]);
  const answers = await count("select count(*) as n from plumb.answers"), last = await ask("The last one?");
  assert.equal(last.status, 200, last.text);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(await count("select count(*) as n from plumb.answers"), answers + 1);
});

test("the log is copied out, and a change made to the log afterwards is found", { skip }, async () => {
  files.clear();
  const copies = { PLUMB_COPY: "", PLUMB_COPY_URL: `http://127.0.0.1:${(store.address() as AddressInfo).port}/logs`, PLUMB_COPY_KEY: "k", PLUMB_COPY_SECRET: "s" };
  assert.ok((await start(copies)).up);
  for (let i = 0; i < 50 && !/lines of the log were copied/.test(said); i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual([...files.keys()], ["audit/toko-contoh/000000000001.jsonl"]);
  const check = () => { return new Promise<{ code: number; out: string }>((ok) => { const c = spawn(process.execPath, ["--import", "tsx", join(HERE, "logcopy.ts")], { env: { PATH: process.env.PATH!, ...copies, PLUMB_SHOP: SHOP, DATABASE_URL: url } }); let out = ""; for (const o of [c.stdout, c.stderr]) o.on("data", (d) => { out += d; }); c.on("exit", (code) => ok({ code: code!, out })); }); };
  await admin.query("select plumb.log_call('a typing mistake', 'x', 'owner', 'x', '{}'::jsonb, true, 1)");
  await go("/api/shop");
  const fine = await check(); assert.equal(fine.code, 0, fine.out); assert.match(fine.out, /^OK: \d+ lines in 1 copies/);
  // Someone with the whole database changes a line and works out every hash after it again, so the log itself looks whole.
  await admin.query("update plumb.audit_log set actor = 'nobody' where id = 3");
  await admin.query(`do $$ declare r record; p text := 'start'; begin for r in select * from plumb.audit_log order by id loop
    update plumb.audit_log set prev_hash = p, hash = encode(sha256(convert_to(plumb.audit_text(p, r.at, r.shop, r.actor, r.role, r.tool, r.input, r.allowed, r.row_count), 'UTF8')), 'hex') where id = r.id returning hash into p; end loop; end $$`);
  assert.equal((await admin.query("select * from plumb.verify_audit_log()")).rowCount, 0, "the log itself does not notice");
  const found = await check(); assert.equal(found.code, 1); assert.match(found.out, /from line 3 on, the log no longer says what was copied/);
  // A copy that is there already is never written over.
  const was = [...files.values()][0]; await admin.query("delete from plumb.log_copies"); await start(copies);
  for (let i = 0; i < 50 && !/NOT copied/.test(said); i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(said, /does not match the log/); assert.equal([...files.values()][0], was);
});
