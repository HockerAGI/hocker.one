export const CF_FREE_ACCOUNT = "e53a864ed398f9d933c88b8a2c68c52b";
export const CF_FREE_GATEWAY = "hocker-agi";
export const CF_FREE_MODEL = "@cf/zai-org/glm-4.7-flash";
export const CF_MAX_OUTPUT_TOKENS = 384;
export const CF_MAX_INPUT_CHARS = 8_000;
export const CF_MAX_MESSAGES = 12;

/** Free-only: no paid model routing or implicit credential fallback. */
export function cloudflareZeroCreditMode(): boolean {
  return process.env.AGI_ZERO_CREDIT_ONLY === "true";
}

/** An account name / Standard usage model is NOT proof of Workers Free. */
export function cloudflareFreeRouteConfigured(): boolean {
  return (cloudflareZeroCreditMode() || process.env.NOVA_CHAT_FREE_ONLY === "true") &&
    process.env.CLOUDFLARE_WORKERS_AI_ENABLED === "true" &&
    process.env.CLOUDFLARE_WORKERS_AI_FREE_PLAN_VERIFIED === "true" &&
    process.env.CLOUDFLARE_ACCOUNT_ID === CF_FREE_ACCOUNT &&
    Boolean(String(process.env.CLOUDFLARE_WORKERS_AI_API_TOKEN ?? "").trim());
}


/**
 * The Owner canary must not change the global model route order or NOVA chat
 * policy. It has a distinct operator switch and never enables general AGI
 * provider routing. The provider checks this only for a free_only request.
 */
export function cloudflareFreePilotConfigured(): boolean {
  return process.env.AGI_FREE_READONLY_PILOT_ENABLED === "true" &&
    process.env.CLOUDFLARE_WORKERS_AI_ENABLED === "true" &&
    process.env.CLOUDFLARE_WORKERS_AI_FREE_PLAN_VERIFIED === "true" &&
    process.env.CLOUDFLARE_ACCOUNT_ID === CF_FREE_ACCOUNT &&
    Boolean(String(process.env.CLOUDFLARE_WORKERS_AI_API_TOKEN ?? "").trim());
}

/** Exact, bounded project overview intent. Never matches compound action requests. */
export function novaProjectOverviewRequest(message: string): boolean {
  const clean = String(message ?? "").trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return /^(?:(?:nova[, ]+)?(?:dame|dime|explica|muestra|resume|cual es)\s+(?:el\s+)?|(?:como esta)\s+(?:el\s+)?)(?:(?:estado|estatus|status)(?: general)?\s+(?:del|de mi)\s+)?ecosistema(?: hocker)?[.!?]?$/.test(clean.replace(/^¿/, ""));
}

/** Exact private preference lookup; no compound intent or tool request. */
export function novaPrivatePreferenceRecallRequest(message: string): "style" | "address" | null {
  const clean = message.trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/^¿/, "");
  if (/^(?:dime\s+)?como prefiero que respondas[.!?]?$/.test(clean)) return "style";
  if (/^(?:dime\s+)?como prefiero que me llames[.!?]?$/.test(clean)) return "address";
  return null;
}

/** Exact one-shot authorization to look up only the user's previously saved style/address.
 * Deliberately not a persistent opt-in, and never a compound command. */
export function novaPrivatePriorPreferenceRecallRequest(message: string): "style" | "address" | null {
  const clean = message.trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/^¿/, "");
  if (/^(?:dime\s+)?como prefiero que respondas segun mis conversaciones anteriores[.!?]?$/.test(clean)) return "style";
  if (/^(?:dime\s+)?como prefiero que me llames segun mis conversaciones anteriores[.!?]?$/.test(clean)) return "address";
  return null;
}

/**
 * Optional, fail-closed chat-only free route. It is NOT a global AGI routing
 * flag: engineering, research, external tools and material actions must retain
 * their independently governed runtime and existing provider routing.
 */
export function novaChatFreeOnlyRequest(input: {
  project_id: string;
  message: string;
  allow_actions?: boolean;
  tools_requested?: boolean;
}): boolean {
  if (input.project_id !== "hocker-one" || input.allow_actions || input.tools_requested) return false;
  const message = String(input.message ?? "").trim();
  if (!message || message.length > 500) return false;
  // Exact previous-chat lookup is provider-independent even if native inference is disabled.
  if (novaPrivatePriorPreferenceRecallRequest(message)) return true;
  if (process.env.NOVA_CHAT_FREE_ONLY !== "true") return false;

  // Explicit project overview reads a bounded server-side snapshot, never model tools.
  if (novaProjectOverviewRequest(message) || novaPrivatePreferenceRecallRequest(message)) return true;
  // Only explicit presentation preferences; do not admit arbitrary "prefiero..." requests.
  if (/^prefiero que me llames [\p{L}][\p{L} .'-]{0,39}[.!]?$/iu.test(message) ||
      /^prefiero respuestas (?:breves|cortas|detalladas|claras|naturales|sin tecnicismos|en espa[nñ]ol)[.!]?$/i.test(message)) return true;

  // Opt IN only for self-contained conversational phrasing. Unknown intents
  // remain on their existing governed provider/tool-capable route.
  const conversational = /^(hola\b|buen[oa]s?\b|saludos\b|responde\b|explica\b|define\b|cu[eé]ntame\b|cuentame\b|qu[eé] es\b|que es\b|c[oó]mo est[aá]s\b|dime\b|escribe\b|redacta\b|resume\b|gracias\b)/i.test(message);
  if (!conversational) return false;

  // Deny tool, freshness, financial, engineering or account-state intent,
  // even when phrased as "responde..." or "dime...".
  const toolIntent = /\b(base44|apps?|aplicaci[oó]n|lista|listar|listado|list\b|lists\b|consulta|consultar|buscar|busca|fetch|obt[eé]n|obtener|muestra|mostrar|verifica|verificar|check|archivo|file|repositor|repo|repositorio|pull|issue|github|git|vercel|supabase|openai|mcp|tool|herramienta|api|servidor|server|deploy|despliegue|dominio|dns|cron|logs?|registro|workflow|automatiza|automatizar|c[oó]digo|codigo|programa|programar|bug|error|benchmark|corrige|modifica|actualiza|implementa|integra|investig|fuentes|citas|research|compara|hoy|reciente|actual|realtime|estado|status|memoria|correo|email|calendario|crm|pagos?|casino|apuesta|pron[oó]stico)\b/i.test(message);
  return !toolIntent;
}

/** Budget mandatory instructions and complete recent messages before provider invocation.
 * Never trim the current request or canonical system policy. */
export function fitFreeNovaMessages<T extends {role: string; content: string}>(messages: T[]): T[] {
  const system = messages.filter(m => m.role === "system");
  const history = messages.filter(m => m.role !== "system");
  const latest = history[history.length - 1];
  let remaining = CF_MAX_INPUT_CHARS - system.reduce((n, m) => n + m.content.length, 0);
  if (!latest || latest.role !== "user" || latest.content.length > remaining || system.length >= CF_MAX_MESSAGES)
    throw new Error("CLOUDFLARE_INPUT_LIMIT");
  const chosen: T[] = [];
  for (let i = history.length - 1; i >= 0 && chosen.length < CF_MAX_MESSAGES - system.length; i--) {
    const message = history[i]!;
    if (message.content.length > remaining) break;
    chosen.push(message);
    remaining -= message.content.length;
  }
  return [...system, ...chosen.reverse()];
}
