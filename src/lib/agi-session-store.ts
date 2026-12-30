import { createAdminSupabase } from "@/lib/supabase-admin";
import { PRIVATE_PREFERENCE_KEY, privatePreferenceKind, preferenceRefs, preferenceContext, selectPriorPreference, priorPreferenceUnavailable, type PreferenceKind, type PriorPreferenceResult, type PriorPreferenceSource, type PrivatePreferenceContext } from "@/lib/nova-private-continuity";

type JsonRecord = Record<string, unknown>;
type RpcError = { message: string };
type RpcResult<T> = { data: T | null; error: RpcError | null };
type RpcClient = { rpc<T>(name: string, args: JsonRecord): PromiseLike<RpcResult<T>> };

export type AgiSessionRef = {
  session_id: string;
  thread_id: string;
};

export type AgiConversationMessage = {
  id: string;
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  created_at: string;
};

export type AgiConversationContext = {
  session_id: string;
  thread_id: string;
  project_id: string;
  agi_id: string;
  user_id: string | null;
  summary: string | null;
  recent_messages: AgiConversationMessage[];
  private_preference_context?: PrivatePreferenceContext;
  meta: JsonRecord;
  session_revision: string;
};

export type EnsureAgiSessionInput = {
  thread_id: string;
  project_id: string;
  user_id: string;
  agi_id: string;
  title?: string | null;
  channel?: string;
  surface?: string | null;
};

export type AppendAgiMessageInput = {
  session_id: string;
  project_id: string;
  agi_id: string;
  message_key?: string | null;
  role: AgiConversationMessage["role"];
  content: string;
  trace_id?: string | null;
  provider?: string | null;
  model?: string | null;
  tokens_in?: number | null;
  tokens_out?: number | null;
  meta?: JsonRecord;
};

export type LoadAgiConversationContextInput = {
  session_id: string;
  project_id: string;
  agi_id: string;
  user_id?: string | null;
  limit?: number;
  // Explicit historical UI may show a prior reply; do not feed that cross-chat echo into ordinary inference.
  include_prior_recall_replies?: boolean;
};

export type UpdateAgiSessionSummaryInput = {
  session_id: string;
  project_id: string;
  agi_id: string;
  summary: string;
  meta_patch?: JsonRecord;
};

function db() {
  return createAdminSupabase();
}

function rpcDb(): RpcClient {
  return createAdminSupabase() as unknown as RpcClient;
}

function record(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};
}

type SessionScope = Pick<LoadAgiConversationContextInput, "session_id" | "project_id" | "agi_id" | "user_id">;
type PrivateSessionRow = {
  id: string; thread_id: string; project_id: string; agi_id: string; user_id: string | null;
  tenant_id: string | null; summary: string | null; meta: JsonRecord; consent_state: string;
  retention_policy: string; status: string; updated_at: string;
};
const PRIVATE_ROLES = new Set(["owner", "admin", "operator", "viewer"]);

export class AgiPrivateSessionAccessError extends Error {
  readonly status: number;
  constructor(unverified = false) {
    super(unverified ? "AGI_PRIVATE_SESSION_ACCESS_UNVERIFIED" : "AGI_PRIVATE_SESSION_ACCESS_DENIED");
    this.name = "AgiPrivateSessionAccessError";
    this.status = unverified ? 503 : 403;
  }
}

export async function assertAgiPrivateProjectMembership(
  input: {project_id: string; user_id?: string | null}, client = db(),
): Promise<void> {
  if (!input.project_id || !input.user_id) throw new AgiPrivateSessionAccessError();
  const {data, error} = await client.from("project_members").select("role")
    .eq("project_id", input.project_id).eq("user_id", input.user_id).maybeSingle<{role: string}>();
  if (error) throw new AgiPrivateSessionAccessError(true);
  if (!data || !PRIVATE_ROLES.has(data.role)) throw new AgiPrivateSessionAccessError();
}

function eligiblePrivateSession(row: PrivateSessionRow | null, input: SessionScope): row is PrivateSessionRow {
  return !!row && !!input.user_id && row.id === input.session_id &&
    row.project_id === input.project_id && row.agi_id === input.agi_id &&
    row.user_id === input.user_id && row.tenant_id === null &&
    row.consent_state === "authorized" && row.retention_policy === "durable" && row.status === "active";
}

// project_id is the currently verified membership boundary. Additional tenant
// identity has no verified binding in this runtime; do not silently assume it.
async function readPrivateSession(input: SessionScope, client = db()): Promise<PrivateSessionRow> {
  await assertAgiPrivateProjectMembership(input, client);
  const {data: session, error} = await client.from("agi_sessions")
    .select("id,thread_id,project_id,agi_id,user_id,tenant_id,summary,meta,consent_state,retention_policy,status,updated_at")
    .eq("id", input.session_id).eq("project_id", input.project_id).eq("agi_id", input.agi_id)
    .eq("user_id", input.user_id!).is("tenant_id", null)
    .eq("consent_state", "authorized").eq("retention_policy", "durable").eq("status", "active")
    .maybeSingle<PrivateSessionRow>();
  if (error) throw new AgiPrivateSessionAccessError(true);
  if (!eligiblePrivateSession(session, input)) throw new AgiPrivateSessionAccessError();
  return session;
}

/** Recheck the session and current project membership at the point of use.
 * No distributed lock is claimed: a later revocation cannot recall sent data. */
export async function assertAgiPrivateSessionAccess(input: SessionScope & {expected_revision?: string}): Promise<void> {
  const client = db();
  const session = await readPrivateSession(input, client);
  if (input.expected_revision !== undefined && session.updated_at !== input.expected_revision) {
    throw new AgiPrivateSessionAccessError(true);
  }
  await assertAgiPrivateProjectMembership(input, client);
}

type PrivateThreadScope = {project_id: string; thread_id?: string | null; user_id: string};
export type AgiPrivateThreadBinding = {session_id: string; session_revision: string};

/** A compatibility fallback must not bypass the canonical private thread.
 * Rechecking the original binding after upstream inference prevents a reply
 * from a revoked, recreated or concurrently changed conversation from being
 * imported or returned. Deliberate appends change the revision: recheck its
 * exact session identity and eligibility after those appends. */
export async function assertAgiPrivateThreadAccess(input: PrivateThreadScope & {
  expected_binding?: {session_id: string; session_revision?: string};
}): Promise<AgiPrivateThreadBinding> {
  const client = db();
  await assertAgiPrivateProjectMembership(input, client);
  if (!input.thread_id) throw new AgiPrivateSessionAccessError(true);
  const existing = await client.from("agi_sessions").select("id")
    .eq("thread_id", input.thread_id).eq("project_id", input.project_id).eq("agi_id", "nova")
    .eq("user_id", input.user_id).maybeSingle<{id:string}>();
  if (existing.error || !existing.data) throw new AgiPrivateSessionAccessError(true);
  const session = await readPrivateSession({...input, agi_id:"nova", session_id:existing.data.id}, client);
  if (session.thread_id !== input.thread_id || !session.updated_at ||
      (input.expected_binding && (input.expected_binding.session_id !== session.id ||
       (input.expected_binding.session_revision !== undefined &&
        input.expected_binding.session_revision !== session.updated_at)))) {
    throw new AgiPrivateSessionAccessError(true);
  }
  await assertAgiPrivateProjectMembership(input, client);
  return {session_id: session.id, session_revision: session.updated_at};
}

function errorCode(error: unknown): string {
  if (!(error instanceof Error)) return "AGI_LEGACY_SYNC_FAILED";
  const rawCode = error.message.split(":")[0] ?? "AGI_LEGACY_SYNC_FAILED";
  return rawCode.replace(/[^A-Z0-9_]/gi, "_").toUpperCase().slice(0, 160);
}

export async function ensureAgiSession(input: EnsureAgiSessionInput): Promise<AgiSessionRef> {
  const client = db();
  await assertAgiPrivateProjectMembership(input, client);
  const existing = await client.from("agi_sessions")
    .select("id,thread_id,project_id,agi_id,user_id,tenant_id,consent_state,retention_policy,status")
    .eq("thread_id", input.thread_id).eq("project_id", input.project_id).eq("agi_id", input.agi_id)
    .maybeSingle<PrivateSessionRow>();
  if (existing.error) throw new AgiPrivateSessionAccessError(true);
  if (existing.data && !eligiblePrivateSession(existing.data, {...input, session_id: existing.data.id})) {
    throw new AgiPrivateSessionAccessError();
  }
  const { data, error } = await rpcDb().rpc<Array<{ session_id: string; thread_id: string }>>(
    "ensure_agi_session",
    {
      p_thread_id: input.thread_id,
      p_project_id: input.project_id,
      p_user_id: input.user_id,
      p_agi_id: input.agi_id,
      p_title: input.title ?? null,
      p_channel: input.channel ?? "hocker-one",
      p_surface: input.surface ?? null,
    },
  );

  const row = data?.[0];
  if (error || !row?.session_id || !row?.thread_id) {
    // A failed ensure is not permission to bypass the private store through a fallback.
    throw new AgiPrivateSessionAccessError(true);
  }
  await assertAgiPrivateSessionAccess({...input, session_id: row.session_id});
  return row;
}

export async function appendAgiMessage(
  input: AppendAgiMessageInput,
): Promise<{ id: string; usage_id: string | null }> {
  const { data, error } = await rpcDb().rpc<
    Array<{ message_id: string; usage_id: string | null }>
  >("append_agi_message", {
    p_session_id: input.session_id,
    p_project_id: input.project_id,
    p_agi_id: input.agi_id,
    p_message_key: input.message_key ?? null,
    p_role: input.role,
    p_content: input.content,
    p_trace_id: input.trace_id ?? null,
    p_provider: input.provider ?? null,
    p_model: input.model ?? null,
    p_tokens_in: input.tokens_in ?? null,
    p_tokens_out: input.tokens_out ?? null,
    p_meta: input.meta ?? {},
  });

  const row = data?.[0];
  if (error || !row?.message_id) {
    throw new Error(`AGI_MESSAGE_APPEND_FAILED: ${error?.message ?? "empty_result"}`);
  }
  return { id: row.message_id, usage_id: row.usage_id ?? null };
}

export async function syncAgiTurnToLegacyNova(input: {
  session_id: string;
  user_message_id: string;
  assistant_message_id: string;
}): Promise<{ ok: boolean; error_code?: string }> {
  const { data, error } = await rpcDb().rpc<
    Array<{ legacy_user_message_id: string; legacy_assistant_message_id: string }>
  >("sync_agi_turn_to_legacy_nova", {
    p_session_id: input.session_id,
    p_user_message_id: input.user_message_id,
    p_assistant_message_id: input.assistant_message_id,
  });

  if (!error && data?.[0]?.legacy_user_message_id && data?.[0]?.legacy_assistant_message_id) {
    return { ok: true };
  }

  const code = errorCode(new Error(error?.message ?? "AGI_LEGACY_SYNC_EMPTY_RESULT"));
  await rpcDb().rpc<null>("mark_agi_legacy_sync_pending", {
    p_session_id: input.session_id,
    p_error_code: code,
  });
  return { ok: false, error_code: code };
}

export async function persistDedicatedNovaFallbackTurn(input: {
  thread_id: string;
  project_id: string;
  user_id: string;
  user_message: string;
  assistant_message: string;
  request_trace_id: string;
  provider?: string | null;
  model?: string | null;
  meta?: JsonRecord;
  binding: AgiPrivateThreadBinding;
}): Promise<{ session_id: string; user_message_id: string; assistant_message_id: string }> {
  if (!input.binding?.session_id || !input.binding.session_revision) {
    throw new AgiPrivateSessionAccessError(true);
  }
  const threadScope = {thread_id:input.thread_id, project_id:input.project_id, user_id:input.user_id};
  const session = await assertAgiPrivateThreadAccess({...threadScope, expected_binding:input.binding});

  const user = await appendAgiMessage({
    session_id: session.session_id,
    project_id: input.project_id,
    agi_id: "nova",
    message_key: `${input.request_trace_id}:user`,
    role: "user",
    content: input.user_message,
    trace_id: input.request_trace_id,
    meta: {
      runtime: "nova-dedicated-compatibility-import",
      imported_from_dedicated_fallback: true,
    },
  });

  // The app's own user-message append may have changed the revision. It is
  // not authority to attach an assistant message to a different session.
  const sameSession = {session_id: session.session_id};
  await assertAgiPrivateThreadAccess({...threadScope, expected_binding:sameSession});

  // Do not pass provider/model into appendAgiMessage here: the dedicated runtime already
  // recorded its own usage. The AFTER INSERT trigger must link both exact legacy rows before
  // this assistant insert can commit. Provider/model telemetry is attached afterward only.
  const assistant = await appendAgiMessage({
    session_id: session.session_id,
    project_id: input.project_id,
    agi_id: "nova",
    message_key: `${input.request_trace_id}:assistant`,
    role: "assistant",
    content: input.assistant_message,
    trace_id: input.request_trace_id,
    meta: {
      ...(input.meta ?? {}),
      runtime: "nova-dedicated-compatibility-import",
      imported_from_dedicated_fallback: true,
      source_provider: input.provider ?? null,
      source_model: input.model ?? null,
    },
  });

  await assertAgiPrivateThreadAccess({...threadScope, expected_binding:sameSession});
  const { error: messageError } = await db()
    .from("agi_messages")
    .update({ provider: input.provider ?? null, model: input.model ?? null })
    .eq("id", assistant.id)
    .eq("session_id", session.session_id);
  if (messageError) throw new Error(`AGI_FALLBACK_MESSAGE_TELEMETRY_FAILED: ${messageError.message}`);
  await assertAgiPrivateThreadAccess({...threadScope, expected_binding:sameSession});

  // Do not overwrite legacy_sync_state here. The database trigger owns the exact invariant
  // and has already set `external_fallback_linked` or aborted the assistant insert.
  return {
    session_id: session.session_id,
    user_message_id: user.id,
    assistant_message_id: assistant.id,
  };
}

export async function loadAgiConversationContext(
  input: LoadAgiConversationContextInput,
): Promise<AgiConversationContext> {
  const client = db();
  const session = await readPrivateSession(input, client);
  const limit = Math.max(1, Math.min(input.limit ?? 24, 60));
  const {data: rows, error: messagesError} = await client.from("agi_messages")
    .select("id,role,content,created_at,meta,source:agi_sessions!inner(id)")
    .eq("session_id", input.session_id).eq("project_id", input.project_id).eq("agi_id", input.agi_id)
    .eq("source.id", session.id).eq("source.project_id", input.project_id).eq("source.agi_id", input.agi_id)
    .eq("source.user_id", input.user_id!).is("source.tenant_id", null)
    .eq("source.consent_state", "authorized").eq("source.retention_policy", "durable").eq("source.status", "active")
    .order("created_at", {ascending: false}).limit(limit);
  if (messagesError) throw new AgiPrivateSessionAccessError(true);
  const rawRows = (rows ?? []) as unknown as Array<AgiConversationMessage & {meta: JsonRecord}>;
  const recent = rawRows.filter(row => input.include_prior_recall_replies ||
    record(row.meta).private_preference_scope !== "explicit_request_only")
    .map(({id, role, content, created_at}) => ({id, role, content, created_at})).reverse();

  let privatePreferenceContext: PrivatePreferenceContext = {text: "", ids: [], answers: {}};
  if (input.agi_id === "nova" && input.user_id && session.user_id === input.user_id) {
    const refs = preferenceRefs(record(session.meta)[PRIVATE_PREFERENCE_KEY]);
    const ids = Object.values(refs);
    if (ids.length) {
      const {data: sources, error: sourceError} = await client.from("agi_messages")
        .select("id,content,source:agi_sessions!inner(id)")
        .eq("session_id", session.id).eq("project_id", input.project_id).eq("agi_id", input.agi_id)
        .eq("role", "user").in("id", ids)
        .eq("source.id", session.id).eq("source.project_id", input.project_id).eq("source.agi_id", input.agi_id)
        .eq("source.user_id", input.user_id).is("source.tenant_id", null)
        .eq("source.consent_state", "authorized").eq("source.retention_policy", "durable").eq("source.status", "active");
      if (!sourceError && sources) privatePreferenceContext = preferenceContext(refs, sources);
    }
  }
  // Fail closed on consent/ownership changes during the message read, including
  // changes to the summary or preference metadata, not only an initial route gate.
  const current = await readPrivateSession(input, client);
  if (session.updated_at !== current.updated_at || session.summary !== current.summary ||
      JSON.stringify(record(session.meta)) !== JSON.stringify(record(current.meta))) {
    throw new AgiPrivateSessionAccessError(true);
  }
  await assertAgiPrivateProjectMembership(input, client);
  return {
    session_id: session.id,
    thread_id: session.thread_id,
    project_id: session.project_id,
    agi_id: session.agi_id,
    user_id: session.user_id,
    summary: session.summary,
    recent_messages: recent,
    private_preference_context: privatePreferenceContext,
    meta: record(session.meta),
    session_revision: session.updated_at,
  };
}

export async function updateAgiSessionSummary(input: UpdateAgiSessionSummaryInput): Promise<void> {
  const client = db();
  const { data: existing, error: readError } = await client
    .from("agi_sessions")
    .select("meta")
    .eq("id", input.session_id)
    .eq("project_id", input.project_id)
    .eq("agi_id", input.agi_id)
    .maybeSingle<{ meta: JsonRecord }>();
  if (readError || !existing) {
    throw new Error(`AGI_SESSION_SUMMARY_READ_FAILED: ${readError?.message ?? "not_found"}`);
  }

  const { error } = await client
    .from("agi_sessions")
    .update({
      summary: input.summary.slice(0, 12000),
      meta: { ...record(existing.meta), ...(input.meta_patch ?? {}) },
      updated_at: new Date().toISOString(),
    })
    .eq("id", input.session_id)
    .eq("project_id", input.project_id)
    .eq("agi_id", input.agi_id);

  if (error) throw new Error(`AGI_SESSION_SUMMARY_UPDATE_FAILED: ${error.message}`);
}

/** Record only the exact user-message reference after a completed private turn.
 * No shared-memory promotion, migration, transcript duplication or extra inference. */
export async function checkpointNovaPrivatePreference(input: {
  session_id: string; project_id: string; user_id: string; user_message_id: string;
}): Promise<boolean> {
  if (!input.user_id || input.project_id !== "hocker-one") return false;
  const client = db();
  try { await assertAgiPrivateProjectMembership(input, client); } catch { return false; }
  const {data: session, error} = await client.from("agi_sessions").select("meta,updated_at")
    .eq("id", input.session_id).eq("project_id", input.project_id).eq("agi_id", "nova")
    .eq("user_id", input.user_id).eq("consent_state", "authorized").eq("retention_policy", "durable").is("tenant_id", null)
    .eq("status", "active").maybeSingle<{meta: JsonRecord; updated_at: string}>();
  if (error || !session) return false;
  const {data: source, error: sourceError} = await client.from("agi_messages").select("id,content")
    .eq("id", input.user_message_id).eq("session_id", input.session_id).eq("project_id", input.project_id)
    .eq("agi_id", "nova").eq("role", "user").maybeSingle<{id: string; content: string}>();
  if (sourceError || !source) return false;
  const kind = privatePreferenceKind(source.content);
  if (!kind) return false;
  const meta = record(session.meta);
  const refs = preferenceRefs(meta[PRIVATE_PREFERENCE_KEY]);
  try { await assertAgiPrivateProjectMembership(input, client); } catch { return false; }
  if (refs[kind] === source.id) {
    try { await assertAgiPrivateSessionAccess({...input, agi_id: "nova", expected_revision: session.updated_at}); } catch { return false; }
    return true;
  }
  // Compare-and-set: do not clobber concurrently changed session metadata.
  const {data: updated, error: updateError} = await client.from("agi_sessions")
    .update({meta: {...meta, [PRIVATE_PREFERENCE_KEY]: {...refs, [kind]: source.id}}, updated_at: new Date().toISOString()})
    .eq("id", input.session_id).eq("project_id", input.project_id).eq("agi_id", "nova")
    .eq("user_id", input.user_id).eq("consent_state", "authorized").eq("retention_policy", "durable").is("tenant_id", null)
    .eq("status", "active").eq("updated_at", session.updated_at).select("id").maybeSingle();
  return !updateError && Boolean(updated);
}

/** Read only explicit preference references from other active, durable,
 * authorized NOVA chats of the same authenticated project member.
 * The destination and every source are scoped separately. No generic history scan,
 * shared memory write, context injection or external inference. */
export async function readPriorNovaPrivatePreference(input: {
  session_id: string; project_id: string; user_id: string; kind: PreferenceKind;
}): Promise<PriorPreferenceResult> {
  if (!input.user_id || input.project_id !== "hocker-one") return priorPreferenceUnavailable();
  const client = db();
  const readDestination = () => client.from("agi_sessions").select("id,updated_at")
    .eq("id", input.session_id).eq("project_id", input.project_id).eq("agi_id", "nova")
    .eq("user_id", input.user_id).eq("channel", "hocker-one").eq("surface", "nova-chat").is("tenant_id", null)
    .eq("status", "active").eq("consent_state", "authorized").eq("retention_policy", "durable").maybeSingle();
  // Bound the query, fail closed on a partial or changed discovery set.
  const cap = 100;
  const readEligible = () => client.from("agi_sessions").select("id,meta,updated_at")
    .eq("project_id", input.project_id).eq("agi_id", "nova").eq("user_id", input.user_id)
    .eq("channel", "hocker-one").eq("surface", "nova-chat").eq("status", "active").is("tenant_id", null)
    .eq("consent_state", "authorized").eq("retention_policy", "durable")
    .neq("id", input.session_id).limit(cap + 1);
  type Eligible = {id: string; meta: JsonRecord; updated_at: string};
  const manifest = (data: Eligible[]) => data.map(row => ({
    session_id: row.id, id: preferenceRefs(record(row.meta)[PRIVATE_PREFERENCE_KEY])[input.kind] ?? null,
    revision: row.updated_at,
  })).sort((a,b)=>a.session_id.localeCompare(b.session_id));
  try {
    await assertAgiPrivateProjectMembership(input, client);
    const destination = await readDestination();
    if (destination.error || !destination.data) return priorPreferenceUnavailable();
    const eligible = await readEligible();
    if (eligible.error || !eligible.data || eligible.data.length > cap) return priorPreferenceUnavailable();
    const initial = manifest(eligible.data as Eligible[]);
    const candidates = initial.flatMap(row => row.id ? [{session_id:row.session_id,id:row.id}] : []);
    let rows: PriorPreferenceSource[] = [];
    if (candidates.length) {
      // Revalidate source ownership, exact reference and consent in the content read.
      const sources = await client.from("agi_messages")
        .select("id,session_id,content,created_at,source:agi_sessions!inner(id,meta,updated_at)")
        .eq("project_id", input.project_id).eq("agi_id", "nova").eq("role", "user")
        .in("id", candidates.map(x => x.id))
        .eq("source.project_id", input.project_id).eq("source.agi_id", "nova")
        .eq("source.user_id", input.user_id).eq("source.channel", "hocker-one").eq("source.surface", "nova-chat")
        .is("source.tenant_id", null).eq("source.status", "active")
        .eq("source.consent_state", "authorized").eq("source.retention_policy", "durable");
      if (sources.error || !sources.data) return priorPreferenceUnavailable();
      rows = (sources.data as unknown as Array<PriorPreferenceSource & {source: {id: string; meta: JsonRecord; updated_at: string} | null}>)
        .filter(row => row.source !== null && row.source.id === row.session_id &&
          preferenceRefs(record(row.source.meta)[PRIVATE_PREFERENCE_KEY])[input.kind] === row.id &&
          initial.some(item => item.session_id === row.session_id && item.revision === row.source?.updated_at));
    }
    // Destination, all discovered source references and current membership must
    // still be eligible after content was retrieved. Never substitute an older
    // preference when a concurrent change makes the read indeterminate.
    const latest = await readEligible();
    if (latest.error || !latest.data || latest.data.length > cap ||
        JSON.stringify(manifest(latest.data as Eligible[])) !== JSON.stringify(initial)) return priorPreferenceUnavailable();
    const currentDestination = await readDestination();
    if (currentDestination.error || !currentDestination.data ||
        currentDestination.data.id !== destination.data.id ||
        currentDestination.data.updated_at !== destination.data.updated_at) return priorPreferenceUnavailable();
    await assertAgiPrivateProjectMembership(input, client);
    return selectPriorPreference(input.kind, candidates, rows);
  } catch {
    return priorPreferenceUnavailable();
  }
}
