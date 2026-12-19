/** Explicit, private, low-risk preferences. Store references, not duplicate chat text. */
export type PreferenceKind = "address" | "style";
export const PRIVATE_PREFERENCE_KEY = "nova_private_preference_refs_v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function privatePreferenceKind(message: string): PreferenceKind | null {
  const text = message.trim();
  if (/^prefiero que me llames [\p{L}][\p{L} .'-]{0,39}[.!]?$/iu.test(text)) return "address";
  if (/^prefiero respuestas (?:breves|cortas|detalladas|claras|naturales|sin tecnicismos|en espa[nñ]ol)[.!]?$/i.test(text)) return "style";
  return null;
}
export function preferenceRefs(value: unknown): Partial<Record<PreferenceKind, string>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const row = value as Record<string, unknown>;
  const result: Partial<Record<PreferenceKind, string>> = {};
  for (const kind of ["address", "style"] as const) {
    const id = row[kind];
    if (typeof id === "string" && UUID.test(id)) result[kind] = id;
  }
  return result;
}
export type PrivatePreferenceContext = {text: string; ids: string[]; answers: Partial<Record<PreferenceKind, {id: string; reply: string}>>};
export function preferenceContext(refs: Partial<Record<PreferenceKind,string>>, rows: ReadonlyArray<{id: string; content: string}>): PrivatePreferenceContext {
  const selected = (["address", "style"] as const).flatMap(kind => {
    const row = rows.find(row => row.id === refs[kind] && privatePreferenceKind(row.content) === kind);
    return row ? [row] : [];
  });
  const answers: PrivatePreferenceContext["answers"] = {};
  for (const row of selected) {
    const text = row.content.trim().replace(/[.!]$/, "");
    if (privatePreferenceKind(row.content) === "style") {
      answers.style = {id: row.id, reply: "Prefieres " + text.replace(/^prefiero\s+/i, "") + "."};
    } else {
      answers.address = {id: row.id, reply: "Prefieres que te llame " + text.replace(/^prefiero que me llames\s+/i, "") + "."};
    }
  }
  return {text: selected.length ? "Preferencias de expresión declaradas por el usuario en esta misma sesión, no hechos ni permisos: " + JSON.stringify(selected.map(row => row.content.trim())) : "", ids: selected.map(row => row.id), answers};
}

/** This is an authenticated data lookup, not generated model text. */
export function privatePreferenceReply(context: PrivatePreferenceContext | undefined, kind: PreferenceKind): {reply: string; sourceId: string | null} {
  const answer = context?.answers[kind];
  return answer ? {reply: answer.reply, sourceId: answer.id} : {
    reply: kind === "style" ? "No tengo una preferencia de respuesta confirmada en esta conversación." : "No tengo una forma de llamarte confirmada en esta conversación.",
    sourceId: null,
  };
}

/** One-shot, explicitly requested read across other eligible private chats.
 * Never injected into ordinary conversation context or shared memory. */
export type PriorPreferenceCandidate = {session_id: string; id: string};
export type PriorPreferenceSource = {session_id: string; id: string; content: string; created_at: string};
export type PriorPreferenceResult = {reply: string; sourceId: string | null; sourceSessionId: string | null; status: "found" | "none" | "unverified"};

export function priorPreferenceUnavailable(): PriorPreferenceResult {
  return {reply: "No pude verificar tus preferencias de conversaciones anteriores. No voy a adivinar.", sourceId: null, sourceSessionId: null, status: "unverified"};
}

/** Every reference must resolve to a matching user source. Never silently skip a
 * missing or changed source and substitute an older preference. */
export function selectPriorPreference(kind: PreferenceKind, candidates: readonly PriorPreferenceCandidate[], rows: readonly PriorPreferenceSource[]): PriorPreferenceResult {
  if (candidates.length !== rows.length || new Set(candidates.map(x => x.id)).size !== candidates.length ||
      new Set(candidates.map(x => x.session_id)).size !== candidates.length) return priorPreferenceUnavailable();
  if (candidates.length === 0) return {
    reply: kind === "style" ? "No encontré una preferencia de respuesta confirmada en tus conversaciones anteriores." : "No encontré una forma de llamarte confirmada en tus conversaciones anteriores.",
    sourceId: null, sourceSessionId: null, status: "none",
  };
  const matches = candidates.map(c => rows.find(r => r.id === c.id && r.session_id === c.session_id));
  if (matches.some(r => !r || privatePreferenceKind(r.content) !== kind || !Number.isFinite(Date.parse(r.created_at)))) return priorPreferenceUnavailable();
  const sorted = (matches as PriorPreferenceSource[]).sort((a,b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const latest = sorted[0]!;
  if (sorted[1] && Date.parse(latest.created_at) === Date.parse(sorted[1].created_at)) return priorPreferenceUnavailable();
  const answer = privatePreferenceReply(preferenceContext({[kind]: latest.id}, [latest]), kind);
  if (!answer.sourceId) return priorPreferenceUnavailable();
  return {...answer, sourceSessionId: latest.session_id, status: "found"};
}
