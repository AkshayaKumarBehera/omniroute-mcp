// Tests for the MCP server's tools. Spawns the built server (dist/mcp-server.js) over stdio,
// points it at a throwaway local HTTP "gateway", and calls each tool through a real MCP client.
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const SERVER = fileURLToPath(new URL("../dist/mcp-server.js", import.meta.url));
const API_KEY = "sk-mcp-test";

// ---------- fake gateway ----------

let gateway;
let routes; // { "POST /v1/chat/completions": (body) => [status, payload] }
const requests = [];

function route(key, fn) {
  routes[key] = fn;
}

async function startGateway() {
  gateway = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : undefined;
      const path = req.url.split("?")[0];
      requests.push({ method: req.method, url: req.url, path, headers: req.headers, body });
      const fn = routes[`${req.method} ${path}`];
      const [status, payload] = fn ? fn(body, req) : [404, { error: { message: `no route ${req.method} ${path}` } }];
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    });
  });
  await new Promise((r) => gateway.listen(0, "127.0.0.1", r));
}

beforeEach(() => {
  routes = {};
  requests.length = 0;
});

const last = () => requests.at(-1);

// ---------- MCP client ----------

let client;

// One setup hook so the gateway is listening before the server is spawned.
before(async () => {
  await startGateway();
  client = new Client({ name: "mcp-server-test", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [SERVER],
      // Explicit env wins over any local .env file, so tests never reach a real gateway.
      env: {
        ...process.env,
        OMNIROUTE_BASE_URL: `http://127.0.0.1:${gateway.address().port}/v1`,
        OMNIROUTE_API_KEY: API_KEY,
      },
      stderr: "ignore",
    }),
  );
});

after(async () => {
  await client?.close();
  gateway.closeAllConnections();
  await new Promise((r) => gateway.close(r));
});

const call = (name, args) => client.callTool({ name, arguments: args });
const textOf = (result) => result.content.map((c) => c.text ?? "").join("");

// ---------- tool listing ----------

describe("tools/list", () => {
  test("exposes every tool with its required inputs", async () => {
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    const expected = {
      list_models: [],
      chat: ["model", "prompt"],
      embed: ["model", "input"],
      similarity: ["model", "query", "candidates"],
      generate_image: ["model", "prompt"],
    };
    assert.deepEqual(Object.keys(byName).sort(), Object.keys(expected).sort());
    for (const [name, required] of Object.entries(expected)) {
      assert.ok(byName[name].description, `${name} has a description`);
      assert.deepEqual((byName[name].inputSchema.required ?? []).sort(), required.sort(), `${name} required inputs`);
    }
  });

  test("talks to the configured gateway with the configured key", async () => {
    route("GET /v1/models", () => [200, { data: [] }]);
    await call("list_models", {});
    assert.equal(last().headers.authorization, `Bearer ${API_KEY}`);
  });
});

// ---------- list_models ----------

describe("list_models", () => {
  test("lists ids and formats pricing when known", async () => {
    route("GET /v1/models", () => [
      200,
      { data: [{ id: "cc/claude-sonnet-4-6", pricing: { input: 3, output: 15 } }, { id: "auto/best-free" }] },
    ]);
    const r = await call("list_models", {});
    assert.equal(r.isError, undefined);
    assert.equal(textOf(r), "cc/claude-sonnet-4-6 — $3/$15 per 1M tokens\nauto/best-free");
  });

  test("passes search and limit to the gateway as q and limit", async () => {
    route("GET /v1/models", () => [200, { data: [] }]);
    await call("list_models", { search: "claude", limit: 5 });
    assert.equal(last().url, "/v1/models?q=claude&limit=5");
  });

  test("says so when nothing matches", async () => {
    route("GET /v1/models", () => [200, { data: [] }]);
    assert.equal(textOf(await call("list_models", { search: "nope" })), "No models found.");
  });

  test("returns gateway errors as tool errors", async () => {
    route("GET /v1/models", () => [401, { error: { message: "Authentication required" } }]);
    const r = await call("list_models", {});
    assert.equal(r.isError, true);
    assert.equal(textOf(r), "Error: OmniRoute 401: Authentication required");
  });
});

// ---------- chat ----------

const completion = (content, extra = {}) => ({
  id: "c1",
  model: "openai/gpt-oss-120b",
  choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
  usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
  ...extra,
});

describe("chat", () => {
  test("sends the prompt and returns the reply with a usage footer", async () => {
    route("POST /v1/chat/completions", () => [200, completion("Hello there.")]);
    const r = await call("chat", { model: "auto/best-free", prompt: "hi" });
    assert.equal(textOf(r), "Hello there.\n\n[model: openai/gpt-oss-120b, tokens: 7]");
    assert.deepEqual(last().body, {
      model: "auto/best-free",
      messages: [{ role: "user", content: "hi" }],
      stream: false,
    });
  });

  test("puts the system prompt first and forwards temperature and max_tokens", async () => {
    route("POST /v1/chat/completions", () => [200, completion("ok")]);
    await call("chat", { model: "m", prompt: "hi", system: "Be brief.", temperature: 0.3, max_tokens: 50 });
    assert.deepEqual(last().body.messages, [
      { role: "system", content: "Be brief." },
      { role: "user", content: "hi" },
    ]);
    assert.equal(last().body.temperature, 0.3);
    assert.equal(last().body.max_tokens, 50);
  });

  test("omits the footer when the gateway reports no usage", async () => {
    route("POST /v1/chat/completions", () => [200, completion("plain", { usage: undefined })]);
    assert.equal(textOf(await call("chat", { model: "m", prompt: "hi" })), "plain");
  });

  test("handles a null message content", async () => {
    route("POST /v1/chat/completions", () => [200, completion(null, { usage: undefined })]);
    const r = await call("chat", { model: "m", prompt: "hi" });
    assert.equal(r.isError, undefined);
    assert.equal(textOf(r), "");
  });

  test("returns gateway errors as tool errors", async () => {
    route("POST /v1/chat/completions", () => [402, { error: { message: "credits exhausted" } }]);
    const r = await call("chat", { model: "m", prompt: "hi" });
    assert.equal(r.isError, true);
    assert.equal(textOf(r), "Error: OmniRoute 402: credits exhausted");
  });

  test("rejects a temperature outside 0–2", async () => {
    const r = await call("chat", { model: "m", prompt: "hi", temperature: 5 }).catch((e) => ({ thrown: e }));
    assert.ok(r.thrown || r.isError, "invalid input is refused");
    assert.equal(requests.length, 0, "nothing is sent to the gateway");
  });
});

// ---------- embed ----------

/** Gateway route that embeds each input as the vector produced by vecFor(text, i). */
function embeddingsRoute(vecFor, { reverse = false } = {}) {
  route("POST /v1/embeddings", (body) => {
    const inputs = Array.isArray(body.input) ? body.input : [body.input];
    const data = inputs.map((t, i) => ({ index: i, embedding: vecFor(t, i) }));
    return [200, { data: reverse ? data.reverse() : data }];
  });
}

describe("embed", () => {
  test("returns a short summary by default, not the raw vector", async () => {
    embeddingsRoute(() => [0.6, 0.8, 0, 0, 0, 0.123456]);
    const r = await call("embed", { model: "emb", input: "The cat sat on the mat." });
    assert.equal(
      textOf(r),
      'model: emb\n[0] "The cat sat on the mat." → 6 dims, norm 1.0076, first values ' +
        "[0.6000, 0.8000, 0.0000, 0.0000, 0.0000, …]\n\n(Pass full=true for the raw vectors.)",
    );
    assert.deepEqual(last().body, { model: "emb", input: ["The cat sat on the mat."] });
  });

  test("embeds a list in one request and keeps input order even if the gateway reorders", async () => {
    embeddingsRoute((_t, i) => [i + 1, 0], { reverse: true });
    const r = await call("embed", { model: "emb", input: ["first", "second", "third"] });
    const lines = textOf(r).split("\n").filter((l) => l.startsWith("["));
    assert.equal(requests.length, 1);
    assert.match(lines[0], /^\[0\] "first" .*first values \[1\.0000/);
    assert.match(lines[1], /^\[1\] "second" .*first values \[2\.0000/);
    assert.match(lines[2], /^\[2\] "third" .*first values \[3\.0000/);
  });

  test("truncates long input labels in the summary", async () => {
    embeddingsRoute(() => [1]);
    const long = "x".repeat(100);
    const r = await call("embed", { model: "emb", input: long });
    assert.ok(textOf(r).includes(`"${"x".repeat(57)}..."`));
  });

  test("full=true returns the raw vector for a single input", async () => {
    embeddingsRoute(() => [0.1, 0.2, 0.3]);
    const r = await call("embed", { model: "emb", input: "hi", full: true });
    assert.deepEqual(JSON.parse(textOf(r)), [0.1, 0.2, 0.3]);
  });

  test("full=true returns one vector per input for a list", async () => {
    embeddingsRoute((_t, i) => [i, i]);
    const r = await call("embed", { model: "emb", input: ["a", "b"], full: true });
    assert.deepEqual(JSON.parse(textOf(r)), [
      [0, 0],
      [1, 1],
    ]);
  });

  test("errors when the gateway returns the wrong number of embeddings", async () => {
    route("POST /v1/embeddings", () => [200, { data: [{ index: 0, embedding: [1] }] }]);
    const r = await call("embed", { model: "emb", input: ["a", "b"] });
    assert.equal(r.isError, true);
    assert.equal(textOf(r), "Error: Expected 2 embeddings, got 1");
  });

  test("returns gateway errors as tool errors", async () => {
    route("POST /v1/embeddings", () => [410, { error: { message: "model retired" } }]);
    const r = await call("embed", { model: "old", input: "hi" });
    assert.equal(r.isError, true);
    assert.equal(textOf(r), "Error: OmniRoute 410: model retired");
  });
});

// ---------- similarity ----------

describe("similarity", () => {
  // 2-D vectors make cosine similarity easy to check by hand.
  const VECS = { query: [1, 0], same: [2, 0], diagonal: [1, 1], orthogonal: [0, 1], opposite: [-1, 0], zero: [0, 0] };

  test("ranks candidates by cosine similarity with correct scores", async () => {
    embeddingsRoute((t) => VECS[t]);
    const r = await call("similarity", {
      model: "emb",
      query: "query",
      candidates: ["orthogonal", "opposite", "same", "diagonal"],
    });
    assert.equal(
      textOf(r),
      "model: emb\nquery: query\n\n" +
        "1. 1.0000  [2] same\n" +
        "2. 0.7071  [3] diagonal\n" +
        "3. 0.0000  [0] orthogonal\n" +
        "4. -1.0000  [1] opposite",
    );
  });

  test("embeds query and candidates in a single request, query first", async () => {
    embeddingsRoute((t) => VECS[t]);
    await call("similarity", { model: "emb", query: "query", candidates: ["same", "diagonal"] });
    assert.equal(requests.length, 1);
    assert.deepEqual(last().body.input, ["query", "same", "diagonal"]);
  });

  test("top_k keeps only the best matches", async () => {
    embeddingsRoute((t) => VECS[t]);
    const r = await call("similarity", {
      model: "emb",
      query: "query",
      candidates: ["orthogonal", "same", "diagonal"],
      top_k: 2,
    });
    const ranks = textOf(r).split("\n").filter((l) => /^\d+\./.test(l));
    assert.deepEqual(ranks, ["1. 1.0000  [1] same", "2. 0.7071  [2] diagonal"]);
  });

  test("scores a zero vector as 0 instead of NaN", async () => {
    embeddingsRoute((t) => VECS[t]);
    const r = await call("similarity", { model: "emb", query: "query", candidates: ["zero"] });
    assert.ok(textOf(r).endsWith("1. 0.0000  [0] zero"));
  });

  test("returns gateway errors as tool errors", async () => {
    route("POST /v1/embeddings", () => [500, { error: { message: "boom" } }]);
    const r = await call("similarity", { model: "emb", query: "q", candidates: ["a"] });
    assert.equal(r.isError, true);
    assert.equal(textOf(r), "Error: OmniRoute 500: boom");
  });
});

// ---------- generate_image ----------

const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const IMAGES = {
  "image/png": b64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]),
  "image/jpeg": b64([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 0]),
  "image/webp": b64([...Buffer.from("RIFF"), 0x24, 0, 0, 0, ...Buffer.from("WEBPVP8 ")]),
  "image/gif": b64([...Buffer.from("GIF89a"), 1, 0, 1, 0, 0, 0]),
};

describe("generate_image", () => {
  for (const [mime, data] of Object.entries(IMAGES)) {
    test(`returns base64 ${mime} as image content with the right MIME type`, async () => {
      route("POST /v1/images/generations", () => [200, { data: [{ b64_json: data }] }]);
      const r = await call("generate_image", { model: "img", prompt: "a fox" });
      assert.deepEqual(r.content, [{ type: "image", data, mimeType: mime }]);
    });
  }

  test("returns URLs as text, and a placeholder when an item has neither", async () => {
    route("POST /v1/images/generations", () => [200, { data: [{ url: "https://img.example/1.png" }, {}] }]);
    const r = await call("generate_image", { model: "img", prompt: "a fox" });
    assert.deepEqual(r.content, [
      { type: "text", text: "https://img.example/1.png" },
      { type: "text", text: "(no url)" },
    ]);
  });

  test("sends size only when given", async () => {
    route("POST /v1/images/generations", () => [200, { data: [] }]);
    await call("generate_image", { model: "img", prompt: "a fox" });
    assert.deepEqual(last().body, { model: "img", prompt: "a fox" });
    await call("generate_image", { model: "img", prompt: "a fox", size: "512x512" });
    assert.deepEqual(last().body, { model: "img", prompt: "a fox", size: "512x512" });
  });

  test("returns gateway errors as tool errors", async () => {
    route("POST /v1/images/generations", () => [504, { error: { message: "Horde queue is too long" } }]);
    const r = await call("generate_image", { model: "img", prompt: "a fox" });
    assert.equal(r.isError, true);
    assert.equal(textOf(r), "Error: OmniRoute 504: Horde queue is too long");
  });
});
