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

/** Recovery consent is distinct from the consumed initial pilot. */
export function isNovaChatInspectionRecoveryConfirmation(message: string): boolean {
  const text = message.trim().normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
  return /^confirmo recuperar la revision de hostia de github y supabase en solo lectura[.!]?$/.test(text);
}

/** Separate exact one-time infrastructure scope. */
export function isNovaChatInfrastructureConfirmation(message: string): boolean {
  const text = message.trim().normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
  return /^confirmo que hostia consulte vercel y cloudflare en solo lectura[.!]?$/.test(text);
}

/** Public point-in-time service health; never replays previous inspections. */
export function isNovaChatHealthConfirmation(message: string): boolean {
  const text = message.trim().normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
  return /^confirmo que hostia compruebe la salud publica de hocker one y el coordinador nova en solo lectura[.!]?$/.test(text);
}

export function chatDelegationSameOrigin(url: string, origin: string | null, host: string | null): boolean {
  if (!origin || !host) return false;
  try {
    const request = new URL(url);
    return request.protocol === "https:" && request.host === host && request.origin === origin;
  } catch { return false; }
}

export type ChatDelegationKind = "inspection" | "inspection_recovery" | "infrastructure" | "public_health";
export function isInspectionKind(kind?: ChatDelegationKind): boolean {
  return kind === "inspection" || kind === "inspection_recovery";
}
export type ChatDelegationSource = { session_id: string; thread_id: string; message_id: string; trace_id: string; kind?: ChatDelegationKind };
export const chatDelegationKey = (step: "nova" | "hostia", kind?: ChatDelegationKind) =>
  kind === "public_health" ? (step === "nova" ? "free-nova-hostia-v1:public-health:parent:one-time" : "free-nova-hostia-v1:public-health:child:one-time") :
  kind === "infrastructure" ? (step === "nova" ? "free-nova-hostia-v1:infra:parent:one-time" : "free-nova-hostia-v1:infra:child:one-time") :
  kind === "inspection_recovery" ? (step === "nova" ? "free-nova-hostia-v1:inspect-recovery:parent:one-time" : "free-nova-hostia-v1:inspect-recovery:child:one-time") :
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
    typeof row.content === "string" && (ref.kind === "public_health" ? isNovaChatHealthConfirmation(row.content) : ref.kind === "infrastructure" ? isNovaChatInfrastructureConfirmation(row.content) : ref.kind === "inspection_recovery" ? isNovaChatInspectionRecoveryConfirmation(row.content) : ref.kind === "inspection" ? isNovaChatInspectionConfirmation(row.content) : ref.kind === undefined && isNovaChatDelegationConfirmation(row.content)) &&
    session.id === ref.session_id && session.thread_id === ref.thread_id &&
    session.user_id === ownerId && session.project_id === "hocker-one" && session.agi_id === "nova" &&
    session.channel === "hocker-one" && session.surface === "nova-chat" &&
    session.status === "active" && session.consent_state === "authorized" && session.retention_policy === "durable");
}

/** The model text is advisory; verification comes from provider, scope and durable evidence. */
export function isValidRecoveryModelText(value: unknown): value is string {
  return typeof value === "string" && value.length <= 4000 && Boolean(value.trim().replace(/FIN_DELEGACION\.?$/,"").trim());
}

/** No material work or child reservation may have occurred in the original attempt. */
export function isRecoverableInspectionParent(tasks: unknown, runs: unknown, ownerId: string, expectedModel: string): boolean {
  if (!ownerId || !expectedModel || !Array.isArray(tasks) || tasks.length !== 1 || !Array.isArray(runs) || runs.length !== 1) return false;
  const task = record(tasks[0]), run = record(runs[0]);
  const input = record(task.input), payload = record(task.payload), output = record(run.output), source = record(input.chat_source), runInput = record(run.input), runTaskInput = record(runInput.input);
  const proof = Array.isArray(task.evidence) && task.evidence.length === 1 ? record(task.evidence[0]) : {};
  const failure = "FREE_DELEGATION_INFERENCE_CONTRACT_REJECTED";
  return Boolean(typeof task.id === "string" && task.id && typeof run.id === "string" && run.id &&
    task.project_id === "hocker-one" && task.agi_id === "nova" && task.created_by === ownerId && task.parent_run_id === null &&
    task.idempotency_key === chatDelegationKey("nova","inspection") && task.status === "failed" && task.error === failure && task.result_hash === null &&
    task.attempt_count === 1 && task.max_attempts === 1 && input.no_tools === true && input.free_only === true && source.kind === "inspection" &&
    typeof input.chat_source_sha256 === "string" && /^[a-f0-9]{64}$/.test(input.chat_source_sha256) &&
    payload.source === "hocker-one-free-nova-hostia-delegation-v1" && payload.no_external_actions === true && payload.no_auto_dispatch === true &&
    task.output && typeof task.output === "object" && !Array.isArray(task.output) && Object.keys(record(task.output)).length === 0 &&
    proof.kind === "free_delegation_failure" && proof.task_id === task.id && proof.run_id === run.id && proof.worker_id === run.worker_id &&
    run.task_id === task.id && run.project_id === "hocker-one" && run.agi_id === "nova" && run.status === "failed" && run.error === failure && run.result_hash === null &&
    run.provider === "cloudflare-workers-ai" && run.model === expectedModel && typeof run.worker_id === "string" && /^hocker-one-unified:[a-z0-9-]+:[0-9a-f-]{36}$/i.test(run.worker_id) &&
    typeof run.finished_at === "string" && Number.isFinite(Date.parse(run.finished_at)) && output.ok === false && output.verified_execution === false &&
    runInput.delegation_role === "nova" && runInput.parent_run_id === null && runTaskInput.no_tools === true && runTaskInput.chat_source_sha256 === input.chat_source_sha256);
}
