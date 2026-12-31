// How much the AI may be used: so many questions a day and so many dollars a month for a shop (agreed 31 December 2026).
// The count is kept in the database and taken before the AI is called, so two questions at once, or a restart, cannot get past it.
import type Anthropic from "@anthropic-ai/sdk";
import AnthropicSdk from "@anthropic-ai/sdk";
import { setTimeout as wait } from "node:timers/promises";
import type { Pool } from "pg";
import type { Ai } from "./ai.js";

export interface Limits { questions: number; dollars: number }

/** PLUMB_AI_QUESTIONS_A_DAY and PLUMB_AI_DOLLARS_A_MONTH, or these when they are not set. */
export function readLimits(env: Record<string, string | undefined>, standard: Limits): Limits {
  const read = (name: string, usual: number, whole: boolean) => {
    const text = env[name]?.trim();
    if (!text) return usual;
    if (!(whole ? /^\d{1,6}$/ : /^\d{1,6}(\.\d{1,2})?$/).test(text)) throw new Error(`${name} must be a plain number.`);
    return Number(text);
  };
  return { questions: read("PLUMB_AI_QUESTIONS_A_DAY", standard.questions, true), dollars: read("PLUMB_AI_DOLLARS_A_MONTH", standard.dollars, false) };
}

export class LimitReached extends Error {}

// DeepSeek v4-pro in its dearer hours, in dollars for a million tokens (checked 31 December 2026). Always the dearer price, so the
// count never falls short of the bill. https://api-docs.deepseek.com/quick_start/pricing
const PRICE = { fresh: 1.32, cached: 0.044, out: 3.96 };
export const costOf = (u: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }) =>
  ((u.input_tokens + (u.cache_creation_input_tokens ?? 0)) * PRICE.fresh + (u.cache_read_input_tokens ?? 0) * PRICE.cached + u.output_tokens * PRICE.out) / 1e6;
/** The most one call can cost: every two bytes a token, nothing cached, and the longest answer allowed. */
const mostOf = (ask: { max_tokens: number }) => costOf({ input_tokens: Buffer.byteLength(JSON.stringify(ask)) / 2, output_tokens: ask.max_tokens });

/** Count one question. Throws when today's are used up. The day is the shop's own, in Jakarta. */
export async function countQuestion(db: Pool, shop: string, actor: string, limits: Limits): Promise<void> {
  if (!Number.isFinite(limits.questions)) return;
  const { rows } = await db.query<{ ok: boolean }>("select plumb.ai_question($1, $2, $3) as ok", [shop, actor, limits.questions]);
  if (rows[0]?.ok !== true) throw new LimitReached(`Plumb has answered all ${limits.questions} questions for today. You can ask again tomorrow. Your lists and suggestions still work.`);
}

const NEVER_REACHED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]);
/** Refused, or never reached: then nothing was used. When the line dropped or it took too long, the answer may have been made and billed all the same, so that call stays counted. */
function unused(error: unknown): boolean {
  if (!(error instanceof AnthropicSdk.APIError)) return false;
  if (error.status !== undefined) return error.status < 500 || error.status === 503;      // another 5xx can come from something in between, after the answer was made
  for (let e = error as { cause?: unknown; code?: string } | undefined; e; e = e.cause as typeof e) if (NEVER_REACHED.has(e.code ?? "")) return true;
  return false;
}

/** The same AI, but every call first sets aside the most it can cost and afterwards gives back what it did not use. */
export function limited(ai: Ai, db: Pool, who: () => { shop: string; actor: string }, limits: Limits): Ai {
  if (!Number.isFinite(limits.dollars)) return ai;
  const create = async (ask: Anthropic.MessageCreateParamsNonStreaming, options?: Anthropic.RequestOptions) => {
    const { shop, actor } = who(), real = ai.client;
    const { rows } = await db.query<{ id: string | null }>("select plumb.ai_reserve($1, $2, $3, $4) as id", [shop, actor, mostOf(ask), limits.dollars]);
    const id = rows[0]?.id;
    if (!id) throw new LimitReached("Plumb has used all of this month's AI answers. They start again on the 1st. Your lists and suggestions still work.");
    const settle = (cost: number) => db.query("select plumb.ai_settle($1, $2, $3)", [id, shop, cost])
      .catch((error) => console.error(`  [limit] the cost of an answer was not settled, so the most it could be stays counted: ${(error as Error).message}`));
    for (let tries = 1; ; tries++) {
      try {
        const reply = await real.messages.create(ask, { ...options, maxRetries: 0 });      // the library would try again by itself, and those calls would not be counted
        await settle(costOf(reply.usage));
        return reply;
      } catch (error) {
        if (!unused(error)) throw error;
        const status = (error as { status?: number }).status;
        if (tries < 3 && (status === undefined || status === 429 || status === 503)) { await wait(500 * tries); continue; }
        await settle(0);
        throw error;
      }
    }
  };
  return Object.create(ai, { client: { get: () => ({ messages: { create } }) as unknown as Anthropic } }) as Ai;
}
