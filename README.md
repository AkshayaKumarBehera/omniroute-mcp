# OmniRoute MCP

[![Build](https://github.com/Infiwares-Pvt-Ltd/omniroute-mcp/actions/workflows/build.yml/badge.svg)](https://github.com/Infiwares-Pvt-Ltd/omniroute-mcp/actions/workflows/build.yml)

A TypeScript client, CLI and **MCP server** for the [OmniRoute](https://github.com/diegosouzapw/OmniRoute) AI gateway. OmniRoute serves an OpenAI-compatible API, by default at `http://localhost:20128/v1`.

## Setup

```bash
npm install
cp .env.example .env     # then set OMNIROUTE_API_KEY (OmniRoute Dashboard → API Keys)
npm run build
```

## Tests

```bash
npm run build && npm test   # client, MCP tool and CLI tests (node:test, local fake gateway) + smoke test
```

No OmniRoute instance or API key is needed.

```bash
npm run coverage            # same tests with c8 coverage; HTML report in coverage/lcov-report/index.html
```

CI shows a coverage table on each run's summary page and uploads the full report as the `coverage-report` artifact.

## CLI

```bash
npm run cli -- models                 # list models and combos
npm run cli -- models claude          # filter by text
npm run cli -- chat cc/claude-sonnet-4-6 "Explain MCP in one line"   # streamed reply
npm run cli -- embed nebius/Qwen/Qwen3-Embedding-8B "hello world"
```

## MCP server

| Tool | What it does |
|---|---|
| `list_models` | List models and combos, with optional text filter |
| `chat` | Chat completion (model id or combo such as `auto/best-free`) |
| `embed` | Embed one or more texts. Returns a short summary by default; pass `full: true` for the raw vectors |
| `similarity` | Rank candidate texts by cosine similarity to a query (semantic search) |
| `generate_image` | Generate images; returns image content with the correct MIME type |

This repo registers the server for Claude Code in `.mcp.json`. After cloning, run the setup steps above (`npm install`, `.env`, `npm run build`) and open Claude Code anywhere inside the repo; approve the `omniroute` server when prompted. The config finds the server through `git rev-parse --show-toplevel`, so it works in any clone location on macOS/Linux. The server reads `OMNIROUTE_API_KEY` from the project's `.env`, so no secret goes in the config.

To add it to Claude Code outside this repo:

```bash
claude mcp add omniroute -e OMNIROUTE_API_KEY=sk-... -- node /absolute/path/to/dist/mcp-server.js
```

Or add it to Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "omniroute": {
      "command": "node",
      "args": ["/absolute/path/to/dist/mcp-server.js"],
      "env": { "OMNIROUTE_API_KEY": "sk-...", "OMNIROUTE_BASE_URL": "http://localhost:20128/v1" }
    }
  }
}
```

## Library

```ts
import { OmniRouteClient } from "./dist/client.js";
const client = new OmniRouteClient({ apiKey: process.env.OMNIROUTE_API_KEY });
const res = await client.chat({ model: "cc/claude-sonnet-4-6", messages: [{ role: "user", content: "Hi" }] });
```

The model id is `<provider>/<model>`, for example `cc/claude-sonnet-4-6`. You can also pass a saved combo name such as `shared-free`.
