import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, utimes, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Held, removeLeftovers } from "./held.js";
import { costOf, readLimits } from "./limits.js";
import { readStore, sign } from "./store.js";
import { fromOwnPage, readWeb, withoutSecrets } from "./web.js";

const CERT = fileURLToPath(import.meta.url), ENDS = `sslmode=verify-full&sslrootcert=${CERT}`;      // any file that is there will do
const good = () => ({ PLUMB_WEB: "1", PLUMB_HOST: "shop.example.com", PLUMB_SHOP: "toko contoh", PLUMB_ACCESS_TEAM: "made-up.cloudflareaccess.com", PLUMB_ACCESS_AUD: "a".repeat(64),
  PLUMB_PEOPLE: "budi@example.com=owner:Budi", PLUMB_WEB_DATABASE_URL: `postgresql://plumb_web:x@db.example.com/p?${ENDS}`, READER_DATABASE_URL: `postgresql://plumb_reader:x@db.example.com/p?${ENDS}`,
  PLUMB_LOADER_DATABASE_URL: `postgresql://plumb_loader:x@db.example.com/p?${ENDS}`, PLUMB_COPY: "off", DEEPSEEK_API_KEY: "made-up" }) as Record<string, string | undefined>;

test("without PLUMB_WEB it is the app on your own computer", () => assert.equal(readWeb({}), null));

test("on the web it starts with everything set, and the limits are 100 questions and 10 dollars", () => {
  const env = good(), web = readWeb(env)!;
  assert.deepEqual(web.limits, { questions: 100, dollars: 10 });
  assert.equal(env.PLUMB_WEB_DATABASE_URL, undefined);
  assert.equal(env.PLUMB_LOADER_DATABASE_URL, undefined);
});

test("on the web it does not start when one setting is missing or wrong", () => {
  for (const name of Object.keys(good()).filter((n) => n !== "PLUMB_WEB")) assert.throws(() => readWeb({ ...good(), [name]: undefined }), /./, `without ${name}`);
  const wrong: Record<string, string>[] = [{ PLUMB_WEB: "yes" }, { DATABASE_URL: "postgresql://admin@x/p" }, { PLUMB_HOST: "https://shop.example.com" }, { PLUMB_ACCESS_TEAM: "thief.example.com" }, { PLUMB_ACCESS_AUD: "short" },
    { PLUMB_WEB_DATABASE_URL: "postgresql://plumb_web:x@db.example.com/p" }, { READER_DATABASE_URL: `postgresql://plumb_reader:x@db.example.com/p?sslmode=require&sslrootcert=${CERT}` },
    { READER_DATABASE_URL: "postgresql://plumb_reader:x@db.example.com/p?sslmode=verify-full" }, { READER_DATABASE_URL: "postgresql://plumb_reader:x@db.example.com/p?sslmode=verify-full&sslrootcert=/not/there.crt" },
    { PLUMB_LOADER_DATABASE_URL: good().PLUMB_WEB_DATABASE_URL! }, { PLUMB_AI_QUESTIONS_A_DAY: "lots" }, { PLUMB_AI_DOLLARS_A_MONTH: "-1" }, { PORT: "0" }];
  for (const w of wrong) assert.throws(() => readWeb({ ...good(), ...w }), /./, JSON.stringify(w));
});

test("only Plumb's own page may change things", () => {
  const from = (method: string, headers: Record<string, string>, api = true) => fromOwnPage({ method, headers }, "shop.example.com", api);
  assert.ok(from("POST", { origin: "https://shop.example.com", "sec-fetch-site": "same-origin" }));
  assert.ok(from("GET", {}) && from("GET", { "sec-fetch-site": "cross-site" }, false));      // a link in a mail to the first page
  for (const h of [{}, { origin: "https://thief.example.com" }, { origin: "null" }, { origin: "http://shop.example.com" }, { origin: "https://shop.example.com", "sec-fetch-site": "same-site" }] as Record<string, string>[]) assert.ok(!from("POST", h), JSON.stringify(h));
  assert.ok(!from("GET", { "sec-fetch-site": "cross-site" }));
});

test("the programs that read files get no password or key", () => {
  const left = withoutSecrets({ PATH: "/bin", HOME: "/h", LANG: "C", READER_DATABASE_URL: "x", DATABASE_URL: "x", DEEPSEEK_API_KEY: "x", PLUMB_COPY_SECRET: "x", PGPASSWORD: "x", GITHUB_TOKEN: "x", PLUMB_PEOPLE: "x" });
  assert.deepEqual(Object.keys(left).sort(), ["HOME", "LANG", "PATH"]);
});

test("limits: usual ones, your own ones, and none that cannot be read", () => {
  assert.deepEqual(readLimits({ PLUMB_AI_QUESTIONS_A_DAY: "0", PLUMB_AI_DOLLARS_A_MONTH: "2.50" }, { questions: 1, dollars: 1 }), { questions: 0, dollars: 2.5 });
  assert.equal(costOf({ input_tokens: 1e6, output_tokens: 1e6, cache_read_input_tokens: 1e6 }).toFixed(3), "5.324");
});

const folder = async () => mkdtemp(join(tmpdir(), "held-test-"));
test("files go when used, when pushed out and when left alone for an hour, and only their sender gets them", async () => {
  let who = "Budi", now = 0;
  const held = new Held<{ dir: string }>(2, () => who, () => now), dirs = [await folder(), await folder(), await folder()] as [string, string, string];
  await held.put("a", { dir: dirs[0] });
  who = "Sari"; assert.equal(held.get("a"), undefined); await held.done("a"); assert.ok(existsSync(dirs[0]));
  who = "Budi"; now = 1; await held.put("b", { dir: dirs[1] });
  now = 2; held.get("a"); await held.put("c", { dir: dirs[2] });
  assert.ok(existsSync(dirs[0]) && !existsSync(dirs[1]), "the one longest untouched is pushed out");
  await held.done("c"); assert.ok(!existsSync(dirs[2]));
  now = 54 * 60_000; await held.sweep(); assert.ok(existsSync(dirs[0]));
  now = 56 * 60_000; await held.sweep(); assert.ok(!existsSync(dirs[0]));
});

test("folders left by a stopped Plumb are removed, and nothing else", async () => {
  const at = await folder();
  for (const n of ["plumb-import-old", "plumb-folder-old", "plumb-pictures-old", "plumb-import-new", "someone-else"]) { await mkdir(join(at, n)); await writeFile(join(at, n, "x"), "x"); if (n !== "plumb-import-new") await utimes(join(at, n), 1, 1); }
  assert.equal(await removeLeftovers(at, 3_600_000), 3);
  assert.deepEqual((await readdir(at)).sort(), ["plumb-import-new", "someone-else"]);
  assert.equal(await removeLeftovers(at, 0, [join(at, "plumb-import-new")]), 0, "never one that is in use");
});

test("requests to the store are signed the way Amazon's own library does it", () => {
  const store = readStore({ PLUMB_COPY_URL: "https://acc.r2.cloudflarestorage.com/logs", PLUMB_COPY_KEY: "AKIDEXAMPLE", PLUMB_COPY_SECRET: "made-up-secret" })!, at = new Date("2026-12-31T10:20:30Z");
  assert.equal(sign(store, "PUT", new URL(`${store.url}/audit/toko-contoh/000000000001.jsonl`), "hello\n", { "if-none-match": "*", "content-type": "application/x-ndjson" }, at).authorization, PUT);
  assert.equal(sign(store, "GET", new URL(`${store.url}?list-type=2&prefix=audit%2Ftoko-contoh%2F`), "", {}, at).authorization, LIST);
  for (const bad of [{}, { PLUMB_COPY_URL: "http://x.example.com/b", PLUMB_COPY_KEY: "a", PLUMB_COPY_SECRET: "b" }, { PLUMB_COPY_URL: "https://x.example.com", PLUMB_COPY_KEY: "a", PLUMB_COPY_SECRET: "b" }]) assert.throws(() => readStore(bad));
});

// Made with botocore, so this is not our own word for it.
const PUT = "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261231/auto/s3/aws4_request, SignedHeaders=content-type;host;if-none-match;x-amz-content-sha256;x-amz-date, Signature=281da060a3f5cac7566862e5f244d4e871a27ba13c44a98f08c5b7db55af8c7f";
const LIST = "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261231/auto/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=4e2cf36f6b3b8a6932aaec46b638be11eddc5fe1c8c8ef1bbde082550e1a1232";
