// Who is at the door when Plumb is on the web. Cloudflare Access asks for a code sent to the person's email and then
// passes every request on with a signed pass. Cloudflare can be set up wrongly or walked around, so Plumb trusts nothing
// but the pass itself: who signed it, who it was made for, and until when it holds. No library is needed for this.
// https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/
import { createPublicKey, verify, type JsonWebKey, type KeyObject } from "node:crypto";
import type { Role } from "./tools.js";

export interface Person { name: string; role: Role; support: boolean }

/** Who may come in: email=role:name, separated by semicolons. role is owner, staff or support. */
export function readPeople(text: string): Map<string, Person> {
  const people = new Map<string, Person>(), names = new Set<string>();
  for (const line of text.split(";").map((l) => l.trim()).filter(Boolean)) {
    const found = /^([^\s=;:<>"'*@]+@[^\s=;:<>"'*@]+\.[^\s=;:<>"'*@]+)\s*=\s*(owner|staff|support)\s*:\s*([\p{L}][\p{L}\p{N} .'-]{0,38})$/u.exec(line);
    if (!found) throw new Error(`PLUMB_PEOPLE has a line that cannot be read (number ${people.size + 1}). Write email=owner:Name, with owner, staff or support.`);
    const email = found[1]!.toLowerCase(), role = found[2]!, name = found[3]!.trim();
    // What someone asked, kept or changed is filed under their name, so two people can never share one.
    if (people.has(email) || names.has(name.toLowerCase())) throw new Error("PLUMB_PEOPLE names the same email or the same person twice.");
    names.add(name.toLowerCase());
    people.set(email, { name: role === "support" ? `${name} (Plumb support)` : name, role: role === "staff" ? "staff" : "owner", support: role === "support" });
  }
  if (![...people.values()].some((p) => p.role === "owner" && !p.support)) throw new Error("PLUMB_PEOPLE names no owner.");
  return people;
}

const HOUR = 3_600_000, SLACK = 60;      // seconds two clocks may differ
type Fetch = (url: string, init?: { signal?: AbortSignal; redirect?: "error" }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/** Returns a function that turns a pass into the email it was made for, or null when anything about it is wrong. */
export function passReader(team: string, audience: string, now: () => number = Date.now, get: Fetch = fetch) {
  const issuer = `https://${team}`;
  let keys = new Map<string, KeyObject>(), read = -Infinity, tried = -Infinity, reading: Promise<void> | null = null;

  async function readKeys() {
    tried = now();
    const reply = await get(`${issuer}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(5000), redirect: "error" });
    if (!reply.ok) throw new Error("Cloudflare did not give its keys.");
    const found = new Map<string, KeyObject>();
    for (const jwk of ((await reply.json()) as { keys?: (JsonWebKey & { kid?: string })[] }).keys ?? []) {
      if (jwk.kid && jwk.kty === "RSA") found.set(jwk.kid, createPublicKey({ key: jwk, format: "jwk" }));
    }
    if (!found.size) throw new Error("Cloudflare gave no keys.");
    keys = found;                            // a key Cloudflare no longer lists is no longer accepted
    read = now();
  }
  async function keyFor(kid: string): Promise<KeyObject | undefined> {
    // Read again when the keys are an hour old, or when this one is new, but never more than once a minute: made-up passes must not make Plumb hammer Cloudflare.
    if ((now() - read > HOUR || !keys.has(kid)) && now() - tried > 60_000) reading ??= readKeys().catch((e) => console.error(`  [sign-in] ${(e as Error).message}`)).finally(() => { reading = null; });
    if (reading) await reading;
    return now() - read > 24 * HOUR ? undefined : keys.get(kid);
  }

  return async function emailOf(pass: unknown): Promise<string | null> {
    try {
      if (typeof pass !== "string" || pass.length > 8000) return null;
      const parts = pass.split(".");
      if (parts.length !== 3 || !parts.every((p) => /^[\w-]+$/.test(p))) return null;
      const open = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
      const head = open(parts[0]!);
      if (head.alg !== "RS256" || typeof head.kid !== "string") return null;      // the pass does not get to choose how it is checked
      const key = await keyFor(head.kid);
      if (!key || !verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2]!, "base64url"))) return null;
      const says = open(parts[1]!), time = now() / 1000, made = Array.isArray(says.aud) ? says.aud : [says.aud];
      if (says.iss !== issuer || !made.includes(audience)) return null;
      if (typeof says.exp !== "number" || says.exp <= time) return null;
      if ((says.nbf !== undefined && !(Number(says.nbf) <= time + SLACK)) || (says.iat !== undefined && !(Number(says.iat) <= time + SLACK))) return null;
      return typeof says.email === "string" && says.email ? says.email.trim().toLowerCase() : null;      // a machine's pass has no email
    } catch { return null; }
  };
}
