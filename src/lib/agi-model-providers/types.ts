export type AgiModelRoute =
  | "cloudflare-workers-ai"
  | "vercel-gateway"
  | "openai-direct"
  | "gemini-direct"
  | "anthropic-direct"
  | "ollama";

export type AgiNativeTool = {
  /** Wire-safe function name exposed to the model. */
  name: string;
  /** Original Hocker-qualified tool name, e.g. github.get_repo. */
  qualified_name: string;
  description?: string;
  parameters: Record<string, unknown>;
  metadata?: {
    owner_agi?: string | null;
    support_agis?: string[];
    capability_keys?: string[];
  };
};

export type AgiToolCall = {
  id: string;
  name: string;
  qualified_name: string;
  args: Record<string, unknown>;
};

export type AgiToolResult = {
  id: string;
  name: string;
  qualified_name: string;
  result: unknown;
  ok: boolean;
};

export type AgiModelMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type AgiWebCitation = {
  url: string;
  title?: string;
  cited_text?: string;
  start_index?: number;
  end_index?: number;
  provider: "openai" | "gemini" | "anthropic";
};

export type AgiCompletionInput = {
  messages: AgiModelMessage[];
  timeout_ms?: number;
  oidc_token?: string | null;
  exclude_routes?: AgiModelRoute[];
  /** Restrict this one completion to the certified free Workers AI route. */
  free_only?: boolean;
  /** Native function tools selected by Hocker's Capability Fabric. */
  tools?: AgiNativeTool[];
  /** Native tool calls emitted by the previous model turn. */
  tool_calls?: AgiToolCall[];
  /** Results produced by Hocker's tool executor for the previous turn. */
  tool_results?: AgiToolResult[];
  /** Enable provider-native public web search when the capability requires fresh web evidence. */
  web_search?: boolean;
  /** Optional domain allowlist for provider-native search. */
  web_allowed_domains?: string[];
  /** Optional domain blocklist for provider-native search. */
  web_blocked_domains?: string[];
  /** Maximum provider-native search uses where the provider supports it. */
  web_max_uses?: number;
};

export type AgiUsage = {
  tokens_in: number | null;
  tokens_out: number | null;
  total_tokens: number | null;
};

export type AgiProviderAttempt = {
  route: AgiModelRoute;
  configured: boolean;
  ok: boolean;
  error_code?: string;
  latency_ms?: number;
};

export type AgiCompletionResult = {
  route: AgiModelRoute;
  provider: string;
  model: string;
  text: string;
  usage: AgiUsage;
  attempts: AgiProviderAttempt[];
  tool_calls: AgiToolCall[];
  web_citations: AgiWebCitation[];
};

export type AgiProviderResult = Omit<AgiCompletionResult, "attempts">;

export interface AgiModelProvider {
  route: AgiModelRoute;
  configured(input?: { oidc_token?: string | null }): boolean;
  complete(input: AgiCompletionInput): Promise<AgiProviderResult>;
}

export class AgiProviderError extends Error {
  readonly code: string;
  readonly status: number | null;
  readonly fallback_eligible: boolean;

  constructor(message: string, options: { code: string; status?: number | null; fallback_eligible?: boolean }) {
    super(message);
    this.name = "AgiProviderError";
    this.code = options.code;
    this.status = options.status ?? null;
    this.fallback_eligible = options.fallback_eligible ?? true;
  }
}

export function envValue(...names: string[]): string {
  for (const name of names) {
    const value = String(process.env[name] ?? "").trim();
    if (value) return value;
  }
  return "";
}

export function emptyUsage(): AgiUsage {
  return { tokens_in: null, tokens_out: null, total_tokens: null };
}

/**
 * Telemetry is evidence, not an estimate. A missing or malformed count is
 * unknown (null), never zero. PostgreSQL stores tokens_in/tokens_out as
 * nullable integer columns; reject overflow before either runtime persists it.
 * Keep a separately reported total independent: providers can include token
 * categories that the exposed input/output fields do not describe. Do not
 * calculate a total or infer any cost from these counts.
 */
export function normalizeAgiUsage(value: unknown): AgiUsage {
  if (!value || typeof value !== "object" || Array.isArray(value)) return emptyUsage();
  const source = value as Record<string, unknown>;
  const count = (tokenCount: unknown): number | null =>
    typeof tokenCount === "number" && Number.isSafeInteger(tokenCount) &&
    tokenCount >= 0 && tokenCount <= 2_147_483_647
      ? tokenCount
      : null;
  return {
    tokens_in: count(source.tokens_in),
    tokens_out: count(source.tokens_out),
    total_tokens: count(source.total_tokens),
  };
}

/** For adapters that expose only component counts (Anthropic/Ollama), retain
 * their existing derived sum only when both components and the sum are valid.
 * Other adapters retain independent, reported totals via normalizeAgiUsage.
 */
export function deriveAgiUsageFromComponents(tokensIn: unknown, tokensOut: unknown): AgiUsage {
  const usage = normalizeAgiUsage({ tokens_in: tokensIn, tokens_out: tokensOut });
  if (usage.tokens_in === null || usage.tokens_out === null) return usage;
  return normalizeAgiUsage({ ...usage, total_tokens: usage.tokens_in + usage.tokens_out });
}

export function timeoutMs(input: AgiCompletionInput, fallback = 40_000): number {
  return Math.max(5_000, Math.min(input.timeout_ms ?? fallback, 45_000));
}