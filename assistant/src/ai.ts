// Which AI answers for which shop. Everything that differs between the providers lives in this file, so
// plumb.ts, audit.ts and suggest.ts do not need to know who is answering.
//
// Claude answers unless a shop is named in DEEPSEEK_SHOPS in .env.local (names separated by commas).
// It is a list of shops, not one switch, because the questions and tool results go to the provider:
// a real shop moves only once its owner has agreed to that.
//
// DeepSeek accepts the same request format at its own address. What it does not take: strict tool
// schemas, a fixed JSON format for the reply, and cache marks (it caches by itself).
// https://api-docs.deepseek.com/guides/anthropic_api
import "./env.js";
import Anthropic from "@anthropic-ai/sdk";

type Effort = "low" | "medium" | "high";

export interface Ai {
  provider: "Claude" | "DeepSeek";
  keyName: string;
  client: Anthropic;
  model: string;        // answers questions and proposes item list fixes
  auditModel: string;   // reads answers against the tool results
}

const deepseekShops = () => (process.env.DEEPSEEK_SHOPS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

export function aiFor(shop: string): Ai {
  if (!deepseekShops().includes(shop.trim().toLowerCase())) {
    const model = process.env.PLUMB_MODEL ?? "claude-opus-5-5";
    return { provider: "Claude", keyName: "ANTHROPIC_API_KEY", client: new Anthropic(), model, auditModel: process.env.PLUMB_AUDIT_MODEL ?? "claude-opus-5-5" };
  }
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) throw new Error(`${shop} is set to use DeepSeek, but DEEPSEEK_API_KEY is not in .env.local.`);
  const model = process.env.DEEPSEEK_MODEL ?? "deepseek-v4-pro";
  return {
    provider: "DeepSeek", keyName: "DEEPSEEK_API_KEY", model, auditModel: process.env.DEEPSEEK_AUDIT_MODEL ?? model,
    // authToken null: the Claude login must never be sent to another provider
    client: new Anthropic({ apiKey, authToken: null, baseURL: process.env.DEEPSEEK_BASE_URL ?? "https://api.deepseek.com/anthropic" }),
  };
}

/** One call that must come back as JSON in the given shape. Returns null if the model stopped early. */
export async function askForJson<T>(ai: Ai, model: string, ask: { system: string; content: string; schema: Record<string, unknown>; effort: Effort; maxTokens: number }) {
  const same = { model, max_tokens: ask.maxTokens, system: ask.system, messages: [{ role: "user" as const, content: ask.content }] };
  const response = ai.provider === "Claude"
    ? await ai.client.messages.create({ ...same, output_config: { effort: ask.effort, format: { type: "json_schema", schema: ask.schema } } })
    // DeepSeek ignores a reply format, so the shape is given as a tool it has to call. It only allows a
    // tool to be forced with thinking off.
    : await ai.client.messages.create({
        ...same, thinking: { type: "disabled" },
        tools: [{ name: "report", description: "Give your result.", input_schema: ask.schema as Anthropic.Tool.InputSchema }],
        tool_choice: { type: "tool", name: "report" },
      });
  const cached = (response.usage.cache_read_input_tokens ?? 0) + (response.usage.cache_creation_input_tokens ?? 0);
  const usage = { tokens_in: response.usage.input_tokens + cached, tokens_out: response.usage.output_tokens, model };
  const called = response.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
  if (called && response.stop_reason !== "max_tokens") return { said: called.input as T, stopped: response.stop_reason, usage };
  const text = response.content.find((b): b is Anthropic.TextBlock => b.type === "text")?.text;
  if (ai.provider !== "Claude" || response.stop_reason !== "end_turn" || !text) return { said: null, stopped: response.stop_reason, usage };
  return { said: JSON.parse(text) as T, stopped: response.stop_reason, usage };
}

/** What to tell a person when the provider refuses a call. */
export function aiError(ai: Ai | null, error: unknown): string {
  const who = ai?.provider ?? "AI";
  if (error instanceof Anthropic.AuthenticationError) return `The ${who} API key was not accepted. Check ${ai?.keyName ?? "the key"} in .env.local.`;
  if (error instanceof Anthropic.RateLimitError) return "Plumb is being asked too much at once. Wait a moment and try again.";
  if (error instanceof Anthropic.APIError && (error.status === 402 || /credit balance/i.test(error.message))) return `The ${who} account has run out of credit.`;
  if (error instanceof Anthropic.APIError) return `The ${who} API returned an error (${error.status ?? "no connection"}). Try again.`;
  return (error as Error).message;
}
