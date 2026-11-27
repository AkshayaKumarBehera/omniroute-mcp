// Smoke test: start the built MCP server over stdio and check it exposes the expected tools.
// Needs no OmniRoute instance — tools/list does not call the gateway.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

const server = fileURLToPath(new URL("../dist/mcp-server.js", import.meta.url));
const expected = ["list_models", "chat", "embed", "similarity", "generate_image"];

const client = new Client({ name: "smoke-test", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], stderr: "ignore" }));

const { tools } = await client.listTools();
const names = tools.map((t) => t.name);
await client.close();

const missing = expected.filter((n) => !names.includes(n));
if (missing.length) {
  console.error(`FAIL: missing tools: ${missing.join(", ")} (got: ${names.join(", ")})`);
  process.exit(1);
}
console.log(`OK: MCP server exposes ${names.length} tools: ${names.join(", ")}`);
