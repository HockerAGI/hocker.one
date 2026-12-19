/** Exact, one-time authorization; never interpret a model response as consent. */
export function isNovaChatDelegationConfirmation(message: string): boolean {
  const text = message.trim().normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
  return /^confirmo delegar una revision de solo lectura a hostia[.!]?$/.test(text);
}

/** A separate, strictly bounded consent for two existing read-only assignments. */
export function isNovaChatInspectionConfirmation(message: string): boolean {
  const text = message.trim().normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
  return /^confirmo que hostia consulte github y supabase en solo lectura[.!]?$/.test(text);
}

export function chatDelegationSameOrigin(url: string, origin: string | null, host: string | null): boolean {
  if (!origin || !host) return false;
  try {
    const request = new URL(url);
    return request.protocol === "https:" && request.host === host && request.origin === origin;
  } catch { return false; }
}

export type ChatDelegationSource = { session_id: string; thread_id: string; message_id: string; trace_id: string; kind?: "inspection" };
export const chatDelegationKey = (step: "nova" | "hostia", kind?: "inspection") =>
  kind === "inspection" ? (step === "nova" ? "free-nova-hostia-v1:inspect:parent:one-time" : "free-nova-hostia-v1:inspect:child:one-time") :
  step === "nova" ? "free-nova-hostia-v1:chat:parent:one-time" : "free-nova-hostia-v1:chat:child:one-time";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Validate the actual canonical message AND its joined conversation, not caller claims. */
export function isChatDelegationSource(value: unknown, ref: ChatDelegationSource, ownerId: string): boolean {
  const row = record(value);
  const session = record(row.source);
  return Boolean(ownerId && ref.message_id && ref.session_id && ref.trace_id && ref.thread_id &&
    row.id === ref.message_id && row.session_id === ref.session_id && row.trace_id === ref.trace_id &&
    row.project_id === "hocker-one" && row.agi_id === "nova" && row.role === "user" &&
    typeof row.content === "string" && (ref.kind === "inspection" ? isNovaChatInspectionConfirmation(row.content) : ref.kind === undefined && isNovaChatDelegationConfirmation(row.content)) &&
    session.id === ref.session_id && session.thread_id === ref.thread_id &&
    session.user_id === ownerId && session.project_id === "hocker-one" && session.agi_id === "nova" &&
    session.channel === "hocker-one" && session.surface === "nova-chat" &&
    session.status === "active" && session.consent_state === "authorized" && session.retention_policy === "durable");
}
