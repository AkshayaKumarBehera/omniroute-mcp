// Tests for the CLI (dist/cli.js). Each test runs the CLI as a real child process against a
// throwaway local HTTP "gateway" and checks stdout, stderr, exit code and what was sent.
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const API_KEY = "sk-cli-test";

// ---------- fake gateway ----------

let gateway;
let gatewayUrl;
let routes;
const requests = [];

const route = (key, fn) => (routes[key] = fn);
const last = () => requests.at(-1);

before(async () => {
  gateway = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : undefined;
      const p = req.url.split("?")[0];
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const fn = routes[`${req.method} ${p}`];
      if (!fn) {
        res.writeHead(404, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: { message: `no route ${req.method} ${p}` } }));
      }
      fn(body, res);
    });
  });
  await new Promise((r) => gateway.listen(0, "127.0.0.1", r));
  gatewayUrl = `http://127.0.0.1:${gateway.address().port}/v1`;
});

after(async () => {
  gateway.closeAllConnections();
  await new Promise((r) => gateway.close(r));
});

beforeEach(() => {
  routes = {};
  requests.length = 0;
});

function json(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

// ---------- running the CLI ----------

/**
 * Run the CLI asynchronously (the fake gateway lives in this process, so it must not block).
 * Explicit OMNIROUTE_* vars take precedence over any .env file the CLI loads.
 */
function cli(args, { env = { OMNIROUTE_BASE_URL: gatewayUrl, OMNIROUTE_API_KEY: API_KEY }, cwd } = {}) {
  const baseEnv = { ...process.env };
  for (const k of Object.keys(baseEnv)) if (k.startsWith("OMNIROUTE_")) delete baseEnv[k];
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { env: { ...baseEnv, ...env }, cwd, timeout: 15000 }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code ?? 1) : 0, stdout, stderr });
    });
  });
}

// ---------- usage ----------

describe("usage", () => {
  test("prints usage and exits 0 with no command", async () => {
    const r = await cli([]);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /^Usage:/);
    assert.match(r.stdout, /omniroute-cli models/);
    assert.match(r.stdout, /omniroute-cli chat/);
    assert.match(r.stdout, /omniroute-cli embed/);
    assert.equal(requests.length, 0);
  });

  test("prints usage and exits 1 for an unknown command", async () => {
    const r = await cli(["frobnicate"]);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /^Usage:/);
  });
});

// ---------- models ----------

describe("models", () => {
  test("prints one model per line with pricing, and a count on stderr", async () => {
    route("GET /v1/models", (_b, res) =>
      json(res, 200, { data: [{ id: "cc/claude-sonnet-4-6", pricing: { input: 3, output: 15 } }, { id: "auto/best-free" }] }),
    );
    const r = await cli(["models"]);
    assert.equal(r.code, 0);
    assert.equal(r.stdout, "cc/claude-sonnet-4-6  ($3/$15 per 1M tok)\nauto/best-free\n");
    assert.equal(r.stderr.trim(), `2 model(s) from ${gatewayUrl}`);
    assert.equal(last().url, "/v1/models");
    assert.equal(last().headers.authorization, `Bearer ${API_KEY}`);
  });

  test("passes a search term as q", async () => {
    route("GET /v1/models", (_b, res) => json(res, 200, { data: [] }));
    const r = await cli(["models", "claude"]);
    assert.equal(r.code, 0);
    assert.equal(last().url, "/v1/models?q=claude");
    assert.match(r.stderr, /0 model\(s\)/);
  });
});

// ---------- chat ----------

describe("chat", () => {
  test("streams the reply to stdout and joins the prompt words", async () => {
    route("POST /v1/chat/completions", (_b, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const w of ["OmniRoute", " ", "works"]) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: w } }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
    const r = await cli(["chat", "auto/best-free", "Reply", "with", "exactly:", "OmniRoute works"]);
    assert.equal(r.code, 0);
    assert.equal(r.stdout, "OmniRoute works\n");
    assert.deepEqual(last().body, {
      model: "auto/best-free",
      messages: [{ role: "user", content: "Reply with exactly: OmniRoute works" }],
      stream: true,
    });
  });

  test("fails with a clear message when the prompt is missing", async () => {
    for (const args of [["chat"], ["chat", "auto/best-free"]]) {
      const r = await cli(args);
      assert.equal(r.code, 1, `exit code for ${args.join(" ")}`);
      assert.match(r.stderr, /chat needs <model> and <prompt>/);
    }
    assert.equal(requests.length, 0);
  });
});

// ---------- embed ----------

describe("embed", () => {
  test("prints dimensions and the first five values", async () => {
    route("POST /v1/embeddings", (_b, res) => json(res, 200, { data: [{ index: 0, embedding: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7] }] }));
    const r = await cli(["embed", "emb-model", "hello", "world"]);
    assert.equal(r.code, 0);
    assert.equal(r.stdout, "dimensions: 7\nfirst values: 0.1, 0.2, 0.3, 0.4, 0.5\n");
    assert.deepEqual(last().body, { model: "emb-model", input: "hello world" });
  });

  test("reports 0 dimensions when the gateway returns no embedding", async () => {
    route("POST /v1/embeddings", (_b, res) => json(res, 200, { data: [] }));
    const r = await cli(["embed", "emb-model", "hi"]);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /^dimensions: 0\n/);
  });

  test("fails with a clear message when the text is missing", async () => {
    const r = await cli(["embed", "emb-model"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /embed needs <model> and <text>/);
    assert.equal(requests.length, 0);
  });
});

// ---------- errors ----------

describe("errors", () => {
  test("prints only the OmniRoute error message and exits 1", async () => {
    route("GET /v1/models", (_b, res) => json(res, 401, { error: { message: "Authentication required" } }));
    const r = await cli(["models"]);
    assert.equal(r.code, 1);
    assert.equal(r.stderr.trim(), "OmniRoute 401: Authentication required");
    assert.equal(r.stdout, "");
  });

  test("reports an unreachable gateway", async () => {
    const r = await cli(["models"], { env: { OMNIROUTE_BASE_URL: "http://127.0.0.1:9/v1", OMNIROUTE_API_KEY: API_KEY } });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /^Could not reach OmniRoute at http:\/\/127\.0\.0\.1:9\/v1\/models/);
  });
});

// ---------- .env loading ----------

describe(".env loading", () => {
  let dir;
  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), "omniroute-cli-"));
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  test("reads OMNIROUTE_BASE_URL and OMNIROUTE_API_KEY from .env in the working directory", async () => {
    writeFileSync(path.join(dir, ".env"), `OMNIROUTE_BASE_URL=${gatewayUrl}\nOMNIROUTE_API_KEY=sk-from-dotenv\n`);
    route("GET /v1/models", (_b, res) => json(res, 200, { data: [{ id: "x" }] }));
    const r = await cli(["models"], { env: {}, cwd: dir });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, "x\n");
    assert.equal(last().headers.authorization, "Bearer sk-from-dotenv");
  });

  test("real environment variables win over .env", async () => {
    writeFileSync(path.join(dir, ".env"), `OMNIROUTE_BASE_URL=${gatewayUrl}\nOMNIROUTE_API_KEY=sk-from-dotenv\n`);
    route("GET /v1/models", (_b, res) => json(res, 200, { data: [] }));
    const r = await cli(["models"], { env: { OMNIROUTE_API_KEY: "sk-from-env" }, cwd: dir });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(last().headers.authorization, "Bearer sk-from-env");
  });
});
