import crypto from "node:crypto";
import { stableStringify } from "./stable-json";

export function hash256(input: string): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

export function hmac256(secret: string, input: string): string {
  return crypto.createHmac("sha256", secret).update(input).digest("hex");
}

export function signAuditRow(args: {
  secret: string;
  project_id: string;
  seq: number;
  prev_hash: string;
  event_type: string;
  entity_type: string;
  entity_id: string | null;
  actor_type: string;
  actor_id: string | null;
  role: string;
  action: string;
  severity: string;
  payload: Record<string, unknown>;
  created_at: string;
}): { row_hash: string; signature: string } {
  const canonical = stableStringify({
    project_id: args.project_id,
    seq: args.seq,
    prev_hash: args.prev_hash,
    event_type: args.event_type,
    entity_type: args.entity_type,
    entity_id: args.entity_id,
    actor_type: args.actor_type,
    actor_id: args.actor_id,
    role: args.role,
    action: args.action,
    severity: args.severity,
    payload: args.payload,
    created_at: args.created_at,
  });

  const row_hash = hash256(canonical);
  const signature = hmac256(
    args.secret,
    `${row_hash}|${args.prev_hash}|${args.seq}|${args.project_id}`,
  );

  return { row_hash, signature };
}

export function verifyAuditRow(args: {
  secret: string;
  row: {
    project_id: string;
    seq: number;
    prev_hash: string;
    row_hash: string;
    event_type: string;
    entity_type: string;
    entity_id: string | null;
    actor_type: string;
    actor_id: string | null;
    role: string;
    action: string;
    severity: string;
    payload: Record<string, unknown>;
    created_at: string;
    signature: string;
  };
}): boolean {
  const expected = signAuditRow({
    secret: args.secret,
    project_id: args.row.project_id,
    seq: args.row.seq,
    prev_hash: args.row.prev_hash,
    event_type: args.row.event_type,
    entity_type: args.row.entity_type,
    entity_id: args.row.entity_id,
    actor_type: args.row.actor_type,
    actor_id: args.row.actor_id,
    role: args.row.role,
    action: args.row.action,
    severity: args.row.severity,
    payload: args.row.payload,
    created_at: args.row.created_at,
  });

  return expected.row_hash === args.row.row_hash && expected.signature === args.row.signature;
}
// V2 deliberately uses a separate domain and binds the actual persisted row,
// rather than only fields derived from context. Keep V1 readable unchanged.
export const AUDIT_SIGNATURE_SCHEMA_KEY = "__hocker_signature_schema";
export const AUDIT_SIGNATURE_SCHEMA_V2 = "hocker.audit.row/v2";

export function canonicalAuditJson(value: unknown): string {
  const ancestors = new Set<object>();
  const encode = (v: unknown, depth: number): string => {
    if (depth > 100) throw new Error("Audit JSON nesting exceeds bound");
    if (v === null) return "null";
    if (typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
    if (typeof v === "number" && Number.isFinite(v)) return JSON.stringify(v);
    if (typeof v !== "object" || ancestors.has(v)) {
      throw new Error("Audit context must contain only acyclic JSON data");
    }
    ancestors.add(v);
    try {
      if (Object.getOwnPropertySymbols(v).length) throw new Error("Audit JSON symbols are not supported");
      if (Array.isArray(v)) {
        // Do not accept sparse arrays, extra array properties or accessors.
        if (Object.keys(v).length !== v.length) throw new Error("Invalid audit JSON array");
        const items = [];
        for (let i = 0; i < v.length; i++) {
          const descriptor = Object.getOwnPropertyDescriptor(v, String(i));
          if (!descriptor || !("value" in descriptor)) throw new Error("Invalid audit JSON array");
          items.push(encode(descriptor.value, depth + 1));
        }
        return "[" + items.join(",") + "]";
      }
      const prototype = Object.getPrototypeOf(v);
      if (prototype !== Object.prototype && prototype !== null) throw new Error("Invalid audit JSON object");
      const keys = Object.keys(v).sort();
      if (keys.length !== Object.getOwnPropertyNames(v).length) throw new Error("Invalid audit JSON object");
      // Encode keys directly; assigning arbitrary keys into a normal object
      // would silently omit a JSON key such as "__proto__".
      return "{" + keys.map(key => {
        const descriptor = Object.getOwnPropertyDescriptor(v, key);
        if (!descriptor || !("value" in descriptor)) throw new Error("Invalid audit JSON property");
        return JSON.stringify(key) + ":" + encode(descriptor.value, depth + 1);
      }).join(",") + "}";
    } finally {
      ancestors.delete(v);
    }
  };
  return encode(value, 0);
}

type BoundAuditRow = {
  id: string;
  project_id: string;
  actor_user_id: string | null;
  action: string;
  context: Record<string, unknown>;
  created_at: string;
  seq: number;
  prev_hash: string;
};

export function signAuditRowV2(args: { secret: string; row: BoundAuditRow }): { row_hash: string; signature: string } {
  const { id, project_id, actor_user_id, action, context, created_at, seq, prev_hash } = args.row;
  const row_hash = hash256(canonicalAuditJson({
    schema: AUDIT_SIGNATURE_SCHEMA_V2,
    id, project_id, actor_user_id, action, context, created_at, seq, prev_hash,
  }));
  // Fixed domain makes removing or altering the stored schema marker fail.
  const signature = hmac256(args.secret, AUDIT_SIGNATURE_SCHEMA_V2 + "|" + row_hash);
  return { row_hash, signature };
}

export function verifyAuditRowV2(args: {
  secret: string;
  row: BoundAuditRow & { row_hash: string; signature: string };
}): boolean {
  const expected = signAuditRowV2(args);
  const isHash = (value: string) => /^[a-f0-9]{64}$/.test(value);
  return isHash(args.row.row_hash) && isHash(args.row.signature) &&
    crypto.timingSafeEqual(Buffer.from(args.row.row_hash, "hex"), Buffer.from(expected.row_hash, "hex")) &&
    crypto.timingSafeEqual(Buffer.from(args.row.signature, "hex"), Buffer.from(expected.signature, "hex"));
}
