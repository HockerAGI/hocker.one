import { createAdminSupabase } from "@/lib/supabase-admin";
import { signAuditRow, verifyAuditRow } from "./audit-signature";
import type { AuditActorType, AuditChainRow, AuditSeverity } from "./audit-types";

type AuditDbRow = {
  id: string;
  project_id: string | null;
  actor_user_id: string | null;
  action: string;
  context: Record<string, unknown> | null;
  created_at: string;
  seq: number | string | null;
  prev_hash: string | null;
  row_hash: string | null;
  signature: string | null;
};

type AuditFingerprintResult = {
  project_id: string;
  count: number;
  fingerprint: string;
  valid: boolean;
  last_created_at: string | null;
  signed_count: number;
  legacy_count: number;
  partial_count: number;
  rows_checked: number;
  total_count: number | null;
  complete: boolean;
  all_rows_verified: boolean;
  verification_status: "verified_signed_chain" | "no_signed_evidence" | "incomplete" | "invalid";
  first_invalid_seq: number | null;
};

const SELECT_COLUMNS =
  "id, project_id, actor_user_id, action, context, created_at, seq, prev_hash, row_hash, signature";

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Canonicalizes a timestamp to the exact `Date.toISOString()` form used when
 * signing. Postgres `timestamptz` is re-serialized by PostgREST in a different
 * textual form on read (e.g. `+00:00` offset, trimmed fractional zeros), so the
 * stored string must be normalized before it is re-hashed — otherwise every
 * signed row would fail verification. The write and verify paths MUST use this
 * same normalization to stay symmetric.
 */
function canonicalTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`created_at inválido para la cadena de auditoría: ${value}`);
  }
  return date.toISOString();
}

function auditSecret(): string {
  const configured = String(process.env.HOCKER_AUDIT_SECRET ?? "").trim();
  if (configured) return configured;

  throw new Error(
    "HOCKER_AUDIT_SECRET no está configurado. " +
      "La cadena de auditoría NO firma con un secreto por defecto inseguro; define HOCKER_AUDIT_SECRET antes de operar.",
  );
}

/**
 * Deterministically derives the signed fields from a row's stored `context`.
 * The SAME derivation runs at write time and at verify time, so a recomputed
 * signature only matches when the stored row is byte-for-byte intact.
 */
function signingFieldsFromContext(context: Record<string, unknown> | null): {
  event_type: string;
  entity_type: string;
  entity_id: string | null;
  actor_type: string;
  actor_id: string | null;
  role: string;
  severity: string;
  payload: Record<string, unknown>;
} {
  const ctx =
    context && typeof context === "object" && !Array.isArray(context) ? context : {};

  return {
    event_type: String(ctx.event_type ?? "manual"),
    entity_type: String(ctx.entity_type ?? "system"),
    entity_id: (ctx.entity_id ?? null) as string | null,
    actor_type: String(ctx.actor_type ?? "system"),
    actor_id: (ctx.actor_id ?? null) as string | null,
    role: String(ctx.role ?? "nova"),
    severity: String(ctx.severity ?? "info"),
    payload:
      ctx.payload && typeof ctx.payload === "object" && !Array.isArray(ctx.payload)
        ? (ctx.payload as Record<string, unknown>)
        : {},
  };
}

function toChainRow(row: AuditDbRow): AuditChainRow {
  const fields = signingFieldsFromContext(row.context);

  return {
    id: row.id,
    project_id: row.project_id ?? "",
    seq: Number(row.seq ?? 0),
    prev_hash: row.prev_hash ?? "GENESIS",
    row_hash: row.row_hash ?? "",
    event_type: fields.event_type,
    entity_type: fields.entity_type,
    entity_id: fields.entity_id,
    actor_type: fields.actor_type as AuditActorType,
    actor_id: fields.actor_id,
    role: fields.role,
    action: row.action,
    severity: fields.severity as AuditSeverity,
    payload: fields.payload,
    created_at: row.created_at,
    signature: row.signature ?? "",
  };
}

async function loadAuditRows(project_id: string, limit = 5000) {
  const sb = createAdminSupabase();

  const { data, error, count } = await sb
    .from("audit_logs")
    .select(SELECT_COLUMNS, { count: "exact" })
    .eq("project_id", project_id)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(Math.max(1, Math.min(limit, 5000)));

  if (error) {
    throw new Error(`No se pudo cargar la cadena de auditoría: ${error.message}`);
  }

  // PostgREST may cap the response below the requested limit. A valid prefix
  // is not proof of the whole observed chain.
  const rows = Array.isArray(data) ? data as AuditDbRow[] : [];
  const totalCount = typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : null;
  return { rows, totalCount, complete: Array.isArray(data) && totalCount === rows.length };
}

async function loadChainHead(
  project_id: string,
): Promise<{ seq: number; row_hash: string } | null> {
  const sb = createAdminSupabase();

  const { data, error } = await sb
    .from("audit_logs")
    .select("seq, row_hash")
    .eq("project_id", project_id)
    .not("seq", "is", null)
    .order("seq", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(`No se pudo leer la cabeza de la cadena de auditoría: ${error.message}`);
  }

  if (!data || data.seq == null || data.row_hash == null) return null;

  return { seq: Number(data.seq), row_hash: String(data.row_hash) };
}

export async function appendAuditRecord(args: {
  project_id: string;
  action: string;
  actor_user_id?: string | null;
  context?: Record<string, unknown>;
}): Promise<AuditChainRow> {
  const sb = createAdminSupabase();
  const createdAt = nowIso();
  const context = args.context ?? {};
  const fields = signingFieldsFromContext(context);
  const secret = auditSecret();

  const maxAttempts = 5;
  let lastError = "unknown";

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const head = await loadChainHead(args.project_id);
    const seq = (head?.seq ?? 0) + 1;
    const prevHash = head?.row_hash ?? "GENESIS";

    const signed = signAuditRow({
      secret,
      project_id: args.project_id,
      seq,
      prev_hash: prevHash,
      event_type: fields.event_type,
      entity_type: fields.entity_type,
      entity_id: fields.entity_id,
      actor_type: fields.actor_type,
      actor_id: fields.actor_id,
      role: fields.role,
      action: args.action,
      severity: fields.severity,
      payload: fields.payload,
      created_at: canonicalTimestamp(createdAt),
    });

    const { data, error } = await sb
      .from("audit_logs")
      .insert({
        project_id: args.project_id,
        actor_user_id: args.actor_user_id ?? null,
        action: args.action,
        context,
        created_at: createdAt,
        seq,
        prev_hash: prevHash,
        row_hash: signed.row_hash,
        signature: signed.signature,
      })
      .select(SELECT_COLUMNS)
      .single();

    if (!error && data) {
      return toChainRow(data as AuditDbRow);
    }

    lastError = error?.message ?? "unknown";

    // 23505 = unique_violation on (project_id, seq): concurrent writer won the
    // slot. Re-read the head and retry with the next sequence number.
    if (error?.code === "23505") {
      continue;
    }

    throw new Error(`No se pudo registrar el evento de auditoría: ${lastError}`);
  }

  throw new Error(
    `No se pudo registrar el evento de auditoría tras ${maxAttempts} reintentos: ${lastError}`,
  );
}

export async function auditTrailEvent(args: {
  project_id: string;
  event_type: string;
  entity_type: string;
  entity_id: string | null;
  actor_type: AuditActorType;
  actor_id: string | null;
  role: string;
  action: string;
  severity: AuditSeverity;
  payload: Record<string, unknown>;
}): Promise<AuditChainRow> {
  return appendAuditRecord({
    project_id: args.project_id,
    action: args.action,
    context: {
      event_type: args.event_type,
      entity_type: args.entity_type,
      entity_id: args.entity_id,
      actor_type: args.actor_type,
      actor_id: args.actor_id,
      role: args.role,
      severity: args.severity,
      payload: args.payload,
    },
    actor_user_id: args.actor_type === "user" ? args.actor_id : null,
  });
}

/** Report the same bounded, verified snapshot as the verifier. A metadata
 * fingerprint alone is not proof of cryptographic integrity. */
export async function createAuditFingerprint(
  project_id: string,
): Promise<AuditFingerprintResult> {
  return verifyAuditChain(project_id);
}

/**
 * Cryptographic verification is scoped to signed rows in the complete
 * observed project snapshot, not a compliance opinion or proof that no
 * historical tail was ever deleted. Completely unsigned legacy rows are
 * reported separately and never counted as verified. Partial metadata is
 * invalid, not legacy. A successful signed chain with unsigned legacy rows
 * therefore still has all_rows_verified=false.
 */
export async function verifyAuditChain(
  project_id: string,
  limit = 5000,
): Promise<AuditFingerprintResult> {
  const { rows, totalCount, complete } = await loadAuditRows(project_id, limit);

  const isLegacy = (row: AuditDbRow) => row.seq === null &&
    row.prev_hash === null && row.row_hash === null && row.signature === null;
  const isSigned = (row: AuditDbRow) => row.seq != null &&
    row.prev_hash != null && row.row_hash != null && row.signature != null;
  const legacyCount = rows.filter(isLegacy).length;
  const signed = rows.filter(isSigned).sort((a, b) => Number(a.seq) - Number(b.seq));
  const partialCount = rows.length - legacyCount - signed.length;

  let invalid = partialCount > 0 || rows.some(row => row.project_id !== project_id);
  let expectedPrev = "GENESIS";
  let expectedSeq = 1;
  let fingerprint = "GENESIS";
  let firstInvalidSeq: number | null = null;
  let rowsChecked = 0;
  // No integrity result can be asserted for a truncated snapshot. An
  // entirely unsigned historical snapshot also does not require a signer.
  if (complete && signed.length > 0) {
    const secret = auditSecret();
    for (const row of signed) {
      const fields = signingFieldsFromContext(row.context);
      const seq = Number(row.seq);
      const sequenceOk = Number.isSafeInteger(seq) && seq === expectedSeq &&
        (typeof row.seq !== "string" || String(seq) === row.seq);
      let rowOk = false;
      try {
        rowOk = sequenceOk && verifyAuditRow({
          secret,
          row: {
            project_id: row.project_id ?? "",
            seq,
            prev_hash: row.prev_hash as string,
            row_hash: row.row_hash as string,
            event_type: fields.event_type,
            entity_type: fields.entity_type,
            entity_id: fields.entity_id,
            actor_type: fields.actor_type,
            actor_id: fields.actor_id,
            role: fields.role,
            action: row.action,
            severity: fields.severity,
            payload: fields.payload,
            created_at: canonicalTimestamp(row.created_at),
            signature: row.signature as string,
          },
        });
      } catch {
        // Malformed stored signed fields must not pass or be downgraded.
        rowOk = false;
      }
      rowsChecked++;
      if (!rowOk || row.prev_hash !== expectedPrev || row.project_id !== project_id) {
        invalid = true;
        if (firstInvalidSeq === null && Number.isSafeInteger(seq)) firstInvalidSeq = seq;
      }
      fingerprint = row.row_hash as string;
      expectedPrev = row.row_hash as string;
      expectedSeq++;
    }
  }

  const verification_status = !complete ? "incomplete"
    : invalid ? "invalid"
    : signed.length === 0 ? "no_signed_evidence"
    : "verified_signed_chain";
  const valid = verification_status === "verified_signed_chain";
  return {
    project_id,
    count: rows.length,
    total_count: totalCount,
    complete,
    fingerprint,
    valid,
    verification_status,
    all_rows_verified: valid && legacyCount === 0,
    last_created_at: complete ? rows.at(-1)?.created_at ?? null : null,
    rows_checked: rowsChecked,
    signed_count: signed.length,
    legacy_count: legacyCount,
    partial_count: partialCount,
    first_invalid_seq: firstInvalidSeq,
  };
}

export async function appendAuditRow(args: {
  project_id: string;
  action: string;
  actor_user_id?: string | null;
  context?: Record<string, unknown>;
}): Promise<AuditChainRow> {
  return appendAuditRecord(args);
}

export async function verifyAuditRowChain(project_id: string, limit = 5000): Promise<boolean> {
  const result = await verifyAuditChain(project_id, limit);
  return result.valid;
}
