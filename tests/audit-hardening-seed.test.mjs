import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const migration = () =>
  readFile(
    new URL("../supabase/migrations/20260502_0003_hocker_core_hardening.sql", import.meta.url),
    "utf8",
  );

test("hardening audit seed uses production audit columns", async () => {
  const sql = await migration();
  const seed = sql.slice(sql.lastIndexOf("insert into public.audit_logs"));

  assert.match(seed, /project_id,\s*action,\s*context/i);
  assert.doesNotMatch(seed, /actor_type|target_type,\s*level,\s*message,\s*data/i);
});

test("hardening audit seed is idempotent without relying on a conflict target", async () => {
  const sql = await migration();
  const seed = sql.slice(sql.lastIndexOf("insert into public.audit_logs"));

  assert.match(seed, /where not exists/i);
  assert.match(seed, /existing\.context ->> 'migration'/i);
});

// JURIX verifier: disposable in-memory DB transport and real HMAC signatures.
// No external requests, credentials, database writes, or historical rewrites.
const { registerHooks } = await import("node:module");
let fixture = { rows: [], count: 0 };
const calls = [];
globalThis.__jurixAuditFixture = () => ({
  from(table) {
    assert.equal(table, "audit_logs");
    let rows = [...fixture.rows];
    let options = {};
    const query = {
      select(columns, opts = {}) {
        options = opts;
        calls.push({ columns, opts });
        return query;
      },
      eq(column, value) {
        assert.equal(column, "project_id");
        assert.equal(value, "hocker-one");
        return query;
      },
      not(column, op, value) {
        assert.deepEqual([column, op, value], ["seq", "is", null]);
        rows = rows.filter(row => row.seq != null);
        return query;
      },
      order() { return query; },
      limit(n) { rows = rows.slice(0, n); return query; },
      async maybeSingle() { return { data: rows[0] ?? null, error: null }; },
      then(resolve, reject) {
        return Promise.resolve({ data: options.head ? null : rows,
          count: options.count === "exact" ? fixture.count : null,
          error: null }).then(resolve, reject);
      },
    };
    return query;
  },
});
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/supabase-admin") {
      return { url: "data:text/javascript,export%20const%20createAdminSupabase%20%3D%20globalThis.__jurixAuditFixture%3B", shortCircuit: true };
    }
    if (specifier === "./audit-signature" || specifier === "./stable-json" || specifier === "./errors") {
      return { url: new URL(specifier+".ts", context.parentURL).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const { verifyAuditChain, createAuditFingerprint } = await import("../src/lib/audit-chain.ts");
const { signAuditRow } = await import("../src/lib/audit-signature.ts");
const TEST_SECRET = "jurix-isolated-test-key";
const created_at = "2026-01-01T00:00:00.000Z";
function legacyRow() {
  return { id: "fixture-legacy", project_id: "hocker-one", actor_user_id: null,
    action: "fixture event", context: {}, created_at, seq: null,
    prev_hash: null, row_hash: null, signature: null };
}
function signedRow(seq, prev_hash="GENESIS", action="fixture action") {
  const row = { ...legacyRow(), id: "fixture-"+seq, seq, prev_hash, action };
  return { ...row, ...signAuditRow({ secret: TEST_SECRET, project_id: row.project_id,
    seq, prev_hash, event_type: "manual", entity_type: "system", entity_id: null,
    actor_type: "system", actor_id: null, role: "nova", action, severity: "info",
    payload: {}, created_at }) };
}
async function inspect(rows, count=rows.length, { fingerprint=false, limit=5000 }={}) {
  const previous = process.env.HOCKER_AUDIT_SECRET;
  process.env.HOCKER_AUDIT_SECRET = TEST_SECRET;
  fixture = { rows, count }; calls.length = 0;
  try {
    return await (fingerprint ? createAuditFingerprint("hocker-one") : verifyAuditChain("hocker-one", limit));
  } finally {
    if (previous === undefined) delete process.env.HOCKER_AUDIT_SECRET;
    else process.env.HOCKER_AUDIT_SECRET = previous;
  }
}

test("JURIX never claims cryptographic integrity for an unsigned or empty history", async () => {
  for (const rows of [[], [legacyRow()]]) {
    for (const fingerprint of [false, true]) {
      const result = await inspect(rows, rows.length, { fingerprint });
      assert.equal(result.valid, false);
      assert.equal(result.verification_status, "no_signed_evidence");
      assert.equal(result.legacy_count, rows.length);
      assert.equal(result.signed_count, 0);
      assert.equal(result.all_rows_verified, false);
    }
  }
});

test("JURIX rejects incomplete and indeterminate audit reads despite an intact prefix", async () => {
  const first = signedRow(1);
  const second = signedRow(2, first.row_hash);
  for (const [rows, count] of [[[first], 2], [[first], null], [[first, second], 1]]) {
    const result = await inspect(rows, count);
    assert.equal(result.valid, false);
    assert.equal(result.verification_status, "incomplete");
    assert.equal(result.all_rows_verified, false);
  }
  const result = await inspect([first, second], 2, { limit:1 });
  assert.equal(result.valid, false);
  assert.equal(result.verification_status, "incomplete");
  assert.equal(result.total_count, 2);
});

test("JURIX distinguishes partially signed and malformed metadata from legacy records", async () => {
  const row = signedRow(1);
  for (const partialRow of [{ ...row, signature: null }, { ...row, row_hash:null },
      { ...row, seq:null }, { ...row, prev_hash:null }]) {
    const result = await inspect([partialRow]);
    assert.equal(result.valid, false);
    assert.equal(result.verification_status, "invalid");
    assert.equal(result.partial_count, 1);
    assert.equal(result.legacy_count, 0);
  }
  for (const badRow of [{ ...row, signature:"" }, { ...row, seq:0 },
      signedRow(2), signedRow(1.5), { ...row, created_at:"not a date" },
      { ...row, project_id:"another-project" }]) {
    const result = await inspect([badRow]);
    assert.equal(result.valid,false);
    assert.equal(result.verification_status,"invalid");
  }
});

test("JURIX verifies exact sequence, binding, previous hash and HMAC; legacy scope stays explicit", async () => {
  const first=signedRow(1), second=signedRow(2,first.row_hash);
  const complete = await inspect([first,second]);
  assert.equal(complete.valid,true);
  assert.equal(complete.verification_status,"verified_signed_chain");
  assert.equal(complete.all_rows_verified,true);
  assert.equal(complete.rows_checked,2);
  const mixed = await inspect([legacyRow(),first,second]);
  assert.equal(mixed.valid,true);
  assert.equal(mixed.verification_status,"verified_signed_chain");
  assert.equal(mixed.legacy_count,1);
  assert.equal(mixed.all_rows_verified,false);
  for(const candidate of [[first,{...second,action:"tampered"}],
      [first,signedRow(3,first.row_hash)], [first,signedRow(2,"WRONG")]]) {
    const result=await inspect(candidate);
    assert.equal(result.valid,false);
    assert.equal(result.verification_status,"invalid");
  }
  const fingerprint=await inspect([first,second],2,{fingerprint:true});
  assert.equal(fingerprint.valid,true);
  assert.equal(fingerprint.fingerprint,second.row_hash);
  assert.equal(fingerprint.rows_checked,2);
  assert.equal(fingerprint.all_rows_verified,true);
});

test("JURIX route defaults to full bounded verification when limit is absent", async () => {
  const route=await readFile(new URL("../src/app/api/jurix/audit/verify/route.ts",import.meta.url),"utf8");
  assert.match(route,/if\s*\(value\s*==\s*null\s*\|\|\s*!value\.trim\(\)\)\s*return fallback/);
  assert.match(route,/asInt\(params\.get\("limit"\),\s*5000\)/);
});
