// A place outside Plumb where copies can be put and, with a lock on it, not be changed: any storage that speaks S3, such as Cloudflare R2.
// Only the three requests Plumb needs, signed the way Amazon describes (Signature Version 4).
// https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
import { createHash, createHmac } from "node:crypto";

export interface Store { url: string; key: string; secret: string; region: string }

/** PLUMB_COPY_URL (address and bucket), PLUMB_COPY_KEY and PLUMB_COPY_SECRET, or PLUMB_COPY=off to go without on purpose. */
export function readStore(env: Record<string, string | undefined>): Store | null {
  if (env.PLUMB_COPY === "off") return null;
  const [url, key, secret] = ["PLUMB_COPY_URL", "PLUMB_COPY_KEY", "PLUMB_COPY_SECRET"].map((name) => {
    const v = env[name]?.trim();
    if (!v) throw new Error(`The log is copied out every day, and that needs ${name}. Without a copy on purpose, such as for the demo: PLUMB_COPY=off.`);
    return v;
  }) as [string, string, string];
  const at = new URL(url);
  if (at.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(at.hostname)) throw new Error("PLUMB_COPY_URL must start with https://.");
  if (!/^\/[^/]+\/?$/.test(at.pathname) || at.search) throw new Error("PLUMB_COPY_URL is the storage address with the bucket after it: https://account.r2.cloudflarestorage.com/bucket");
  return { url: url.replace(/\/$/, ""), key, secret, region: env.PLUMB_COPY_REGION?.trim() || "auto" };
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const hmac = (key: string | Buffer, text: string) => createHmac("sha256", key).update(text).digest();
const plain = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** The headers that prove who sends a request. */
export function sign(store: Store, method: string, url: URL, body: string, extra: Record<string, string> = {}, at = new Date()): Record<string, string> {
  const time = at.toISOString().replace(/[-:]|\.\d{3}/g, ""), day = time.slice(0, 8);
  const headers: Record<string, string> = { ...extra, host: url.host, "x-amz-content-sha256": sha(body), "x-amz-date": time };
  const names = Object.keys(headers).sort(), scope = `${day}/${store.region}/s3/aws4_request`;
  const query = [...url.searchParams].map(([k, v]) => `${plain(k)}=${plain(v)}`).sort().join("&");
  const asked = [method, url.pathname, query, ...names.map((n) => `${n}:${headers[n]!.trim()}`), "", names.join(";"), headers["x-amz-content-sha256"]].join("\n");
  const key = [day, store.region, "s3", "aws4_request"].reduce<string | Buffer>((k, part) => hmac(k, part), `AWS4${store.secret}`);
  const proof = createHmac("sha256", key).update(["AWS4-HMAC-SHA256", time, scope, sha(asked)].join("\n")).digest("hex");
  const { host: _, ...sent } = headers;
  return { ...sent, authorization: `AWS4-HMAC-SHA256 Credential=${store.key}/${scope}, SignedHeaders=${names.join(";")}, Signature=${proof}` };
}

async function ask(store: Store, method: string, path: string, body = "", extra: Record<string, string> = {}, query: Record<string, string> = {}) {
  const url = new URL(`${store.url}/${path.split("/").map(plain).join("/")}`.replace(/\/$/, ""));
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  return fetch(url, { method, headers: sign(store, method, url, body, extra), ...(body && { body }), redirect: "error", signal: AbortSignal.timeout(30_000) });
}

/** Put a new file. False when one of that name is there already: it is never written over. */
export async function putNew(store: Store, path: string, body: string): Promise<boolean> {
  const reply = await ask(store, "PUT", path, body, { "if-none-match": "*", "content-type": "application/x-ndjson" });
  if (reply.ok) return true;
  if (reply.status === 412) return false;
  throw new Error(`The copy was not taken (${reply.status}).`);
}
export async function getFile(store: Store, path: string): Promise<string> {
  const reply = await ask(store, "GET", path);
  if (!reply.ok) throw new Error(`The copy ${path} could not be read (${reply.status}).`);
  return reply.text();
}
export async function listFiles(store: Store, prefix: string): Promise<string[]> {
  const names: string[] = [];
  for (let next: string | undefined = ""; next !== undefined;) {
    const reply = await ask(store, "GET", "", "", {}, { "list-type": "2", prefix, ...(next && { "continuation-token": next }) });
    if (!reply.ok) throw new Error(`The copies could not be listed (${reply.status}).`);
    const text = await reply.text();
    names.push(...[...text.matchAll(/<Key>([^<]*)<\/Key>/g)].map((m) => m[1]!));
    next = /<IsTruncated>true</.test(text) ? /<NextContinuationToken>([^<]*)</.exec(text)?.[1] : undefined;
  }
  return names.sort();
}
