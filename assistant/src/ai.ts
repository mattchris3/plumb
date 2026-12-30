// The AI behind Plumb is DeepSeek, for every shop and every job: answering, checking answers, item list
// fixes, column names and suggested changes. Everything particular to it lives in this file.
//
// DeepSeek accepts Anthropic's request format at its own address, so the calls go through that library.
// Nothing is sent to Anthropic. What DeepSeek does not take: strict tool schemas, a fixed JSON format for
// the reply, and cache marks (it caches by itself).
// https://api-docs.deepseek.com/guides/anthropic_api
import "./env.js";
import Anthropic from "@anthropic-ai/sdk";

export interface Ai {
  provider: string;
  keyName: string;
  client: Anthropic;
  model: string;        // answers questions and proposes item list fixes
  auditModel: string;   // reads answers against the tool results
}

/** The pages work without a key; only a call to the AI needs one, so that is when it is asked for. */
export function plumbAi(): Ai {
  const apiKey = process.env.DEEPSEEK_API_KEY, model = process.env.DEEPSEEK_MODEL ?? "deepseek-v4-pro";
  // authToken null: a Claude login on this computer must never be sent to DeepSeek
  const client = apiKey ? new Anthropic({ apiKey, authToken: null, baseURL: process.env.DEEPSEEK_BASE_URL ?? "https://api.deepseek.com/anthropic" }) : null;
  return {
    provider: "DeepSeek", keyName: "DEEPSEEK_API_KEY", model, auditModel: process.env.DEEPSEEK_AUDIT_MODEL ?? model,
    get client() {
      if (!client) throw new Error("Plumb has no AI key yet. Add DEEPSEEK_API_KEY to .env.local and start Plumb again.");
      return client;
    },
  };
}

/** One call that must come back as JSON in the given shape. Returns null if the model stopped early.
 *  The shape is given as a tool it has to call, which DeepSeek only allows with thinking off. */
export async function askForJson<T>(ai: Ai, model: string, ask: { system: string; content: string; schema: Record<string, unknown>; maxTokens: number }) {
  const response = await ai.client.messages.create({
    model, max_tokens: ask.maxTokens, system: ask.system, messages: [{ role: "user", content: ask.content }], thinking: { type: "disabled" },
    tools: [{ name: "report", description: "Give your result.", input_schema: ask.schema as Anthropic.Tool.InputSchema }],
    tool_choice: { type: "tool", name: "report" },
  });
  const cached = (response.usage.cache_read_input_tokens ?? 0) + (response.usage.cache_creation_input_tokens ?? 0);
  const usage = { tokens_in: response.usage.input_tokens + cached, tokens_out: response.usage.output_tokens, model };
  const called = response.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
  return { said: called && response.stop_reason !== "max_tokens" ? called.input as T : null, stopped: response.stop_reason, usage };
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
