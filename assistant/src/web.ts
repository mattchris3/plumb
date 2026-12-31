// Plumb on the web. PLUMB_WEB=1 turns it on; without it the app is what it always was, for one person on one computer.
// Everything here says no unless it is sure. A setting that is missing or looks wrong stops the start, because an app
// that runs half set up on the web is worse than one that does not run.
import { existsSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { isAbsolute } from "node:path";
import { readLimits, type Limits } from "./limits.js";
import { passReader, readPeople, type Person } from "./signin.js";
import { readStore, type Store } from "./store.js";

export interface Web {
  shop: string; host: string; port: number; people: Map<string, Person>; emailOf: (pass: unknown) => Promise<string | null>;
  database: string; loader: string; limits: Limits; copies: Store | null;
}
type Env = Record<string, string | undefined>;

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** A database address may only go over the internet encrypted, and only to a server whose certificate was checked. */
function safeDatabase(name: string, text: string) {
  let url: URL;
  try { url = new URL(text); } catch { throw new Error(`${name} is not a database address.`); }
  if (!LOCAL.has(url.hostname) && url.searchParams.get("sslmode") !== "verify-full") throw new Error(`${name} must end in sslmode=verify-full, so the connection is encrypted and checked.`);
  const root = url.searchParams.get("sslrootcert");
  if (!LOCAL.has(url.hostname) && !(root && isAbsolute(root) && existsSync(root))) throw new Error(`${name} needs sslrootcert=/full/path/to/the/certificate of the database's provider, and that file must be on this server.`);
  return url.username;
}

/** The settings of a copy on the web, or null when this is not one. The secrets it needs are taken out of env, so nothing started later inherits them. */
export function readWeb(env: Env = process.env): Web | null {
  if (!env.PLUMB_WEB) return null;
  if (env.PLUMB_WEB !== "1") throw new Error("PLUMB_WEB is 1 or not set.");
  const need = (name: string) => { const v = env[name]?.trim(); if (!v) throw new Error(`Plumb does not start on the web without ${name}.`); return v; };
  if (env.DATABASE_URL) throw new Error("DATABASE_URL is the login that can do everything. It never goes on a web server: take it out of the settings there.");
  const host = need("PLUMB_HOST"), team = need("PLUMB_ACCESS_TEAM"), aud = need("PLUMB_ACCESS_AUD");
  if (!/^[a-z0-9.-]+(:\d+)?$/.test(host)) throw new Error("PLUMB_HOST is the web address without https://, such as shop.example.com.");
  if (!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(team)) throw new Error("PLUMB_ACCESS_TEAM looks like yourteam.cloudflareaccess.com.");
  if (!/^[0-9a-f]{64}$/.test(aud)) throw new Error("PLUMB_ACCESS_AUD is the 64-character AUD tag of the Cloudflare Access application.");
  const urls = ["PLUMB_WEB_DATABASE_URL", "READER_DATABASE_URL", "PLUMB_LOADER_DATABASE_URL"].map((name) => ({ name, url: need(name) }));
  const logins = urls.map(({ name, url }) => safeDatabase(name, url));
  if (new Set(logins).size !== 3) throw new Error("The web, reader and loader logins must be three different ones. Run: python3 db/make_logins.py");
  need("DEEPSEEK_API_KEY");
  const port = Number(env.PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT is not a port.");
  const web: Web = { shop: need("PLUMB_SHOP"), host, port, people: readPeople(need("PLUMB_PEOPLE")), emailOf: passReader(team, aud),
    database: urls[0]!.url, loader: urls[2]!.url, limits: readLimits(env, { questions: 100, dollars: 10 }), copies: readStore(env) };
  for (const name of ["PLUMB_WEB_DATABASE_URL", "PLUMB_LOADER_DATABASE_URL", "PLUMB_COPY_KEY", "PLUMB_COPY_SECRET"]) delete env[name];
  return web;
}

/** Sent with every reply on the web. Only Plumb's own files run, nobody can put it in a frame, and it stays on https. */
export const HEADERS: Record<string, string> = {
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; "
    + "img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "strict-transport-security": "max-age=31536000", "x-frame-options": "DENY", "referrer-policy": "no-referrer",
  "cross-origin-opener-policy": "same-origin", "cross-origin-resource-policy": "same-origin", "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

/** Is this request made by Plumb's own page, and not by another site using the person's sign-in? */
export function fromOwnPage(req: Pick<IncomingMessage, "method" | "headers">, host: string, api: boolean): boolean {
  const site = req.headers["sec-fetch-site"];
  if (req.method === "GET" || req.method === "HEAD") return !api || site === undefined || site === "same-origin" || site === "none";
  return req.headers.origin === `https://${host}` && (site === undefined || site === "same-origin");
}

/** The environment of the Python programs that read uploaded files: without any password or key. */
export function withoutSecrets(env: Env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/KEY|SECRET|TOKEN|PASS|_URL$|^PG|PEOPLE/i.test(name))) as NodeJS.ProcessEnv;
}
