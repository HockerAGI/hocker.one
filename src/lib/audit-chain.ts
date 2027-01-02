import { createHash, KeyObject, randomBytes, randomUUID, verify } from "node:crypto";
import { createAdminSupabase } from "@/lib/supabase-admin";
import {
  AUDIT_SIGNATURE_SCHEMA_KEY,
  AUDIT_SIGNATURE_SCHEMA_V2,
  canonicalAuditJson,
  signAuditRowV2,
  verifyAuditRow,
  verifyAuditRowV2,
} from "./audit-signature";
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

type AuditCheckpointCandidate = {
  schema: "hocker.audit.checkpoint-candidate/v1";
  project_id: string;
  seq: number;
  row_hash: string;
};

type AuditFingerprintResult = {
  project_id: string;
  count: number;
  // Compatibility sentinel "GENESIS" means no verified fingerprint when
  // checkpoint_candidate is null; it is not an assertion of an empty history.
  fingerprint: string;
  checkpoint_candidate: AuditCheckpointCandidate | null;
  signing_key_configured: boolean;
  valid: boolean;
  last_created_at: string | null;
  signed_count: number;
  v1_signed_count: number;
  v2_signed_count: number;
  unknown_signed_schema_count: number;
  all_rows_content_bound: boolean;
  external_anchor_verified: false;
  legacy_count: number;
  partial_count: number;
  rows_checked: number;
  total_count: number | null;
  complete: boolean;
  all_rows_verified: boolean;
  verification_status: "verified_signed_chain" | "no_signed_evidence" | "signing_key_unconfigured" | "incomplete" | "invalid";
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

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const HASH = /^[a-f0-9]{64}$/;

function canonicalBoundTimestamp(value: string): string {
  // Database serialization may change offset/trailing zeroes. A real change
  // below millisecond resolution must not be silently truncated by Date.
  const match = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.(\d{1,6}))?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match || (match[1] ?? "").slice(3).replaceAll("0", "") !== "") {
    throw new Error("Invalid V2 audit timestamp precision");
  }
  return canonicalTimestamp(value);
}

function sequenceValue(value: AuditDbRow["seq"]): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const seq = Number(value);
  return Number.isSafeInteger(seq) && seq > 0 &&
    (typeof value !== "string" || String(seq) === value) ? seq : null;
}

function signatureSchema(context: AuditDbRow["context"]): "v1" | "v2" | "unknown" {
  if (!context || !Object.hasOwn(context, AUDIT_SIGNATURE_SCHEMA_KEY)) return "v1";
  return context[AUDIT_SIGNATURE_SCHEMA_KEY] === AUDIT_SIGNATURE_SCHEMA_V2 ? "v2" : "unknown";
}

// Validate the envelope independently of the HMAC key. A missing key
// cannot make malformed metadata, unsupported schemas or a broken link valid.
function signedEnvelopeValid(row: AuditDbRow, projectId: string): boolean {
  const seq = sequenceValue(row.seq);
  if (seq === null || row.project_id !== projectId ||
      typeof row.action !== "string" ||
      typeof row.row_hash !== "string" || !HASH.test(row.row_hash) ||
      typeof row.signature !== "string" || !HASH.test(row.signature) ||
      typeof row.prev_hash !== "string" ||
      (seq === 1 ? row.prev_hash !== "GENESIS" : !HASH.test(row.prev_hash))) return false;
  try {
    const schema = signatureSchema(row.context);
    if (schema === "unknown") return false;
    if (schema === "v2") {
      if (!UUID.test(row.id) || (row.actor_user_id !== null && !UUID.test(row.actor_user_id)) ||
          !row.context || typeof row.context !== "object" || Array.isArray(row.context)) return false;
      canonicalBoundTimestamp(row.created_at);
    } else {
      canonicalTimestamp(row.created_at);
    }
    return true;
  } catch {
    return false;
  }
}

function verifySignedRow(row: AuditDbRow, projectId: string, secret: string): boolean {
  const seq = sequenceValue(row.seq);
  if (seq === null || !signedEnvelopeValid(row, projectId) ||
      row.row_hash === null || row.signature === null || row.prev_hash === null) return false;
  try {
    const schema = signatureSchema(row.context);
    if (schema === "v2") {
      if (!UUID.test(row.id) || (row.actor_user_id !== null && !UUID.test(row.actor_user_id)) ||
          !row.context || typeof row.context !== "object" || Array.isArray(row.context)) return false;
      return verifyAuditRowV2({ secret, row: {
        id: row.id, project_id: projectId, actor_user_id: row.actor_user_id,
        action: row.action, context: row.context,
        created_at: canonicalBoundTimestamp(row.created_at), seq, prev_hash: row.prev_hash,
        row_hash: row.row_hash, signature: row.signature,
      } });
    }
    const fields = signingFieldsFromContext(row.context);
    return verifyAuditRow({ secret, row: {
      project_id: projectId, seq, prev_hash: row.prev_hash, row_hash: row.row_hash,
      ...fields, action: row.action, created_at: canonicalTimestamp(row.created_at),
      signature: row.signature,
    } });
  } catch {
    return false;
  }
}

function configuredAuditSecret(): string | null {
  return String(process.env.HOCKER_AUDIT_SECRET ?? "").trim() || null;
}

function auditSecret(): string {
  const configured = configuredAuditSecret();
  if (configured) return configured;

  throw new Error(
    "HOCKER_AUDIT_SECRET no está configurado. " +
      "La cadena de auditoría NO firma con un secreto por defecto inseguro; define HOCKER_AUDIT_SECRET antes de operar.",
  );
}

/**
 * V1 derives a limited set of signed fields from the stored context; other
 * fields were not bound. The same projection is retained for API compatibility.
 * V2 signs the full decoded JSON context and selected actual database columns.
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
  secret: string,
): Promise<{ seq: number; row_hash: string } | null> {
  const sb = createAdminSupabase();

  const { data, error } = await sb
    .from("audit_logs")
    .select(SELECT_COLUMNS)
    .eq("project_id", project_id)
    .not("seq", "is", null)
    .order("seq", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw new Error(`No se pudo leer la cabeza de la cadena de auditoría: ${error.message}`);
  }

  if (!data) return null;

  // Check the observed predecessor cryptographically before extending it.
  // This does not assert that its entire ancestry still exists.
  const row = data as AuditDbRow;
  const seq = sequenceValue(row.seq);
  if (seq === null || !verifySignedRow(row, project_id, secret) || row.row_hash === null ||
      seq === Number.MAX_SAFE_INTEGER) {
    throw new Error("No se puede continuar una cabeza de auditoría no verificada");
  }
  return { seq, row_hash: row.row_hash };
}

export async function appendAuditRecord(args: {
  project_id: string;
  action: string;
  actor_user_id?: string | null;
  context?: Record<string, unknown>;
}): Promise<AuditChainRow> {
  const sb = createAdminSupabase();
  const createdAt = nowIso();
  const id = randomUUID();
  const actorUserId = args.actor_user_id == null ? null : args.actor_user_id.toLowerCase();
  if (actorUserId !== null && !UUID.test(actorUserId)) throw new Error("actor_user_id inválido para auditoría");
  const inputContext = args.context ?? {};
  if (Object.hasOwn(inputContext, AUDIT_SIGNATURE_SCHEMA_KEY)) {
    throw new Error("El esquema de firma de auditoría lo asigna el servidor");
  }
  // Validate and detach the JSON snapshot before any async database work.
  const normalized = JSON.parse(canonicalAuditJson(inputContext)) as Record<string, unknown>;
  if (!normalized || typeof normalized !== "object" || Array.isArray(normalized)) throw new Error("Contexto inválido");
  const context = { ...normalized, [AUDIT_SIGNATURE_SCHEMA_KEY]: AUDIT_SIGNATURE_SCHEMA_V2 };
  // Ensure the existing receipt projection can be built before attempting a
  // material write (e.g. an object-valued field with an invalid toString).
  signingFieldsFromContext(context);
  const secret = auditSecret();

  const maxAttempts = 5;
  let lastError = "unknown";

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const head = await loadChainHead(args.project_id, secret);
    const seq = (head?.seq ?? 0) + 1;
    const prevHash = head?.row_hash ?? "GENESIS";

    const row = {
      id,
      project_id: args.project_id,
      actor_user_id: actorUserId,
      action: args.action,
      context,
      created_at: canonicalBoundTimestamp(createdAt),
      seq,
      prev_hash: prevHash,
    };
    const signed = signAuditRowV2({ secret, row });

    const { data, error } = await sb
      .from("audit_logs")
      .insert({ ...row, ...signed })
      .select(SELECT_COLUMNS)
      .single();

    if (!error && data) {
      const persisted = data as AuditDbRow;
      if (persisted.id !== id || persisted.row_hash !== signed.row_hash ||
          persisted.signature !== signed.signature || !verifySignedRow(persisted, args.project_id, secret)) {
        // A write may have committed. Do not retry unknown persistence outcomes.
        throw new Error("Resultado de auditoría incierto: lectura posterior no coincide");
      }
      return toChainRow(persisted);
    }
    if (!error) throw new Error("Resultado de auditoría incierto: falta lectura posterior");

    lastError = error?.message ?? "unknown";

    // 23505 = unique_violation on (project_id, seq): concurrent writer won the
    // slot. Re-read the head and retry with the next sequence number.
    if (error.code === "23505" && error.message.includes('"audit_logs_project_seq_uidx"')) {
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
  return verifyAuditSnapshot(project_id, await loadAuditRows(project_id, limit));
}

// The local verifier and the pinned-checkpoint verifier use the same observed
// snapshot, never an independently queried head after integrity verification.
function verifyAuditSnapshot(
  project_id: string,
  { rows, totalCount, complete }: Awaited<ReturnType<typeof loadAuditRows>>,
): AuditFingerprintResult {
  const isLegacy = (row: AuditDbRow) => row.seq === null &&
    row.prev_hash === null && row.row_hash === null && row.signature === null &&
    signatureSchema(row.context) === "v1";
  const isSigned = (row: AuditDbRow) => row.seq != null &&
    row.prev_hash != null && row.row_hash != null && row.signature != null;
  const legacyCount = rows.filter(isLegacy).length;
  const signed = rows.filter(isSigned).sort((a, b) => Number(a.seq) - Number(b.seq));
  const partialCount = rows.length - legacyCount - signed.length;
  const v1SignedCount = signed.filter(row => signatureSchema(row.context) === "v1").length;
  const v2SignedCount = signed.filter(row => signatureSchema(row.context) === "v2").length;
  const unknownSignedSchemaCount = signed.length - v1SignedCount - v2SignedCount;

  let invalid = partialCount > 0 || rows.some(row => row.project_id !== project_id);
  let expectedPrev = "GENESIS";
  let expectedSeq = 1;
  let firstInvalidSeq: number | null = null;
  let rowsChecked = 0;
  const secret = configuredAuditSecret();
  // On an incomplete snapshot no integrity claim is possible. With a missing
  // key, inspect structural continuity but record zero cryptographic checks.
  // The writer still requires the key before any material write.
  if (complete && signed.length > 0) {
    for (const row of signed) {
      const seq = Number(row.seq);
      const envelopeOk = sequenceValue(row.seq) === expectedSeq &&
        signedEnvelopeValid(row, project_id) && row.prev_hash === expectedPrev;
      let signatureOk = true;
      if (secret !== null) {
        rowsChecked++;
        signatureOk = verifySignedRow(row, project_id, secret);
      }
      if (!envelopeOk || !signatureOk) {
        invalid = true;
        if (firstInvalidSeq === null && Number.isSafeInteger(seq)) firstInvalidSeq = seq;
      }
      expectedPrev = row.row_hash as string;
      expectedSeq++;
    }
  }

  const verification_status = !complete ? "incomplete"
    : invalid ? "invalid"
    : signed.length === 0 ? "no_signed_evidence"
    : secret === null ? "signing_key_unconfigured"
    : "verified_signed_chain";
  const valid = verification_status === "verified_signed_chain";
  // A verified local signed head is a candidate for an independently retained
  // checkpoint. It commits only to the verified signed sequence (V1 coverage
  // remains limited). It is NOT an independently authenticated/immutable
  // anchor, a trusted timestamp or a proof that the observed tail is complete
  // in time. Never export an unverified row_hash as a fingerprint.
  const checkpointCandidate: AuditCheckpointCandidate | null = valid ? {
    schema: "hocker.audit.checkpoint-candidate/v1",
    project_id,
    seq: expectedSeq - 1,
    row_hash: expectedPrev,
  } : null;
  return {
    project_id,
    count: rows.length,
    total_count: totalCount,
    complete,
    fingerprint: checkpointCandidate?.row_hash ?? "GENESIS",
    checkpoint_candidate: checkpointCandidate,
    signing_key_configured: secret !== null,
    valid,
    verification_status,
    all_rows_verified: valid && legacyCount === 0,
    // Coverage is over actual columns and decoded JSON values (not the raw
    // JSONB wire lexemes or a claim that authenticated actor IDs were checked).
    all_rows_content_bound: valid && v2SignedCount === rows.length,
    // Local signatures do not supply a checkpoint held by independent storage.
    external_anchor_verified: false,
    last_created_at: complete ? rows.at(-1)?.created_at ?? null : null,
    rows_checked: rowsChecked,
    signed_count: signed.length,
    v1_signed_count: v1SignedCount,
    v2_signed_count: v2SignedCount,
    unknown_signed_schema_count: unknownSignedSchemaCount,
    legacy_count: legacyCount,
    partial_count: partialCount,
    first_invalid_seq: firstInvalidSeq,
  };
}

const EXTERNAL_CHECKPOINT_SCHEMA = "hocker.audit.external-checkpoint/v1";

type ExternalCheckpoint = {
  schema: typeof EXTERNAL_CHECKPOINT_SCHEMA;
  project_id: string;
  seq: number;
  row_hash: string;
  signer_key_sha256: string;
};

type PinnedCheckpointStatus = "trusted_pin_invalid" | "untrusted_signer"
  | "receipt_invalid" | "receipt_pin_mismatch" | "local_chain_unverified"
  | "anchored_sequence_missing" | "anchored_hash_mismatch" | "verified_pinned_prefix";

type PinnedCheckpointResult = {
  status: PinnedCheckpointStatus;
  local: AuditFingerprintResult | null;
  pinned_checkpoint_verified: boolean;
  current_signed_head_anchored: boolean;
  anchored_seq: number | null;
  anchored_v2_signed_rows: number | null;
  unanchored_signed_rows: number | null;
  // This contract does NOT prove who retained the pin, its freshness, or that
  // the external store cannot be modified. Those are separate deployment gates.
  external_storage_verified: false;
  freshness_verified: false;
};

/** Decode plain, exact data records: do not sign or silently accept additional
 * receipt fields, accessors, implicit coercion or arbitrary object prototypes. */
function exactRecord(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  try {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return null;
    const own = Reflect.ownKeys(value);
    if (own.length !== keys.length || !keys.every(key => own.includes(key))) return null;
    const output: Record<string, unknown> = {};
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !Object.hasOwn(descriptor, "value")) return null;
      output[key] = descriptor.value;
    }
    return output;
  } catch {
    return null;
  }
}

function parseExternalCheckpoint(value: unknown, projectId: string): ExternalCheckpoint | null {
  const fields = exactRecord(value, ["schema", "project_id", "seq", "row_hash", "signer_key_sha256"]);
  if (!fields || fields.schema !== EXTERNAL_CHECKPOINT_SCHEMA ||
      typeof projectId !== "string" || !projectId || fields.project_id !== projectId ||
      typeof fields.seq !== "number" || !Number.isSafeInteger(fields.seq) || fields.seq < 1 ||
      typeof fields.row_hash !== "string" || !HASH.test(fields.row_hash) ||
      typeof fields.signer_key_sha256 !== "string" || !HASH.test(fields.signer_key_sha256)) return null;
  return {
    schema: EXTERNAL_CHECKPOINT_SCHEMA, project_id: projectId, seq: fields.seq,
    row_hash: fields.row_hash, signer_key_sha256: fields.signer_key_sha256,
  };
}

function pinnedFailure(status: Exclude<PinnedCheckpointStatus, "verified_pinned_prefix">,
  local: AuditFingerprintResult | null = null): PinnedCheckpointResult {
  return {
    status, local, pinned_checkpoint_verified: false, current_signed_head_anchored: false,
    anchored_seq: null, anchored_v2_signed_rows: null, unanchored_signed_rows: null,
    external_storage_verified: false, freshness_verified: false,
  };
}

type CheckpointInputFailure = "trusted_pin_invalid" | "untrusted_signer" | "receipt_invalid" | "receipt_pin_mismatch";
type CheckpointRowFailure = "anchored_sequence_missing" | "anchored_hash_mismatch";

function authenticateCheckpoint(projectId: string, expectedCheckpoint: unknown,
  rawReceipt: unknown, key: KeyObject):
  { ok: true; pin: ExternalCheckpoint } | { ok: false; status: CheckpointInputFailure } {
  const pin = parseExternalCheckpoint(expectedCheckpoint, projectId);
  if (!pin) return { ok: false, status: "trusted_pin_invalid" };
  const receipt = exactRecord(rawReceipt, ["pin", "signature"]);
  const receiptPin = parseExternalCheckpoint(receipt?.pin, projectId);
  if (!receiptPin || typeof receipt?.signature !== "string" ||
      !/^[a-f0-9]{128}$/.test(receipt.signature)) return { ok: false, status: "receipt_invalid" };

  // Bind the entire receipt to the independently supplied exact checkpoint,
  // rather than allowing an arbitrary valid signature from the same signer.
  const canonical = canonicalAuditJson(pin);
  if (canonicalAuditJson(receiptPin) !== canonical) return { ok: false, status: "receipt_pin_mismatch" };
  if (!(key instanceof KeyObject) || key.type !== "public" || key.asymmetricKeyType !== "ed25519") {
    return { ok: false, status: "untrusted_signer" };
  }
  try {
    const spki = key.export({ type: "spki", format: "der" });
    if (createHash("sha256").update(spki).digest("hex") !== pin.signer_key_sha256) {
      return { ok: false, status: "untrusted_signer" };
    }
    const signedBytes = Buffer.from(EXTERNAL_CHECKPOINT_SCHEMA + "\n" + canonical, "utf8");
    if (!verify(null, signedBytes, key, Buffer.from(receipt.signature, "hex"))) {
      return { ok: false, status: "receipt_invalid" };
    }
  } catch {
    return { ok: false, status: "receipt_invalid" };
  }
  return { ok: true, pin };
}

function checkpointRowFailure(pin: ExternalCheckpoint, head: AuditCheckpointCandidate,
  rows: readonly AuditDbRow[]): CheckpointRowFailure | null {
  if (head.seq < pin.seq) return "anchored_sequence_missing";
  const observed = rows.find(row => sequenceValue(row.seq) === pin.seq);
  return !observed || observed.row_hash !== pin.row_hash ? "anchored_hash_mismatch" : null;
}

/**
 * Prospective internal verification only; not wired to any route, signer or
 * external store. The caller MUST supply the exact, separately retained
 * latest checkpoint and pinned public key from an independently governed trust
 * source (never derive these from the receipt, request or local audit DB).
 *
 * Receipt: { pin: checkpoint, signature: 128 lowercase hex characters }.
 * The independently held Ed25519 private key signs UTF-8 bytes
 * "<schema>\n<canonicalAuditJson(checkpoint)>", where signer_key_sha256 is
 * SHA-256 of that signer's DER-encoded SPKI public key (RFC 8032).
 *
 * A valid signature alone is replayable; exact comparison with the retained
 * pin protects against older signed checkpoint substitution. The complete
 * locally verified sequence must still contain that exact pinned row. This
 * detects deletion/forks at or before the trusted pin, not deletion of a
 * locally signed later tail, unsigned legacy rows, freshness or independent
 * retention. The existing public verifier continues reporting local-only proof.
 */
export async function verifyAuditChainAgainstPinnedCheckpoint(
  project_id: string,
  evidence: {
    retained_checkpoint: unknown;
    receipt: unknown;
    trusted_public_key: KeyObject;
  },
  limit = 5000,
): Promise<PinnedCheckpointResult> {
  const authenticated = authenticateCheckpoint(project_id, evidence.retained_checkpoint,
    evidence.receipt, evidence.trusted_public_key);
  if (!authenticated.ok) return pinnedFailure(authenticated.status);
  const { pin } = authenticated;

  const snapshot = await loadAuditRows(project_id, limit);
  const local = verifyAuditSnapshot(project_id, snapshot);
  if (!local.valid || !local.complete || local.checkpoint_candidate === null) {
    return pinnedFailure("local_chain_unverified", local);
  }
  const mismatch = checkpointRowFailure(pin, local.checkpoint_candidate, snapshot.rows);
  if (mismatch) return pinnedFailure(mismatch, local);
  const anchoredV2Count = snapshot.rows.filter(row => {
    const seq = sequenceValue(row.seq);
    return seq !== null && seq <= pin.seq && signatureSchema(row.context) === "v2";
  }).length;
  return {
    status: "verified_pinned_prefix", local, pinned_checkpoint_verified: true,
    current_signed_head_anchored: local.checkpoint_candidate.seq === pin.seq,
    anchored_seq: pin.seq, anchored_v2_signed_rows: anchoredV2Count,
    unanchored_signed_rows: local.checkpoint_candidate.seq - pin.seq,
    external_storage_verified: false, freshness_verified: false,
  };
}

type CheckpointAdvanceResult = {
  status: "previous_checkpoint_invalid" | "proposed_checkpoint_invalid" | "sequence_not_advanced"
    | "local_chain_unverified" | "previous_checkpoint_mismatch" | "proposed_checkpoint_mismatch"
    | "verified_checkpoint_advance";
  checkpoint_error: CheckpointInputFailure | CheckpointRowFailure | "local_chain_unverified" | null;
  local: AuditFingerprintResult | null;
  checkpoint_advance_verified: boolean;
  previous_seq: number | null;
  proposed_seq: number | null;
  // A proposed checkpoint is not yet proof of retention. These are observations
  // about sequence coverage, not a declaration that the new head is anchored.
  proposed_matches_observed_head: boolean;
  signed_rows_after_proposal: number | null;
  external_storage_verified: false;
  freshness_verified: false;
  signer_rotation_verified: false;
};

function advanceFailure(status: Exclude<CheckpointAdvanceResult["status"], "verified_checkpoint_advance">,
  checkpoint_error: CheckpointAdvanceResult["checkpoint_error"] = null,
  local: AuditFingerprintResult | null = null): CheckpointAdvanceResult {
  return {
    status, checkpoint_error, local, checkpoint_advance_verified: false,
    previous_seq: null, proposed_seq: null, proposed_matches_observed_head: false,
    signed_rows_after_proposal: null, external_storage_verified: false,
    freshness_verified: false, signer_rotation_verified: false,
  };
}

/**
 * Prospective read-only transition verification. Checking only the proposed
 * later receipt does not prove extension of the previously retained pin: both
 * may be validly signed while the proposed one belongs to a replaced local
 * history. Require both exact receipts and the same independently pinned
 * signer in one complete verified local snapshot, with strictly increasing seq.
 *
 * The caller must retrieve the previous retained checkpoint from its governed
 * trust source and select the exact proposed checkpoint independently of its
 * receipt. Never use request/receipt data as a trust source. This operation
 * does not promote a checkpoint, authorize key rotation, write storage, prove
 * freshness or replace custody/retention policy. Key rotation needs a separately
 * governed authorization contract; a different valid Ed25519 key is denied here.
 */
export async function verifyAuditCheckpointAdvance(
  project_id: string,
  evidence: {
    previous_retained_checkpoint: unknown;
    previous_receipt: unknown;
    proposed_checkpoint: unknown;
    proposed_receipt: unknown;
    trusted_public_key: KeyObject;
  },
  limit = 5000,
): Promise<CheckpointAdvanceResult> {
  const key = evidence.trusted_public_key;
  const previous = authenticateCheckpoint(project_id, evidence.previous_retained_checkpoint,
    evidence.previous_receipt, key);
  if (!previous.ok) return advanceFailure("previous_checkpoint_invalid", previous.status);
  const proposed = authenticateCheckpoint(project_id, evidence.proposed_checkpoint,
    evidence.proposed_receipt, key);
  if (!proposed.ok) return advanceFailure("proposed_checkpoint_invalid", proposed.status);
  if (proposed.pin.seq <= previous.pin.seq) return advanceFailure("sequence_not_advanced");

  // Do not call the standalone verifier twice: a changed snapshot could satisfy
  // different checkpoints in different reads without ever containing both.
  const snapshot = await loadAuditRows(project_id, limit);
  const local = verifyAuditSnapshot(project_id, snapshot);
  if (!local.valid || !local.complete || local.checkpoint_candidate === null) {
    return advanceFailure("local_chain_unverified", "local_chain_unverified", local);
  }
  const previousMismatch = checkpointRowFailure(previous.pin, local.checkpoint_candidate, snapshot.rows);
  if (previousMismatch) return advanceFailure("previous_checkpoint_mismatch", previousMismatch, local);
  const proposedMismatch = checkpointRowFailure(proposed.pin, local.checkpoint_candidate, snapshot.rows);
  if (proposedMismatch) return advanceFailure("proposed_checkpoint_mismatch", proposedMismatch, local);

  return {
    status: "verified_checkpoint_advance", checkpoint_error: null, local, checkpoint_advance_verified: true,
    previous_seq: previous.pin.seq, proposed_seq: proposed.pin.seq,
    proposed_matches_observed_head: local.checkpoint_candidate.seq === proposed.pin.seq,
    signed_rows_after_proposal: local.checkpoint_candidate.seq - proposed.pin.seq,
    external_storage_verified: false, freshness_verified: false, signer_rotation_verified: false,
  };
}

// A signed v1 checkpoint is intentionally timeless. A separate challenge
// response can prove the already-pinned signer responded to fresh verifier
// input, but cannot prove that the signed claims are the latest retained state.
const CHECKPOINT_CHALLENGE_SCHEMA = "hocker.audit.checkpoint-challenge/v1";
const CHECKPOINT_CHALLENGE_WINDOW_MS = 60_000;

type CheckpointChallenge = {
  schema: typeof CHECKPOINT_CHALLENGE_SCHEMA;
  pin: ExternalCheckpoint;
  nonce: string;
  issued_at_ms: number;
  expires_at_ms: number;
};

type CheckpointChallengeStatus = "trusted_pin_invalid" | "untrusted_signer"
  | "challenge_invalid" | "challenge_pin_mismatch" | "challenge_not_current"
  | "response_invalid" | "challenge_response_mismatch" | "verified_challenge_response";

type CheckpointChallengeResult = {
  status: CheckpointChallengeStatus;
  challenge_response_verified: boolean;
  // Even a timely signature does not assert where the pin came from, the
  // age of the signed data, an atomic one-time redemption, or its local row.
  external_storage_verified: false;
  latest_checkpoint_freshness_verified: false;
  challenge_single_use_verified: false;
  local_checkpoint_row_verified: false;
  signer_rotation_verified: false;
};

function checkpointChallengeResult(status: CheckpointChallengeStatus): CheckpointChallengeResult {
  return {
    status, challenge_response_verified: status === "verified_challenge_response",
    external_storage_verified: false, latest_checkpoint_freshness_verified: false,
    challenge_single_use_verified: false, local_checkpoint_row_verified: false,
    signer_rotation_verified: false,
  };
}

function challengeSignerMatches(pin: ExternalCheckpoint, key: unknown): key is KeyObject {
  try {
    return key instanceof KeyObject && key.type === "public" &&
      key.asymmetricKeyType === "ed25519" &&
      createHash("sha256").update(key.export({ type: "spki", format: "der" })).digest("hex") === pin.signer_key_sha256;
  } catch {
    return false;
  }
}

function parseCheckpointChallenge(value: unknown, projectId: string): CheckpointChallenge | null {
  const fields = exactRecord(value, ["schema", "pin", "nonce", "issued_at_ms", "expires_at_ms"]);
  const pin = parseExternalCheckpoint(fields?.pin, projectId);
  if (!fields || !pin || fields.schema !== CHECKPOINT_CHALLENGE_SCHEMA ||
      typeof fields.nonce !== "string" || !HASH.test(fields.nonce) ||
      typeof fields.issued_at_ms !== "number" || !Number.isSafeInteger(fields.issued_at_ms) ||
      fields.issued_at_ms < 0 || typeof fields.expires_at_ms !== "number" ||
      !Number.isSafeInteger(fields.expires_at_ms) ||
      fields.expires_at_ms !== fields.issued_at_ms + CHECKPOINT_CHALLENGE_WINDOW_MS) return null;
  return {
    schema: CHECKPOINT_CHALLENGE_SCHEMA, pin, nonce: fields.nonce,
    issued_at_ms: fields.issued_at_ms, expires_at_ms: fields.expires_at_ms,
  };
}

/**
 * Prospective internal helper: create a cryptographically unpredictable
 * verifier challenge for an already independently retained checkpoint/key.
 * The caller MUST retain the challenge separately before dispatch and rely
 * on a trusted local clock; never accept request/body-supplied expectations.
 * This helper does not dispatch, persist, consume or authorize any challenge.
 */
export function createAuditCheckpointChallenge(project_id: string,
  retained_checkpoint: unknown, trusted_public_key: KeyObject): CheckpointChallenge {
  const pin = parseExternalCheckpoint(retained_checkpoint, project_id);
  if (!pin || !challengeSignerMatches(pin, trusted_public_key)) throw new Error("Untrusted audit checkpoint challenge");
  const issued = Date.now();
  if (!Number.isSafeInteger(issued) || issued < 0 ||
      !Number.isSafeInteger(issued + CHECKPOINT_CHALLENGE_WINDOW_MS)) throw new Error("Invalid audit challenge clock");
  return {
    schema: CHECKPOINT_CHALLENGE_SCHEMA, pin,
    nonce: randomBytes(32).toString("hex"), issued_at_ms: issued,
    expires_at_ms: issued + CHECKPOINT_CHALLENGE_WINDOW_MS,
  };
}

/**
 * Prospective verification only, not wired to any endpoint or external signer.
 * The exact retained challenge and exact retained checkpoint/key MUST come from
 * independently governed verifier state, never the incoming response. A signer
 * signs UTF-8 "<schema>\n<canonicalAuditJson(challenge)>". The trusted verifier
 * clock bounds the response window (RFC 9334 §10.2 nonce-based freshness).
 * A challenge must still be atomically consumed by a separate governed store
 * before relying on the result for anything material. Repeated verification of
 * the same response within its window is not proof of single-use or retention.
 * This does not change verifyAuditCheckpointAdvance or approve key rotation.
 */
export function verifyAuditCheckpointChallengeResponse(project_id: string, evidence: {
  retained_checkpoint: unknown;
  retained_challenge: unknown;
  response: unknown;
  trusted_public_key: KeyObject;
}): CheckpointChallengeResult {
  const fields = exactRecord(evidence, ["retained_checkpoint", "retained_challenge", "response", "trusted_public_key"]);
  const pin = parseExternalCheckpoint(fields?.retained_checkpoint, project_id);
  if (!fields || !pin) return checkpointChallengeResult("trusted_pin_invalid");
  const key = fields.trusted_public_key;
  if (!challengeSignerMatches(pin, key)) return checkpointChallengeResult("untrusted_signer");
  const challenge = parseCheckpointChallenge(fields.retained_challenge, project_id);
  if (!challenge) return checkpointChallengeResult("challenge_invalid");
  if (canonicalAuditJson(challenge.pin) !== canonicalAuditJson(pin)) {
    return checkpointChallengeResult("challenge_pin_mismatch");
  }
  const now = Date.now();
  if (!Number.isSafeInteger(now) || now < challenge.issued_at_ms || now >= challenge.expires_at_ms) {
    return checkpointChallengeResult("challenge_not_current");
  }
  const response = exactRecord(fields.response, ["challenge", "signature"]);
  const responseChallenge = parseCheckpointChallenge(response?.challenge, project_id);
  if (!responseChallenge || typeof response?.signature !== "string" ||
      !/^[a-f0-9]{128}$/.test(response.signature)) return checkpointChallengeResult("response_invalid");
  const canonical = canonicalAuditJson(challenge);
  if (canonicalAuditJson(responseChallenge) !== canonical) return checkpointChallengeResult("challenge_response_mismatch");
  try {
    const signedBytes = Buffer.from(CHECKPOINT_CHALLENGE_SCHEMA + "\n" + canonical, "utf8");
    if (!verify(null, signedBytes, key, Buffer.from(response.signature, "hex"))) {
      return checkpointChallengeResult("response_invalid");
    }
  } catch {
    return checkpointChallengeResult("response_invalid");
  }
  return checkpointChallengeResult("verified_challenge_response");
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
