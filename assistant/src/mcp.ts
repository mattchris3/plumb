// The same tools, served over the Model Context Protocol, so any MCP client can use them.
// The shop and role come from the environment of whoever starts the server, never from the client:
//
//   PLUMB_SHOP="toko contoh" PLUMB_ROLE=owner PLUMB_ACTOR=demo npm run mcp
import "./env.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { callTool, TOOLS, type Role, type Session } from "./tools.js";

const role = (process.env.PLUMB_ROLE ?? "staff") as Role;
if (role !== "owner" && role !== "staff") throw new Error("PLUMB_ROLE must be owner or staff");
const session: Session = {
  shop: process.env.PLUMB_SHOP ?? "toko contoh",
  actor: process.env.PLUMB_ACTOR ?? "mcp client",
  role,
};

const server = new Server({ name: "plumb", version: "0.1.0" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema })),
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { text, isError } = await callTool(session, request.params.name, request.params.arguments ?? {});
  return { content: [{ type: "text", text }], isError };
});

await server.connect(new StdioServerTransport());
