#!/usr/bin/env node
/**
 * MCP server (stdio) that exposes OmniRoute as tools for Claude and other MCP clients.
 * Note: stdout is reserved for the MCP protocol — log to stderr only.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { OmniRouteClient, loadEnv } from "./client.js";

loadEnv();
const client = new OmniRouteClient();

const server = new McpServer({ name: "omniroute", version: "0.1.0" });

/** Detect image MIME type from the base64 payload's magic bytes (providers return PNG, JPEG or WebP). */
function imageMimeType(b64: string): string {
  const head = Buffer.from(b64.slice(0, 24), "base64");
  if (head[0] === 0xff && head[1] === 0xd8) return "image/jpeg";
  if (head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP")
    return "image/webp";
  if (head.subarray(0, 3).toString("latin1") === "GIF") return "image/gif";
  return "image/png";
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (err: unknown) => ({ ...text(`Error: ${(err as Error).message}`), isError: true });

server.registerTool(
  "list_models",
  {
    description: "List models and combos available through the OmniRoute gateway.",
    inputSchema: {
      search: z.string().optional().describe("Free-text filter on model id"),
      limit: z.number().int().positive().max(500).optional().describe("Max models to return"),
    },
  },
  async ({ search, limit }) => {
    try {
      const params: Record<string, string | number> = {};
      if (search) params.q = search;
      if (limit) params.limit = limit;
      const models = await client.listModels(params);
      const lines = models.map((m) =>
        m.pricing?.input != null ? `${m.id} — $${m.pricing.input}/$${m.pricing.output} per 1M tokens` : m.id,
      );
      return text(lines.length ? lines.join("\n") : "No models found.");
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "chat",
  {
    description:
      "Send a chat completion through OmniRoute. Model ids look like '<provider>/<model>' (e.g. 'cc/claude-sonnet-4-6') or a combo name.",
    inputSchema: {
      model: z.string().describe("Model id or combo name"),
      prompt: z.string().describe("User message"),
      system: z.string().optional().describe("Optional system prompt"),
      temperature: z.number().min(0).max(2).optional(),
      max_tokens: z.number().int().positive().optional(),
    },
  },
  async ({ model, prompt, system, temperature, max_tokens }) => {
    try {
      const messages = [
        ...(system ? [{ role: "system" as const, content: system }] : []),
        { role: "user" as const, content: prompt },
      ];
      const res = await client.chat({ model, messages, temperature, max_tokens });
      const reply = res.choices?.[0]?.message?.content ?? "";
      const usage = res.usage ? `\n\n[model: ${res.model}, tokens: ${res.usage.total_tokens}]` : "";
      return text(reply + usage);
    } catch (err) {
      return fail(err);
    }
  },
);

/** Embed texts in one request and return vectors in input order. */
async function embedAll(model: string, inputs: string[]): Promise<number[][]> {
  const res = await client.embeddings(model, inputs);
  const vectors = [...res.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
  if (vectors.length !== inputs.length) {
    throw new Error(`Expected ${inputs.length} embeddings, got ${vectors.length}`);
  }
  return vectors;
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

const EMBED_MODEL_HINT = "Embedding model id, e.g. 'openrouter/openai/text-embedding-3-small'";

server.registerTool(
  "embed",
  {
    description:
      "Create embeddings via OmniRoute /v1/embeddings. By default returns only a summary (dimensions and a preview), " +
      "because full vectors are thousands of numbers. Set full=true only when the raw vectors are needed, e.g. to " +
      "write them to a file. To compare texts, use the 'similarity' tool instead.",
    inputSchema: {
      model: z.string().describe(EMBED_MODEL_HINT),
      input: z.union([z.string(), z.array(z.string()).min(1).max(100)]).describe("Text or list of texts to embed"),
      full: z.boolean().optional().describe("Return the complete vectors as JSON (large). Default false."),
    },
  },
  async ({ model, input, full }) => {
    try {
      const inputs = Array.isArray(input) ? input : [input];
      const vectors = await embedAll(model, inputs);
      if (full) return text(JSON.stringify(vectors.length === 1 ? vectors[0] : vectors));
      const lines = vectors.map((v, i) => {
        const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
        const preview = v.slice(0, 5).map((x) => x.toFixed(4)).join(", ");
        const label = inputs[i].length > 60 ? `${inputs[i].slice(0, 57)}...` : inputs[i];
        return `[${i}] "${label}" → ${v.length} dims, norm ${norm.toFixed(4)}, first values [${preview}, …]`;
      });
      return text(`model: ${model}\n${lines.join("\n")}\n\n(Pass full=true for the raw vectors.)`);
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "similarity",
  {
    description:
      "Rank texts by semantic similarity to a query using OmniRoute embeddings (cosine similarity, 1 = identical meaning). " +
      "Useful for semantic search, de-duplication, or finding the closest match.",
    inputSchema: {
      model: z.string().describe(EMBED_MODEL_HINT),
      query: z.string().describe("Text to compare against"),
      candidates: z.array(z.string()).min(1).max(99).describe("Texts to score against the query"),
      top_k: z.number().int().positive().optional().describe("Only return the best N matches"),
    },
  },
  async ({ model, query, candidates, top_k }) => {
    try {
      const [q, ...rest] = await embedAll(model, [query, ...candidates]);
      const ranked = rest
        .map((v, i) => ({ i, text: candidates[i], score: cosine(q, v) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, top_k ?? candidates.length);
      const lines = ranked.map((r, rank) => `${rank + 1}. ${r.score.toFixed(4)}  [${r.i}] ${r.text}`);
      return text(`model: ${model}\nquery: ${query}\n\n${lines.join("\n")}`);
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  "generate_image",
  {
    description: "Generate an image via OmniRoute /v1/images/generations. Returns URLs or base64 data.",
    inputSchema: {
      model: z.string().describe("Image model id, e.g. 'openai/gpt-image-2'"),
      prompt: z.string(),
      size: z.string().optional().describe("e.g. '1024x1024'"),
    },
  },
  async ({ model, prompt, size }) => {
    try {
      const res = await client.generateImage(model, prompt, size ? { size } : {});
      const content = res.data.map((img) =>
        img.b64_json
          ? { type: "image" as const, data: img.b64_json, mimeType: imageMimeType(img.b64_json) }
          : { type: "text" as const, text: img.url ?? "(no url)" },
      );
      return { content };
    } catch (err) {
      return fail(err);
    }
  },
);

await server.connect(new StdioServerTransport());
console.error(`OmniRoute MCP server running (gateway: ${client.baseUrl})`);
