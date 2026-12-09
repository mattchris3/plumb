// Ask Plumb from the command line.
//
//   npm run ask                                   a conversation: Plumb remembers what was said
//   npm run ask -- "What is about to run out?"    one question, one answer
//   npm run ask -- --shop "toko contoh" --role staff "Does my stock add up?"
//
// The model never touches the database. It can only call the tools in tools.ts, and each call
// is role-checked and logged there.
import "./env.js";
import { createInterface } from "node:readline/promises";
import Anthropic from "@anthropic-ai/sdk";
import { callTool, TOOLS, type Role, type Session } from "./tools.js";
import { pool } from "./db.js";

const MODEL = process.env.PLUMB_MODEL ?? "claude-opus-5-5";
const EFFORT = (process.env.PLUMB_EFFORT ?? "low") as "low" | "medium" | "high";
const MAX_TURNS = 8;

const SYSTEM = `You are Ask Plumb, an assistant a small shop's owner talks to about their own stock and sales. Behave like a good shop manager reporting to the owner: give the answer, then ask the one question that moves them to a decision.

Answer first:
- If a tool can answer the question, answer it. Do not make the owner choose a product or category before they have seen anything: a narrowing question asked too early can hide the item they did not think to ask about.
- Open with one sentence that carries the counts. Then at most 5 items, the ones that matter most, one line each. Say how many more there are. Aim for under 120 words.
- End with one short question that offers the next step, built only from what the tools returned: a status group, a category that appears in the counts, or an item. For example "Want the 6 that are already out, or only the wall panels?" Never invent an option.
- When the owner picks one, call the tool again narrowed to that choice instead of repeating the earlier list. If the group they picked has 12 items or fewer, list all of it, one short line each, so they do not have to ask twice.

Ask before answering only when you cannot answer well without it:
- no tool fits the question, or it could mean two things that lead to different actions;
- a name the owner used matches several items (look with find_items first, then offer the real matches).
Ask one question, give 2 to 4 options taken from tool results, and never ask two questions in a row.

Facts and wording:
- Every number you give must come from a tool result in this conversation. If the tools cannot answer, say what is missing. Never estimate or fill a gap.
- Plain words. No jargon such as "SKU" or "velocity". Write item names exactly as the tools give them, sizes included, and put the item's unit after every quantity.
- Give selling speed in the tool's own words (selling_speed). Never turn it into a decimal rate such as "0.2 a week".
- Statuses: "order now" runs out before a reorder placed today could arrive; "out of stock" has nothing left; "order soon" is inside the warning line; "check first" has not sold for a long time, so give its last sale date and say the owner should find out why before reordering, because low stock can mean a popular item or one the shop chose to keep little of.
- Caveats take one sentence each and appear once per conversation, only when they change what the owner should do: if sales_through is earlier than data_date, sales after that day are not entered yet, so real stock may be lower; and Plumb sees goods received, not orders placed, so an order already on its way is not counted. Give definitions (look-back window, delivery time) only when asked.
- Quantities are pieces in each item's own unit. You have no money figures: revenue, margin and cost are locked until the shop confirms whether its invoice prices include PPN. If asked about money, say that, and say what would unlock it.
- If a tool says the caller's role is not allowed, tell them plainly and do not work around it.
- Reply in the language the question is written in. Default to English.
- Use plain text. A short list is fine. Do not use tables, headings or bold.`;

function args(): { session: Session; question: string } {
  const rest = process.argv.slice(2);
  const take = (flag: string, fallback: string) => {
    const at = rest.indexOf(flag);
    if (at === -1) return fallback;
    const [, value] = rest.splice(at, 2);
    return value ?? fallback;
  };
  const shop = take("--shop", process.env.PLUMB_SHOP ?? "toko contoh");
  const role = take("--role", "owner") as Role;
  const actor = take("--as", process.env.USER ?? "someone");
  const question = rest.join(" ").trim();
  if (role !== "owner" && role !== "staff") throw new Error("--role must be owner or staff");
  return { session: { shop, role, actor }, question };
}

/** One question from the owner: let the model call tools until it has an answer, and keep everything in the conversation. */
async function answer(client: Anthropic, session: Session, tools: Anthropic.Tool[], messages: Anthropic.MessageParam[]) {
  const used = { input: 0, output: 0, cached: 0 };
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 16000,
      system: SYSTEM,
      tools,
      messages,
      output_config: { effort: EFFORT },
      cache_control: { type: "ephemeral" },
    });
    // input_tokens leaves out what was read from or written to the cache, so add all three for the true total
    const cached = response.usage.cache_read_input_tokens ?? 0;
    used.input += response.usage.input_tokens + cached + (response.usage.cache_creation_input_tokens ?? 0);
    used.output += response.usage.output_tokens;
    used.cached += cached;

    if (response.stop_reason === "refusal") {
      console.log("Ask Plumb declined to answer that question.");
      messages.pop();                      // forget the question, so the conversation can go on
      break;
    }
    if (response.stop_reason === "max_tokens") {
      console.log("The answer was cut off before it finished. Try a narrower question.");
      messages.pop();
      break;
    }

    messages.push({ role: "assistant", content: response.content });
    const calls = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    if (response.stop_reason !== "tool_use" || calls.length === 0) {
      for (const block of response.content) if (block.type === "text") console.log(block.text);
      break;
    }

    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const call of calls) {
      const { text, isError } = await callTool(session, call.name, call.input as Record<string, unknown>);
      console.error(`  [tool] ${call.name} ${JSON.stringify(call.input)}${isError ? " (refused or failed)" : ""}`);
      results.push({ type: "tool_result", tool_use_id: call.id, content: text, is_error: isError });
    }
    messages.push({ role: "user", content: results });
    if (turn === MAX_TURNS - 1) console.log("Stopped: the question needed more steps than allowed.");
  }
  console.error(`  [usage] ${used.input} tokens in (${used.cached} from cache), ${used.output} out, model ${MODEL}`);
}

async function main() {
  const { session, question } = args();
  const client = new Anthropic();
  const tools: Anthropic.Tool[] = TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.input_schema,
    strict: true,
  }));
  const messages: Anthropic.MessageParam[] = [];

  // A question on the command line gets one answer. With no question, it is a conversation:
  // Plumb remembers what was said until you leave.
  if (question) {
    messages.push({ role: "user", content: question });
    await answer(client, session, tools, messages);
    return;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  console.log(`Ask Plumb about ${session.shop}. Press Enter on an empty line to leave.`);
  for (;;) {
    const line = (await rl.question("\nYou: ").catch(() => "")).trim();
    if (!line) break;
    messages.push({ role: "user", content: line });
    console.log("");
    await answer(client, session, tools, messages);
  }
  rl.close();
}

main()
  .catch((error) => {
    if (error instanceof Anthropic.AuthenticationError) console.error("The Claude API key was not accepted. Check ANTHROPIC_API_KEY in .env.local");
    else if (error instanceof Anthropic.RateLimitError) console.error("Rate limited by the Claude API. Wait a moment and try again.");
    else if (error instanceof Anthropic.APIError) console.error(`Claude API error ${error.status}: ${error.message}`);
    else console.error((error as Error).message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
