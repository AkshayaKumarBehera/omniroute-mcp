# OmniRoute MCP

[![Build](https://github.com/AkshayaKumarBehera/omniroute-mcp/actions/workflows/build.yml/badge.svg)](https://github.com/AkshayaKumarBehera/omniroute-mcp/actions/workflows/build.yml)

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
npm run cli -- models gpt             # filter by text
npm run cli -- chat openai/gpt-4.1-mini "Explain MCP in one line"   # streamed reply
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

The server speaks MCP over stdio, so any MCP client can use it. Run the setup steps above (`npm install`, `.env`, `npm run build`), then register it in your client's MCP configuration:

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

This repository also includes a project-level `.mcp.json`, read by clients that support project MCP configuration. It finds the server through `git rev-parse --show-toplevel`, so it works in any clone location on macOS/Linux, and it reads `OMNIROUTE_API_KEY` from the project's `.env`, so no secret goes in the config.

## Library

```ts
import { OmniRouteClient } from "./dist/client.js";
const client = new OmniRouteClient({ apiKey: process.env.OMNIROUTE_API_KEY });
const res = await client.chat({ model: "openai/gpt-4.1-mini", messages: [{ role: "user", content: "Hi" }] });
```

The model id is `<provider>/<model>`, for example `openai/gpt-4.1-mini`. You can also pass a saved combo name such as `shared-free`.

## Related projects

These repositories together make up an agentic commerce suite: a commerce platform, storefronts, an SAP Commerce integration, and AI assistants that shop through governed APIs.

| Repository | What it is |
|---|---|
| [EComProject](https://github.com/AkshayaKumarBehera/EComProject) | Headless, multi-store, multi-country commerce platform (Spring Boot, Angular, PostgreSQL) with REST and GraphQL APIs |
| [sap-commerce-customisations](https://github.com/AkshayaKumarBehera/sap-commerce-customisations) | SAP Commerce 2211 extensions and an agentic storefront service over OCC |
| [akkicsb2c](https://github.com/AkshayaKumarBehera/akkicsb2c) | B2C Composable Storefront (Spartacus 2211) with an AI shopping assistant |
| [akkicsb2b](https://github.com/AkshayaKumarBehera/akkicsb2b) | B2B Composable Storefront (Spartacus 2211) with an AI buying assistant |
| [omniroute-mcp](https://github.com/AkshayaKumarBehera/omniroute-mcp) | TypeScript client, CLI and MCP server for the OmniRoute AI gateway |
| [akkiai-streamlit-chatbot](https://github.com/AkshayaKumarBehera/akkiai-streamlit-chatbot) | Multi-user Streamlit chatbot with persistent Postgres chat history |

## Author

**Akshaya Kumar Behera**, Full Stack and Enterprise Commerce Architect (Java, Angular, SAP Commerce). [GitHub profile](https://github.com/AkshayaKumarBehera)

## License

Released under the [MIT License](LICENSE). Copyright © 2026 Akshaya Kumar Behera.
You may use, copy, modify and distribute the code, as long as the copyright and licence notice are kept.
