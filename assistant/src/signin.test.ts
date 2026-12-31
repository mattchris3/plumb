import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, sign as seal } from "node:crypto";
import { test } from "node:test";
import { passReader, readPeople } from "./signin.js";

const TEAM = "made-up.cloudflareaccess.com", AUD = "a".repeat(64), NOW = 1_800_000_000_000;
const pair = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const real = pair(), other = pair();
const jwk = (k: ReturnType<typeof pair>, kid: string) => ({ ...k.publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" });
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const good = { iss: `https://${TEAM}`, aud: [AUD], email: "Budi@Example.com", iat: NOW / 1000 - 10, nbf: NOW / 1000 - 10, exp: NOW / 1000 + 600, type: "app" };
function pass(says: object = {}, key = real, head: object = { alg: "RS256", kid: "one", typ: "JWT" }) {
  const text = `${b64(head)}.${b64({ ...good, ...says })}`;
  return `${text}.${seal("RSA-SHA256", Buffer.from(text), key.privateKey).toString("base64url")}`;
}
function door(keys: object[] = [jwk(real, "one")]) {
  const state = { keys, now: NOW, asked: 0, down: false };
  const read = passReader(TEAM, AUD, () => state.now, async (url) => {
    assert.equal(url, `https://${TEAM}/cdn-cgi/access/certs`);
    state.asked++;
    if (state.down) throw new Error("down");
    return { ok: true, json: async () => ({ keys: state.keys }) };
  });
  return { read, state };
}

test("a good pass gives the email, in small letters", async () => assert.equal(await door().read(pass()), "budi@example.com"));

test("anything wrong about a pass gives nobody", async () => {
  const { read } = door();
  const swapped = pass().split("."), nobody: [string, unknown][] = [
    ["no pass", undefined], ["empty", ""], ["not a pass", "abc"], ["two at once", [pass(), pass()]], ["huge", "a".repeat(9000)],
    ["someone else's key", pass({}, other)],
    ["another email under the same signature", `${swapped[0]}.${b64({ ...good, email: "thief@example.com" })}.${swapped[2]}`],
    ["no signature", `${b64({ alg: "none", kid: "one" })}.${b64(good)}.`],
    ["says it needs no signature", pass({}, real, { alg: "none", kid: "one" })],
    ["signed with the public key as a password", (() => { const t = `${b64({ alg: "HS256", kid: "one" })}.${b64(good)}`; return `${t}.${createHmac("sha256", real.publicKey.export({ type: "spki", format: "pem" })).update(t).digest("base64url")}`; })()],
    ["key nobody knows", pass({}, real, { alg: "RS256", kid: "two" })], ["no key named", pass({}, real, { alg: "RS256" })],
    ["another team", pass({ iss: "https://thief.cloudflareaccess.com" })], ["another shop's app", pass({ aud: ["b".repeat(64)] })], ["no app", pass({ aud: undefined })],
    ["over", pass({ exp: NOW / 1000 })], ["never over", pass({ exp: undefined })], ["over, as text", pass({ exp: "9999999999" })],
    ["not yet", pass({ nbf: NOW / 1000 + 120 })], ["from the future", pass({ iat: NOW / 1000 + 120 })],
    ["a machine", pass({ email: undefined, common_name: "robot" })], ["empty email", pass({ email: "" })],
  ];
  for (const [what, p] of nobody) assert.equal(await read(p), null, what);
});

test("new keys are picked up, old ones dropped, and made-up passes do not make it ask again and again", async () => {
  const { read, state } = door();
  assert.ok(await read(pass()));
  for (let i = 0; i < 20; i++) await read(pass({}, other, { alg: "RS256", kid: `made-up-${i}` }));
  assert.equal(state.asked, 1);
  state.keys = [jwk(other, "two")];
  state.now += 61_000;
  assert.ok(await read(pass({}, other, { alg: "RS256", kid: "two" })));
  assert.equal(await read(pass()), null);
});

test("when Cloudflare cannot be reached the known keys hold for a day, and without any nobody comes in", async () => {
  const { read, state } = door();
  assert.ok(await read(pass()));
  state.down = true;
  state.now += 5 * 3_600_000;
  assert.ok(await read(pass({ exp: NOW / 1000 + 999_999 })));
  state.now += 20 * 3_600_000;
  assert.equal(await read(pass({ exp: NOW / 1000 + 999_999 })), null);
  const cold = door(); cold.state.down = true;
  assert.equal(await cold.read(pass()), null);
});

test("the list of people is read, and a line that is not clear stops the start", () => {
  const people = readPeople("Budi@example.com=owner:Budi; sari@example.com = staff : Sari ;m@example.com=support:Matthew;");
  assert.deepEqual([...people], [["budi@example.com", { name: "Budi", role: "owner", support: false }], ["sari@example.com", { name: "Sari", role: "staff", support: false }],
    ["m@example.com", { name: "Matthew (Plumb support)", role: "owner", support: true }]]);
  for (const bad of ["", "budi@example.com=owner", "budi=owner:Budi", "b@x.com=boss:Budi", "*@x.com=owner:All", "s@x.com=staff:Sari", "m@x.com=support:M",
    "a@x.com=owner:Budi;b@x.com=staff:budi", "a@x.com=owner:Budi;A@x.com=staff:Sari", "a@x.com=owner:Budi\nb@x.com=owner:Tono"]) assert.throws(() => readPeople(bad), /./, bad);
});
