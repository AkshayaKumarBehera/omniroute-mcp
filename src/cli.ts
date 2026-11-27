#!/usr/bin/env node
import { OmniRouteClient, OmniRouteError, loadEnv } from "./client.js";

loadEnv();

const USAGE = `Usage:
  omniroute-cli models [search]               List available models (optional text filter)
  omniroute-cli chat <model> <prompt...>      Send a prompt (streams the reply)
  omniroute-cli embed <model> <text...>       Create an embedding and print its size

Env: OMNIROUTE_BASE_URL (default http://localhost:20128/v1), OMNIROUTE_API_KEY`;

async function main(): Promise<void> {
  const [cmd, ...args] = process.argv.slice(2);
  const client = new OmniRouteClient();

  switch (cmd) {
    case "models": {
      const models = await client.listModels(args[0] ? { q: args[0] } : {});
      for (const m of models) {
        const price = m.pricing?.input != null ? `  ($${m.pricing.input}/$${m.pricing.output} per 1M tok)` : "";
        console.log(`${m.id}${price}`);
      }
      console.error(`\n${models.length} model(s) from ${client.baseUrl}`);
      break;
    }
    case "chat": {
      const [model, ...words] = args;
      if (!model || words.length === 0) throw new Error("chat needs <model> and <prompt>");
      for await (const delta of client.chatStream({ model, messages: [{ role: "user", content: words.join(" ") }] })) {
        process.stdout.write(delta);
      }
      process.stdout.write("\n");
      break;
    }
    case "embed": {
      const [model, ...words] = args;
      if (!model || words.length === 0) throw new Error("embed needs <model> and <text>");
      const res = await client.embeddings(model, words.join(" "));
      const vec = res.data[0]?.embedding ?? [];
      console.log(`dimensions: ${vec.length}\nfirst values: ${vec.slice(0, 5).join(", ")}`);
      break;
    }
    default:
      console.log(USAGE);
      process.exitCode = cmd ? 1 : 0;
  }
}

main().catch((err) => {
  console.error(err instanceof OmniRouteError ? err.message : err);
  process.exitCode = 1;
});
