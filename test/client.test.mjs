// Unit tests for OmniRouteClient (dist/client.js) using Node's built-in test runner.
// Each test talks to a throwaway local HTTP server, so real fetch/streaming code paths run
// without needing an OmniRoute instance.
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { OmniRouteClient, OmniRouteError } from "../dist/client.js";

// ---------- fake gateway ----------

let server;
let baseUrl;
let handler; // (req, body, res) => void — set per test
const requests = []; // every request the fake gateway received

before(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const parsed = body ? JSON.parse(body) : undefined;
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: parsed });
      handler(req, parsed, res);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

beforeEach(() => {
  requests.length = 0;
  handler = (_req, _body, res) => json(res, 200, {});
});

function json(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

const last = () => requests.at(-1);
const client = (opts = {}) => new OmniRouteClient({ baseUrl, apiKey: "sk-test", ...opts });

/** Run fn with OMNIROUTE_* env vars set (or removed when undefined), restoring them afterwards. */
function withEnv(vars, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const NO_ENV = { OMNIROUTE_BASE_URL: undefined, OMNIROUTE_API_KEY: undefined, OMNIROUTE_TIMEOUT_MS: undefined };

// ---------- configuration ----------

describe("configuration", () => {
  test("defaults to the local OmniRoute URL", () => {
    withEnv(NO_ENV, () => {
      assert.equal(new OmniRouteClient().baseUrl, "http://localhost:20128/v1");
    });
  });

  test("reads base URL from OMNIROUTE_BASE_URL", () => {
    withEnv({ ...NO_ENV, OMNIROUTE_BASE_URL: "http://gw.example:9000/v1" }, () => {
      assert.equal(new OmniRouteClient().baseUrl, "http://gw.example:9000/v1");
    });
  });

  test("explicit config overrides env vars", () => {
    withEnv({ ...NO_ENV, OMNIROUTE_BASE_URL: "http://from-env/v1" }, () => {
      assert.equal(new OmniRouteClient({ baseUrl: "http://explicit/v1" }).baseUrl, "http://explicit/v1");
    });
  });

  test("strips trailing slashes from the base URL", async () => {
    handler = (_q, _b, res) => json(res, 200, { data: [] });
    await client({ baseUrl: `${baseUrl}///` }).listModels();
    assert.equal(last().url, "/v1/models");
  });

  test("uses OMNIROUTE_API_KEY from env when no key is passed", async () => {
    handler = (_q, _b, res) => json(res, 200, { data: [] });
    await withEnv({ ...NO_ENV, OMNIROUTE_API_KEY: "sk-from-env" }, () => new OmniRouteClient({ baseUrl }).listModels());
    assert.equal(last().headers.authorization, "Bearer sk-from-env");
  });
});

// ---------- headers ----------

describe("headers", () => {
  test("sends bearer auth and JSON content type", async () => {
    handler = (_q, _b, res) => json(res, 200, { data: [] });
    await client().listModels();
    assert.equal(last().headers.authorization, "Bearer sk-test");
    assert.equal(last().headers["content-type"], "application/json");
  });

  test("omits Authorization when there is no API key", async () => {
    handler = (_q, _b, res) => json(res, 200, { data: [] });
    await withEnv(NO_ENV, () => new OmniRouteClient({ baseUrl }).listModels());
    assert.equal(last().headers.authorization, undefined);
  });
});

// ---------- listModels ----------

describe("listModels", () => {
  test("returns the data array", async () => {
    const data = [{ id: "cc/claude-sonnet-4-6", pricing: { input: 3, output: 15 } }, { id: "auto/best-free" }];
    handler = (_q, _b, res) => json(res, 200, { object: "list", data });
    assert.deepEqual(await client().listModels(), data);
    assert.equal(last().method, "GET");
  });

  test("encodes filter params as a query string", async () => {
    handler = (_q, _b, res) => json(res, 200, { data: [] });
    await client().listModels({ q: "claude sonnet", limit: 5 });
    assert.equal(last().url, "/v1/models?q=claude+sonnet&limit=5");
  });

  test("returns [] when the response has no data field", async () => {
    handler = (_q, _b, res) => json(res, 200, { object: "list" });
    assert.deepEqual(await client().listModels(), []);
  });
});

// ---------- chat ----------

describe("chat", () => {
  test("POSTs the request with stream:false and returns the completion", async () => {
    const completion = {
      id: "chatcmpl-1",
      model: "auto/best-free",
      choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    };
    handler = (_q, _b, res) => json(res, 200, completion);
    const req = { model: "auto/best-free", messages: [{ role: "user", content: "hello" }], temperature: 0.2 };

    assert.deepEqual(await client().chat(req), completion);
    assert.equal(last().method, "POST");
    assert.equal(last().url, "/v1/chat/completions");
    assert.deepEqual(last().body, { ...req, stream: false });
  });

  test("forces stream:false even if the caller passes stream:true", async () => {
    handler = (_q, _b, res) => json(res, 200, { choices: [] });
    await client().chat({ model: "m", messages: [], stream: true });
    assert.equal(last().body.stream, false);
  });
});

// ---------- chatStream ----------

/** Fake gateway that streams the given raw chunks, pausing between them so they arrive separately. */
function streamChunks(chunks) {
  return async (_q, _b, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const c of chunks) {
      res.write(c);
      await sleep(5);
    }
    res.end();
  };
}

const sse = (content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;

async function collect(gen) {
  const out = [];
  for await (const x of gen) out.push(x);
  return out;
}

describe("chatStream", () => {
  test("yields content deltas in order and sends stream:true", async () => {
    handler = streamChunks([sse("Hello"), sse(", "), sse("world"), "data: [DONE]\n\n"]);
    const parts = await collect(client().chatStream({ model: "m", messages: [{ role: "user", content: "hi" }] }));
    assert.deepEqual(parts, ["Hello", ", ", "world"]);
    assert.equal(last().body.stream, true);
    assert.equal(last().headers.accept, "text/event-stream");
  });

  test("reassembles events split across network chunks", async () => {
    const full = sse("split") + sse("events");
    handler = streamChunks([full.slice(0, 7), full.slice(7, 30), full.slice(30), "data: [DONE]\n\n"]);
    assert.deepEqual(await collect(client().chatStream({ model: "m", messages: [] })), ["split", "events"]);
  });

  test("ignores comments, keep-alives, empty and role-only deltas, and bad JSON", async () => {
    handler = streamChunks([
      ": keep-alive\n\n",
      "event: ping\n\n",
      `data: ${JSON.stringify({ choices: [{ delta: { role: "assistant" } }] })}\n\n`,
      "data: {not json}\n\n",
      sse(""),
      sse("ok"),
      "data: [DONE]\n\n",
    ]);
    assert.deepEqual(await collect(client().chatStream({ model: "m", messages: [] })), ["ok"]);
  });

  test("stops at [DONE] and ignores anything after it", async () => {
    handler = streamChunks([sse("a"), "data: [DONE]\n\n", sse("after-done")]);
    assert.deepEqual(await collect(client().chatStream({ model: "m", messages: [] })), ["a"]);
  });

  test("ends cleanly when the stream closes without [DONE]", async () => {
    handler = streamChunks([sse("x"), sse("y")]);
    assert.deepEqual(await collect(client().chatStream({ model: "m", messages: [] })), ["x", "y"]);
  });

  test("throws OmniRouteError before yielding when the request fails", async () => {
    handler = (_q, _b, res) => json(res, 402, { error: { message: "credits exhausted" } });
    await assert.rejects(collect(client().chatStream({ model: "m", messages: [] })), {
      name: "OmniRouteError",
      status: 402,
      message: "OmniRoute 402: credits exhausted",
    });
  });
});

// ---------- embeddings & images ----------

describe("embeddings", () => {
  test("POSTs model and a single input", async () => {
    const payload = { data: [{ index: 0, embedding: [0.1, 0.2] }] };
    handler = (_q, _b, res) => json(res, 200, payload);
    assert.deepEqual(await client().embeddings("emb-model", "hello"), payload);
    assert.equal(last().url, "/v1/embeddings");
    assert.deepEqual(last().body, { model: "emb-model", input: "hello" });
  });

  test("passes an array input through unchanged", async () => {
    handler = (_q, _b, res) => json(res, 200, { data: [] });
    await client().embeddings("emb-model", ["a", "b"]);
    assert.deepEqual(last().body.input, ["a", "b"]);
  });
});

describe("generateImage", () => {
  test("POSTs model, prompt and options", async () => {
    const payload = { data: [{ b64_json: "AAAA" }] };
    handler = (_q, _b, res) => json(res, 200, payload);
    assert.deepEqual(await client().generateImage("img-model", "a fox", { size: "1024x1024", n: 2 }), payload);
    assert.equal(last().url, "/v1/images/generations");
    assert.deepEqual(last().body, { model: "img-model", prompt: "a fox", size: "1024x1024", n: 2 });
  });

  test("sends only model and prompt when no options are given", async () => {
    handler = (_q, _b, res) => json(res, 200, { data: [] });
    await client().generateImage("img-model", "a fox");
    assert.deepEqual(last().body, { model: "img-model", prompt: "a fox" });
  });
});

// ---------- errors ----------

describe("errors", () => {
  test("uses error.message from a JSON error body and keeps status and body", async () => {
    const body = { error: { message: "Authentication required", type: "invalid_api_key" } };
    handler = (_q, _b, res) => json(res, 401, body);
    const err = await client().listModels().catch((e) => e);
    assert.ok(err instanceof OmniRouteError);
    assert.equal(err.message, "OmniRoute 401: Authentication required");
    assert.equal(err.status, 401);
    assert.deepEqual(err.body, body);
  });

  test("falls back to the raw text body when the error is not JSON", async () => {
    handler = (_q, _b, res) => {
      res.writeHead(502, { "content-type": "text/plain" });
      res.end("Bad Gateway from upstream");
    };
    await assert.rejects(client().listModels(), {
      name: "OmniRouteError",
      status: 502,
      message: "OmniRoute 502: Bad Gateway from upstream",
      body: "Bad Gateway from upstream",
    });
  });

  test("falls back to the status text when a JSON error has no message", async () => {
    handler = (_q, _b, res) => json(res, 500, { error: {} });
    await assert.rejects(client().listModels(), { status: 500, message: "OmniRoute 500: Internal Server Error" });
  });

  test("wraps connection failures with the URL and no status", async () => {
    // Port 9 (discard) on localhost is not listening, so the connection is refused.
    const err = await new OmniRouteClient({ baseUrl: "http://127.0.0.1:9/v1" }).listModels().catch((e) => e);
    assert.ok(err instanceof OmniRouteError);
    assert.equal(err.status, undefined);
    assert.match(err.message, /^Could not reach OmniRoute at http:\/\/127\.0\.0\.1:9\/v1\/models/);
  });

  test("times out slow requests using timeoutMs", async () => {
    handler = () => {}; // never respond
    const started = Date.now();
    const err = await client({ timeoutMs: 100 }).listModels().catch((e) => e);
    assert.ok(err instanceof OmniRouteError);
    assert.match(err.message, /Could not reach OmniRoute/);
    assert.ok(Date.now() - started < 2000, "should give up quickly");
  });
});
