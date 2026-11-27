/**
 * Minimal, dependency-free client for the OmniRoute AI gateway.
 * OmniRoute exposes an OpenAI-compatible API (default http://localhost:20128/v1).
 */

export interface OmniRouteConfig {
  /** Base URL including /v1, e.g. http://localhost:20128/v1 */
  baseUrl?: string;
  /** API key created in OmniRoute Dashboard → API Keys */
  apiKey?: string;
  /** Request timeout in milliseconds (default 120s) */
  timeoutMs?: number;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  max_tokens?: number;
  [extra: string]: unknown;
}

export interface ModelInfo {
  id: string;
  object?: string;
  owned_by?: string;
  pricing?: { prompt?: string; completion?: string; input?: number; output?: number };
  [extra: string]: unknown;
}

export interface ChatCompletion {
  id: string;
  model: string;
  choices: { index: number; message: { role: string; content: string | null }; finish_reason: string | null }[];
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
}

export class OmniRouteError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = "OmniRouteError";
  }
}

/**
 * Load a .env file if present (Node >= 21 built-in). Looks in the current directory,
 * then the project root (one level above dist/), so MCP clients can launch the server
 * from any working directory without putting the API key in their config.
 */
export function loadEnv(): void {
  const candidates = [".env", new URL("../.env", import.meta.url)];
  for (const path of candidates) {
    try {
      process.loadEnvFile(path);
      return;
    } catch {
      // not found — try the next location
    }
  }
}

export class OmniRouteClient {
  readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;

  constructor(config: OmniRouteConfig = {}) {
    this.baseUrl = (config.baseUrl ?? process.env.OMNIROUTE_BASE_URL ?? "http://localhost:20128/v1").replace(/\/+$/, "");
    this.apiKey = config.apiKey ?? process.env.OMNIROUTE_API_KEY;
    this.timeoutMs = config.timeoutMs ?? Number(process.env.OMNIROUTE_TIMEOUT_MS ?? 120_000);
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const h: Record<string, string> = { "Content-Type": "application/json", ...extra };
    if (this.apiKey) h.Authorization = `Bearer ${this.apiKey}`;
    return h;
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const url = `${this.baseUrl}${path}`;
    let res: Response;
    try {
      res = await fetch(url, {
        ...init,
        headers: this.headers(init.headers as Record<string, string> | undefined),
        signal: init.signal ?? AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new OmniRouteError(`Could not reach OmniRoute at ${url}: ${(err as Error).message}`);
    }
    if (!res.ok) {
      const text = await res.text();
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {
        /* keep text */
      }
      const msg =
        (body as { error?: { message?: string } })?.error?.message ?? (typeof body === "string" ? body : res.statusText);
      throw new OmniRouteError(`OmniRoute ${res.status}: ${msg}`, res.status, body);
    }
    return res;
  }

  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    return (await this.request(path, init)).json() as Promise<T>;
  }

  /** GET /v1/models — supports OmniRoute filters like q, capability, kind, limit. */
  async listModels(params: Record<string, string | number> = {}): Promise<ModelInfo[]> {
    const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
    const res = await this.json<{ data: ModelInfo[] }>(`/models${qs ? `?${qs}` : ""}`);
    return res.data ?? [];
  }

  /** POST /v1/chat/completions (non-streaming). */
  async chat(req: ChatRequest): Promise<ChatCompletion> {
    return this.json<ChatCompletion>("/chat/completions", {
      method: "POST",
      body: JSON.stringify({ ...req, stream: false }),
    });
  }

  /** POST /v1/chat/completions with stream: true — yields content deltas. */
  async *chatStream(req: ChatRequest): AsyncGenerator<string> {
    const res = await this.request("/chat/completions", {
      method: "POST",
      body: JSON.stringify({ ...req, stream: true }),
      headers: { Accept: "text/event-stream" },
    });
    if (!res.body) return;
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") return;
        try {
          const delta = JSON.parse(data)?.choices?.[0]?.delta?.content;
          if (delta) yield delta as string;
        } catch {
          /* ignore keep-alives / partial lines */
        }
      }
    }
  }

  /** POST /v1/embeddings */
  async embeddings(model: string, input: string | string[]): Promise<{ data: { embedding: number[]; index: number }[] }> {
    return this.json("/embeddings", { method: "POST", body: JSON.stringify({ model, input }) });
  }

  /** POST /v1/images/generations */
  async generateImage(
    model: string,
    prompt: string,
    opts: { size?: string; n?: number } = {},
  ): Promise<{ data: { url?: string; b64_json?: string }[] }> {
    return this.json("/images/generations", { method: "POST", body: JSON.stringify({ model, prompt, ...opts }) });
  }
}
