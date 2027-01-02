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
const inserts = [];
globalThis.__jurixAuditFixture = () => ({
  from(table) {
    assert.equal(table, "audit_logs");
    let rows = [...fixture.rows];
    let options = {};
    let pendingInsert = null;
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
      order(column, opts={}) {
        if (column === "seq") rows.sort((a,b)=>(Number(a.seq)-Number(b.seq))*(opts.ascending ? 1 : -1));
        return query;
      },
      insert(row) {
        pendingInsert = structuredClone(row);
        inserts.push(pendingInsert);
        return query;
      },
      async single() {
        assert.ok(pendingInsert, "fixture insert required");
        const failure=fixture.insertErrors?.shift();
        if (failure) return { data:null,error:typeof failure === "function" ? failure() : failure };
        const data={ id:"fixture-db-id", ...pendingInsert };
        fixture.rows.push(data); fixture.count=fixture.rows.length;
        return { data:fixture.mutateReadback ? fixture.mutateReadback(structuredClone(data)) : data,error:null };
      },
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
const { verifyAuditChain, createAuditFingerprint, appendAuditRecord, verifyAuditChainAgainstPinnedCheckpoint, verifyAuditCheckpointAdvance, createAuditCheckpointChallenge, verifyAuditCheckpointChallengeResponse } = await import("../src/lib/audit-chain.ts");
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
async function inspect(rows, count=rows.length, { fingerprint=false, limit=5000, secret=TEST_SECRET }={}) {
  const previous = process.env.HOCKER_AUDIT_SECRET;
  if (secret === null) delete process.env.HOCKER_AUDIT_SECRET;
  else process.env.HOCKER_AUDIT_SECRET = secret;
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

const versionMarker = "__hocker_signature_schema";
const actor = "da4fd5b7-2467-40d0-ab3a-6101c55dc121";
async function withAppendFixture(rows, run, more={}) {
  const previous = process.env.HOCKER_AUDIT_SECRET;
  process.env.HOCKER_AUDIT_SECRET = TEST_SECRET;
  fixture = { rows:structuredClone(rows), count:rows.length,...more };
  inserts.length = 0;
  try { return await run(); }
  finally {
    if (previous === undefined) delete process.env.HOCKER_AUDIT_SECRET;
    else process.env.HOCKER_AUDIT_SECRET = previous;
  }
}
const auditInput = {
  project_id:"hocker-one",
  action:"fixture prospective event",
  actor_user_id:actor,
  context:{ event_type:"command.created", actor_type:"user", actor_id:actor,
    payload:{ nested:{ number:2, label:"exact" } }, additional:{ classification:"public" } }
};
test("JURIX future signatures bind actual row identity, actor column and every stored context field", async () => {
  const inserted=await withAppendFixture([],async()=>{
    await appendAuditRecord(auditInput);
    assert.equal(inserts.length,1);
    return fixture.rows[0];
  });
  const good=await inspect([inserted]);
  assert.equal(good.valid,true);
  // Demonstrate against old signer first: these three mutations passed its HMAC.
  for (const tampered of [
    {...inserted,id:"da4fd5b7-2467-40d0-ab3a-6101c55dc122"},
    {...inserted,actor_user_id:"da4fd5b7-2467-40d0-ab3a-6101c55dc123"},
    {...inserted,context:{...inserted.context,additional:{classification:"changed"}}},
  ]) {
    const checked=await inspect([tampered]);
    assert.equal(checked.valid,false,"mutated actual row content must fail");
  }
  assert.equal(good.v2_signed_count,1);
  assert.equal(good.v1_signed_count,0);
  assert.equal(good.all_rows_content_bound,true);
  assert.equal(good.external_anchor_verified,false);
  assert.match(inserted.id,/^[a-f0-9-]{36}$/);
  assert.equal(inserted.context[versionMarker],"hocker.audit.row/v2");
  const { [versionMarker]:discard,...withoutMarker }=inserted.context;
  for (const context of [withoutMarker,{...inserted.context,[versionMarker]:"unknown"}]) {
    const checked=await inspect([{...inserted,context}]);
    assert.equal(checked.valid,false,"unknown schema or removed marker cannot downgrade");
  }
  assert.equal((await inspect([{...inserted,created_at:inserted.created_at.replace(/Z$/,"001Z")}])).valid,false,"sub-ms change must fail");
});

test("JURIX distinguishes older signed-field coverage from prospective exact row binding", async () => {
  const first=signedRow(1);
  const older=await inspect([first]);
  assert.equal(older.valid,true);
  assert.equal(older.v1_signed_count,1);
  assert.equal(older.v2_signed_count,0);
  assert.equal(older.all_rows_content_bound,false);
  const rows=await withAppendFixture([first],async()=>{
    await appendAuditRecord(auditInput);
    return fixture.rows;
  });
  const mixed=await inspect(rows);
  assert.equal(mixed.valid,true);
  assert.equal(mixed.v1_signed_count,1);
  assert.equal(mixed.v2_signed_count,1);
  assert.equal(mixed.all_rows_content_bound,false);
});

test("JURIX prospective writer rejects caller-supplied version, invalid UUID and non-JSON context before insertion", async () => {
  const cyclic={}; cyclic.self=cyclic;
  for(const args of [
    {...auditInput,context:{[versionMarker]:"hocker.audit.row/v2"}},
    {...auditInput,actor_user_id:"not-uuid"},
    {...auditInput,context:{number:Infinity}},
    {...auditInput,context:cyclic},
    {...auditInput,context:{event_type:{toString:"not a function"}}},
  ]) {
    await withAppendFixture([],async()=>{
      await assert.rejects(appendAuditRecord(args));
      assert.equal(inserts.length,0);
    });
  }
});

test("JURIX refuses an unverified append head and an uncertain persisted-row readback", async () => {
  const first=signedRow(1);
  for(const invalid of [{...first,action:"tampered"},{...first,row_hash:null}]) {
    await withAppendFixture([invalid],async()=>{
      await assert.rejects(appendAuditRecord(auditInput));
      assert.equal(inserts.length,0);
    });
  }
  await withAppendFixture([],async()=>{
    await assert.rejects(appendAuditRecord(auditInput));
    assert.equal(inserts.length,1,"readback disagreement is uncertain, never auto-replay");
  },{mutateReadback:row=>({...row,actor_user_id:null})});
});

test("JURIX V2 JSON canonicalization preserves special keys and PostgREST-equivalent timestamp text", async()=>{
  const context=JSON.parse('{"payload":{"__proto__":{"status":"original"},"a":1},"role":"nova"}');
  const written=await withAppendFixture([],async()=>{
    await appendAuditRecord({...auditInput,context,actor_user_id:actor.toUpperCase()});
    return fixture.rows[0];
  });
  assert.equal(written.actor_user_id,actor);
  assert.equal(Object.hasOwn(written.context.payload,"__proto__"),true);
  const changed=structuredClone(written);
  changed.context.payload=JSON.parse('{"__proto__":{"status":"modified"},"a":1}');
  assert.equal((await inspect([changed])).valid,false);
  const equivalent={...written,seq:String(written.seq),created_at:written.created_at.replace(/Z$/,"+00:00"),
    context:JSON.parse(JSON.stringify(written.context))};
  assert.equal((await inspect([equivalent])).valid,true);
  const falselyMarked={...legacyRow(),context:{[versionMarker]:"hocker.audit.row/v2"}};
  assert.equal((await inspect([falselyMarked])).verification_status,"invalid");
});

test("JURIX retries only the known sequence conflict, preserving new UUID and verified predecessor", async()=>{
  const first=signedRow(1);
  const competing=signedRow(2,first.row_hash);
  await withAppendFixture([first],async()=>{
    await appendAuditRecord(auditInput);
    assert.equal(inserts.length,2);
    assert.equal(inserts[0].seq,2);
    assert.equal(inserts[1].seq,3);
    assert.equal(inserts[1].prev_hash,competing.row_hash);
    assert.equal(inserts[1].id,inserts[0].id);
    assert.equal((await verifyAuditChain("hocker-one")).valid,true);
  },{insertErrors:[()=>{
    fixture.rows.push(competing); fixture.count=fixture.rows.length;
    return {code:"23505",message:'duplicate key value violates unique constraint "audit_logs_project_seq_uidx"'};
  }]});
  await withAppendFixture([],async()=>{
    await assert.rejects(appendAuditRecord(auditInput));
    assert.equal(inserts.length,1);
  },{insertErrors:[{code:"23505",message:'duplicate key value violates unique constraint "audit_logs_pkey"'}]});
});

test("JURIX reports unavailable verification separately from unsigned history and does not require a key for read-only metadata", async()=>{
  const first=signedRow(1), second=signedRow(2,first.row_hash);
  for (const secret of [null,"   "]) {
    for (const fingerprint of [false,true]) {
      const result=await inspect([first,second],2,{secret,fingerprint});
      assert.equal(result.signing_key_configured,false);
      assert.equal(result.verification_status,"signing_key_unconfigured");
      assert.equal(result.valid,false);
      assert.equal(result.rows_checked,0);
      assert.equal(result.signed_count,2);
      assert.equal(result.all_rows_verified,false);
      assert.equal(result.all_rows_content_bound,false);
      assert.equal(result.external_anchor_verified,false);
      assert.equal(result.checkpoint_candidate,null);
      assert.equal(result.fingerprint,"GENESIS");
    }
    const unsigned=await inspect([legacyRow()],1,{secret});
    assert.equal(unsigned.signing_key_configured,false);
    assert.equal(unsigned.verification_status,"no_signed_evidence");
    assert.equal(unsigned.checkpoint_candidate,null);
    const truncated=await inspect([first],2,{secret});
    assert.equal(truncated.verification_status,"incomplete");
    assert.equal(truncated.checkpoint_candidate,null);
    for (const rows of [
      [{...first,signature:null}],
      [{...first,signature:"malformed"}],
      [signedRow(2)],
      [first,signedRow(2,"GENESIS")],
      [{...first,context:{[versionMarker]:"unknown"}}],
    ]) {
      const bad=await inspect(rows,rows.length,{secret});
      assert.equal(bad.verification_status,"invalid");
      assert.equal(bad.rows_checked,0);
      assert.equal(bad.checkpoint_candidate,null);
    }
  }
  const missingKey=process.env.HOCKER_AUDIT_SECRET;
  fixture={rows:[],count:0}; inserts.length=0; calls.length=0;
  try{
    delete process.env.HOCKER_AUDIT_SECRET;
    await assert.rejects(appendAuditRecord(auditInput), /HOCKER_AUDIT_SECRET/);
    assert.equal(inserts.length,0);
    assert.equal(calls.length,0);
  } finally {
    if (missingKey === undefined) delete process.env.HOCKER_AUDIT_SECRET;
    else process.env.HOCKER_AUDIT_SECRET=missingKey;
  }
});

test("JURIX exposes only a locally verified checkpoint candidate and never endorses an invalid observed tail",async()=>{
  const first=signedRow(1), second=signedRow(2,first.row_hash);
  const valid=await inspect([legacyRow(),second,first]);
  assert.equal(valid.signing_key_configured,true);
  assert.deepEqual(valid.checkpoint_candidate,{
    schema:"hocker.audit.checkpoint-candidate/v1",project_id:"hocker-one",seq:2,row_hash:second.row_hash,
  });
  assert.equal(valid.fingerprint,second.row_hash);
  assert.equal(valid.external_anchor_verified,false);
  assert.equal(valid.all_rows_content_bound,false);
  assert.equal(valid.all_rows_verified,false);
  for (const result of [
    await inspect([first,{...second,action:"modified"}]),
    await inspect([first,second],2,{secret:"wrong configured key"}),
    await inspect([first],2),
    await inspect([]),
  ]) {
    assert.equal(result.signing_key_configured,true);
    assert.equal(result.valid,false);
    assert.equal(result.checkpoint_candidate,null);
    assert.equal(result.fingerprint,"GENESIS");
    assert.equal(result.external_anchor_verified,false);
  }
  const v2=await withAppendFixture([first,second],async()=>{
    await appendAuditRecord(auditInput);
    return fixture.rows[2];
  });
  const verified=await inspect([first,v2,second]);
  assert.deepEqual(verified.checkpoint_candidate,{
    schema:"hocker.audit.checkpoint-candidate/v1",project_id:"hocker-one",seq:3,row_hash:v2.row_hash,
  });
  assert.equal(verified.external_anchor_verified,false);
  // Without independently retained checkpoints, deletion of a fully valid tail
  // remains locally indistinguishable from an earlier valid history.
  const prior=await inspect([first,second]);
  assert.equal(prior.valid,true);
  assert.equal(prior.checkpoint_candidate.seq,2);
  assert.equal(prior.external_anchor_verified,false);
});

// Independently generated disposable Ed25519 signer; never the HMAC key or
// production credentials. Construct the exact canonical signed bytes here
// independently so signer and verifier cannot share a faulty encoder.
const { generateKeyPairSync, createHash, sign } = await import("node:crypto");
const signer = generateKeyPairSync("ed25519");
const otherSigner = generateKeyPairSync("ed25519");
function keyFingerprint(publicKey) {
  return createHash("sha256").update(publicKey.export({type:"spki",format:"der"})).digest("hex");
}
function pinnedReceipt(row, keyPair=signer, extras={}) {
  const pin = {
    project_id:row.project_id,
    row_hash:row.row_hash,
    schema:"hocker.audit.external-checkpoint/v1",
    seq:Number(row.seq),
    signer_key_sha256:keyFingerprint(keyPair.publicKey),
    ...extras,
  };
  const sorted = Object.fromEntries(Object.entries(pin).sort(([a],[b])=>a<b?-1:a>b?1:0));
  const bytes=Buffer.from("hocker.audit.external-checkpoint/v1\n"+JSON.stringify(sorted),"utf8");
  return {pin,signature:sign(null,bytes,keyPair.privateKey).toString("hex")};
}
async function pinnedInspect(rows, retained, options={}) {
  const previous=process.env.HOCKER_AUDIT_SECRET;
  if (options.secret===null) delete process.env.HOCKER_AUDIT_SECRET;
  else process.env.HOCKER_AUDIT_SECRET=options.secret??TEST_SECRET;
  fixture={rows:structuredClone(rows),count:Object.hasOwn(options,"count")?options.count:rows.length};
  inserts.length=0;
  calls.length=0;
  try {
    return await verifyAuditChainAgainstPinnedCheckpoint("hocker-one", {
      retained_checkpoint:structuredClone(retained.pin),
      receipt:options.receipt??structuredClone(retained),
      trusted_public_key:options.key??signer.publicKey,
    });
  } finally {
    if (previous===undefined) delete process.env.HOCKER_AUDIT_SECRET;
    else process.env.HOCKER_AUDIT_SECRET=previous;
  }
}

test("JURIX accepts a separately pinned signed checkpoint only against complete verified rows and distinguishes future unanchored tail", async()=>{
  const rows = await withAppendFixture([legacyRow()],async()=>{
    await appendAuditRecord(auditInput);
    await appendAuditRecord(auditInput);
    await appendAuditRecord(auditInput);
    return fixture.rows;
  });
  const retained=pinnedReceipt(rows[2]);
  const extended=await pinnedInspect(rows,retained);
  assert.equal(extended.status,"verified_pinned_prefix");
  assert.equal(extended.pinned_checkpoint_verified,true);
  assert.equal(extended.current_signed_head_anchored,false);
  assert.equal(extended.anchored_seq,2);
  assert.equal(extended.unanchored_signed_rows,1);
  assert.equal(extended.anchored_v2_signed_rows,2);
  assert.equal(extended.local.legacy_count,1);
  assert.equal(extended.local.external_anchor_verified,false);
  assert.equal(extended.external_storage_verified,false);
  assert.equal(extended.freshness_verified,false);
  assert.equal(inserts.length,0);
  assert.equal(calls.length,1,"local verification and checkpoint matching use the exact same read");
  const head=await pinnedInspect(rows,pinnedReceipt(rows[3]));
  assert.equal(head.pinned_checkpoint_verified,true);
  assert.equal(head.current_signed_head_anchored,true);
  assert.equal(head.unanchored_signed_rows,0);
  // Anchored V1 does not extend historical content coverage.
  const v1=signedRow(1);
  const older=await pinnedInspect([v1],pinnedReceipt(v1));
  assert.equal(older.status,"verified_pinned_prefix");
  assert.equal(older.anchored_v2_signed_rows,0);
  assert.equal(older.local.all_rows_content_bound,false);
});

test("JURIX rejects rollback, locally valid forks and authentic but stale checkpoint receipts",async()=>{
  const first=signedRow(1),second=signedRow(2,first.row_hash);
  const retained=pinnedReceipt(second);
  const rollback=await pinnedInspect([first],retained);
  assert.equal(rollback.local.valid,true,"local HMAC alone cannot detect a deleted signed tail");
  assert.equal(rollback.status,"anchored_sequence_missing");
  assert.equal(rollback.pinned_checkpoint_verified,false);
  const fork=signedRow(2,first.row_hash,"independently valid fork");
  const forked=await pinnedInspect([first,fork],retained);
  assert.equal(forked.local.valid,true);
  assert.equal(forked.status,"anchored_hash_mismatch");
  assert.equal(forked.pinned_checkpoint_verified,false);
  const stale=await pinnedInspect([first,second],retained,{receipt:pinnedReceipt(first)});
  assert.equal(stale.status,"receipt_pin_mismatch");
  assert.equal(stale.pinned_checkpoint_verified,false);
  assert.equal(calls.length,0,"stale or inconsistent trusted material is denied before DB read");
});

test("JURIX never trusts a replacement key, tampered signature, extra fields or mismatched project",async()=>{
  const first=signedRow(1),retained=pinnedReceipt(first);
  const sorted=Object.fromEntries(Object.entries(retained.pin).sort(([a],[b])=>a<b?-1:a>b?1:0));
  const undomainedSignature=sign(null,Buffer.from(JSON.stringify(sorted)),signer.privateKey).toString("hex");
  const accessorReceipt={pin:retained.pin,get signature(){throw new Error("receipt accessor must never execute");}};
  for(const options of [
    {key:otherSigner.publicKey},
    {key:generateKeyPairSync("x25519").publicKey},
    {receipt:{...retained,signature:undomainedSignature}},
    {receipt:accessorReceipt},
    {key:signer.privateKey},
    {receipt:{...retained,signature:"ff".repeat(64)}},
    {receipt:{...retained,signature:"00"}},
    {receipt:{...retained,signature:retained.signature.toUpperCase()}},
    {receipt:{...retained,pin:{...retained.pin,unexpected:"unbound"}}},
    {receipt:{...retained,pin:{...retained.pin,seq:"1"}}},
    {receipt:{...retained,pin:{...retained.pin,project_id:"foreign-project"}}},
    {receipt:{...retained,unexpected:"unbound"}},
  ]) {
    const result=await pinnedInspect([first],retained,options);
    assert.equal(result.pinned_checkpoint_verified,false);
    assert.equal(result.current_signed_head_anchored,false);
    assert.equal(result.external_storage_verified,false);
    assert.equal(result.freshness_verified,false);
    assert.equal(calls.length,0);
  }
  const foreign=pinnedReceipt({...first,project_id:"foreign-project"});
  assert.equal((await pinnedInspect([first],foreign)).status,"trusted_pin_invalid");
  const substituted=pinnedReceipt(first,otherSigner);
  assert.equal((await pinnedInspect([first],retained,{receipt:substituted,key:otherSigner.publicKey})).pinned_checkpoint_verified,false);
});

test("JURIX pins alone never establish integrity when local key, snapshot or content verification fails",async()=>{
  const first=signedRow(1),second=signedRow(2,first.row_hash),retained=pinnedReceipt(second);
  for(const [rows,options] of [
    [[first,second],{secret:null}],
    [[first,second],{count:3}],
    [[first,second],{count:null}],
    [[first,{...second,action:"changed"}],{}],
    [[legacyRow()],{}],
    [[],{}],
    [[first,{...second,signature:null}],{}],
  ]) {
    const result=await pinnedInspect(rows,retained,options);
    assert.equal(result.status,"local_chain_unverified");
    assert.equal(result.pinned_checkpoint_verified,false);
    assert.equal(result.current_signed_head_anchored,false);
    assert.equal(result.anchored_seq,null);
    assert.equal(result.unanchored_signed_rows,null);
    assert.equal(result.external_storage_verified,false);
    assert.equal(result.freshness_verified,false);
  }
});


async function advanceInspect(rows, previous, proposed, options={}) {
  const original=process.env.HOCKER_AUDIT_SECRET;
  if (options.secret===null) delete process.env.HOCKER_AUDIT_SECRET;
  else process.env.HOCKER_AUDIT_SECRET=options.secret??TEST_SECRET;
  fixture={rows:structuredClone(rows),count:Object.hasOwn(options,"count")?options.count:rows.length};
  calls.length=0;
  inserts.length=0;
  try {
    return await verifyAuditCheckpointAdvance("hocker-one", {
      previous_retained_checkpoint:structuredClone(previous.pin),
      previous_receipt:options.previousReceipt??structuredClone(previous),
      proposed_checkpoint:structuredClone(proposed.pin),
      proposed_receipt:options.proposedReceipt??structuredClone(proposed),
      trusted_public_key:options.key??signer.publicKey,
    });
  } finally {
    if (original===undefined) delete process.env.HOCKER_AUDIT_SECRET;
    else process.env.HOCKER_AUDIT_SECRET=original;
  }
}

test("JURIX verifies a strictly advancing checkpoint and retained predecessor within one complete snapshot",async()=>{
  const rows=await withAppendFixture([legacyRow()],async()=>{
    await appendAuditRecord(auditInput);
    await appendAuditRecord(auditInput);
    await appendAuditRecord(auditInput);
    return fixture.rows;
  });
  const previous=pinnedReceipt(rows[1]), proposed=pinnedReceipt(rows[2]);
  const result=await advanceInspect(rows,previous,proposed);
  assert.equal(result.status,"verified_checkpoint_advance");
  assert.equal(result.checkpoint_advance_verified,true);
  assert.equal(result.previous_seq,1);
  assert.equal(result.proposed_seq,2);
  assert.equal(result.proposed_matches_observed_head,false);
  assert.equal(result.signed_rows_after_proposal,1);
  assert.equal(result.local.legacy_count,1);
  assert.equal(result.local.external_anchor_verified,false);
  assert.equal(result.external_storage_verified,false);
  assert.equal(result.freshness_verified,false);
  assert.equal(result.signer_rotation_verified,false);
  assert.equal(calls.length,1,"both checkpoints must be verified in the exact same read");
  assert.equal(inserts.length,0);
  const head=await advanceInspect(rows,proposed,pinnedReceipt(rows[3]));
  assert.equal(head.checkpoint_advance_verified,true);
  assert.equal(head.proposed_matches_observed_head,true);
  assert.equal(head.signed_rows_after_proposal,0);
});

test("JURIX advance rejects later valid receipts on locally valid forks contradicting the retained checkpoint",async()=>{
  const first=signedRow(1), second=signedRow(2,first.row_hash);
  const fork=signedRow(2,first.row_hash,"replacement");
  const later=signedRow(3,fork.row_hash);
  const previous=pinnedReceipt(second), proposed=pinnedReceipt(later);
  // The single latest pin is not sufficient to prove that a newly proposed
  // checkpoint extends the previous retained pin, even with real signatures.
  assert.equal((await pinnedInspect([first,fork,later],proposed)).pinned_checkpoint_verified,true);
  const inconsistent=await advanceInspect([first,fork,later],previous,proposed);
  assert.equal(inconsistent.local.valid,true);
  assert.equal(inconsistent.checkpoint_advance_verified,false);
  assert.equal(inconsistent.status,"previous_checkpoint_mismatch");
  assert.equal(inconsistent.checkpoint_error,"anchored_hash_mismatch");
  assert.equal(calls.length,1);
  assert.equal(inconsistent.proposed_seq,null);
  for(const [older,newer] of [[previous,previous],[previous,pinnedReceipt(first)]]) {
    const denied=await advanceInspect([first,second],older,newer);
    assert.equal(denied.status,"sequence_not_advanced");
    assert.equal(denied.checkpoint_advance_verified,false);
    assert.equal(calls.length,0);
  }
});

test("JURIX advance never authorizes signer changes or stale, malformed, or substituted receipts",async()=>{
  const first=signedRow(1), second=signedRow(2,first.row_hash);
  const previous=pinnedReceipt(first), proposed=pinnedReceipt(second);
  for (const [prior,next,options,status,error] of [
    [previous,pinnedReceipt(second,otherSigner),{},"proposed_checkpoint_invalid","untrusted_signer"],
    [previous,proposed,{key:otherSigner.publicKey},"previous_checkpoint_invalid","untrusted_signer"],
    [previous,proposed,{previousReceipt:{...previous,signature:"00"}},"previous_checkpoint_invalid","receipt_invalid"],
    [previous,proposed,{proposedReceipt:{...proposed,signature:"ff".repeat(64)}},"proposed_checkpoint_invalid","receipt_invalid"],
    [previous,proposed,{proposedReceipt:previous},"proposed_checkpoint_invalid","receipt_pin_mismatch"],
    [previous,pinnedReceipt({...second,project_id:"foreign"}),{},"proposed_checkpoint_invalid","trusted_pin_invalid"],
  ]) {
    const result=await advanceInspect([first,second],prior,next,options);
    assert.equal(result.status,status);
    assert.equal(result.checkpoint_error,error);
    assert.equal(result.checkpoint_advance_verified,false);
    assert.equal(result.signer_rotation_verified,false);
    assert.equal(result.external_storage_verified,false);
    assert.equal(result.freshness_verified,false);
    assert.equal(calls.length,0);
    assert.equal(inserts.length,0);
  }
});

test("JURIX advance cannot be established without complete local verification and both exact pinned rows",async()=>{
  const first=signedRow(1), second=signedRow(2,first.row_hash);
  const previous=pinnedReceipt(first), proposed=pinnedReceipt(second);
  for(const [rows,options,status,error] of [
    [[first],{},"proposed_checkpoint_mismatch","anchored_sequence_missing"],
    [[first,second],{count:3},"local_chain_unverified","local_chain_unverified"],
    [[first,second],{secret:null},"local_chain_unverified","local_chain_unverified"],
    [[first,{...second,action:"changed"}],{},"local_chain_unverified","local_chain_unverified"],
    [[first,signedRow(2,first.row_hash,"other valid row")],{},"proposed_checkpoint_mismatch","anchored_hash_mismatch"],
  ]) {
    const result=await advanceInspect(rows,previous,proposed,options);
    assert.equal(result.status,status);
    assert.equal(result.checkpoint_error,error);
    assert.equal(result.checkpoint_advance_verified,false);
    assert.equal(result.proposed_matches_observed_head,false);
    assert.equal(result.previous_seq,null);
    assert.equal(result.signed_rows_after_proposal,null);
    assert.equal(result.signer_rotation_verified,false);
    assert.equal(result.external_storage_verified,false);
    assert.equal(result.freshness_verified,false);
    assert.equal(calls.length,1);
    assert.equal(inserts.length,0);
  }
});

// The v1 pin verifies the signed sequence, but it has no proof of a recent
// signer response. This future protocol signs the verifier's independently
// retained unpredictable challenge, not a time supplied by the signer.
// It is not a substitute for independent retention or atomic consumption.
const challengeSchema = "hocker.audit.checkpoint-challenge/v1";
const challengeTime = Date.parse("2027-01-01T20:00:00.000Z");
function challengeResponse(challenge, keyPair=signer, domain=challengeSchema) {
  const sortRecord=value=>value&&typeof value==="object"?
    Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0)
      .map(([k,v])=>[k,sortRecord(v)])):value;
  const bytes=Buffer.from(domain+"\n"+JSON.stringify(sortRecord(challenge)),"utf8");
  return {challenge,signature:sign(null,bytes,keyPair.privateKey).toString("hex")};
}
function checkResponse(pin, challenge, response, trusted_public_key=signer.publicKey) {
  return verifyAuditCheckpointChallengeResponse("hocker-one", {
    retained_checkpoint:pin, retained_challenge:challenge, response, trusted_public_key,
  });
}
function assertNoExternalClaims(result) {
  assert.equal(result.external_storage_verified,false);
  assert.equal(result.latest_checkpoint_freshness_verified,false);
  assert.equal(result.challenge_single_use_verified,false);
  assert.equal(result.local_checkpoint_row_verified,false);
  assert.equal(result.signer_rotation_verified,false);
}
test("JURIX prospective signer response requires an exact, recent independently retained challenge", async t=>{
  const row=signedRow(1),retained=pinnedReceipt(row);
  t.mock.method(Date,"now",()=>challengeTime);
  const challenge=createAuditCheckpointChallenge("hocker-one",retained.pin,signer.publicKey);
  const second=createAuditCheckpointChallenge("hocker-one",retained.pin,signer.publicKey);
  assert.equal(challenge.schema,challengeSchema);
  assert.deepEqual(challenge.pin,retained.pin);
  assert.match(challenge.nonce,/^[a-f0-9]{64}$/);
  assert.notEqual(challenge.nonce,second.nonce);
  assert.equal(challenge.issued_at_ms,challengeTime);
  assert.equal(challenge.expires_at_ms,challengeTime+60_000);
  assert.equal((await pinnedInspect([row],retained)).freshness_verified,false);
  calls.length=0; inserts.length=0;
  // The existing valid receipt cannot satisfy a challenge and an earlier
  // signed response for a different nonce cannot be reused for this one.
  const timeless=checkResponse(retained.pin,challenge,retained);
  assert.equal(timeless.challenge_response_verified,false);
  assert.equal(timeless.status,"response_invalid");
  const earlier=checkResponse(retained.pin,second,challengeResponse(challenge));
  assert.equal(earlier.challenge_response_verified,false);
  assert.equal(earlier.status,"challenge_response_mismatch");
  const exactResponse=challengeResponse(challenge);
  const good=checkResponse(retained.pin,challenge,exactResponse);
  assert.equal(good.status,"verified_challenge_response");
  assert.equal(good.challenge_response_verified,true);
  // It still proves only that the pinned signer signed these challenge bytes
  // within the verifier's window, conditional on real challenge provenance.
  assertNoExternalClaims(good);
  assert.equal(checkResponse(retained.pin,challenge,exactResponse).challenge_single_use_verified,false);
  assert.equal(calls.length,0);
  assert.equal(inserts.length,0);
});

test("JURIX rejects expired, future, extended, foreign, changed or malformed challenges", t=>{
  const row=signedRow(1),retained=pinnedReceipt(row);
  let now=challengeTime; t.mock.method(Date,"now",()=>now);
  const challenge=createAuditCheckpointChallenge("hocker-one",retained.pin,signer.publicKey);
  const response=challengeResponse(challenge);
  now=challengeTime-1;
  assert.equal(checkResponse(retained.pin,challenge,response).status,"challenge_not_current");
  now=challenge.expires_at_ms-1;
  assert.equal(checkResponse(retained.pin,challenge,response).challenge_response_verified,true);
  now=challenge.expires_at_ms;
  assert.equal(checkResponse(retained.pin,challenge,response).status,"challenge_not_current");
  now=challengeTime;
  for(const invalid of [
    {...challenge,issued_at_ms:NaN}, {...challenge,issued_at_ms:String(challengeTime)},
    {...challenge,expires_at_ms:challenge.expires_at_ms+1},
    {...challenge,nonce:challenge.nonce.toUpperCase()}, {...challenge,nonce:"0".repeat(63)},
    {...challenge,pin:{...challenge.pin,project_id:"another-project"}},
    {...challenge,extra:"unbound"}, {...challenge,get nonce(){throw Error("getter executed")}},
  ]) {
    const denied=checkResponse(retained.pin,invalid,response);
    assert.equal(denied.status,"challenge_invalid");
    assert.equal(denied.challenge_response_verified,false);
    assertNoExternalClaims(denied);
  }
  const replacement=pinnedReceipt(signedRow(1,"GENESIS","replacement"));
  const substituted={...challenge,pin:replacement.pin};
  const denied=checkResponse(retained.pin,substituted,challengeResponse(substituted));
  assert.equal(denied.status,"challenge_pin_mismatch");
  assert.equal(denied.challenge_response_verified,false);
  assert.equal(checkResponse(retained.pin,challenge,challengeResponse(substituted)).status,"challenge_response_mismatch");
});

test("JURIX challenge response denies key substitution, foreign signatures and extra fields, without storage or rotation authority",t=>{
  t.mock.method(Date,"now",()=>challengeTime);
  const retained=pinnedReceipt(signedRow(1));
  const challenge=createAuditCheckpointChallenge("hocker-one",retained.pin,signer.publicKey);
  const response=challengeResponse(challenge);
  for(const key of [otherSigner.publicKey,signer.privateKey,generateKeyPairSync("x25519").publicKey]) {
    assert.throws(()=>createAuditCheckpointChallenge("hocker-one",retained.pin,key));
    const denied=checkResponse(retained.pin,challenge,response,key);
    assert.equal(denied.status,"untrusted_signer");
    assert.equal(denied.challenge_response_verified,false);
    assertNoExternalClaims(denied);
  }
  for(const invalid of [
    challengeResponse(challenge,otherSigner),
    challengeResponse(challenge,signer,"hocker.audit.external-checkpoint/v1"),
    {...response,signature:"ff".repeat(64)}, {...response,signature:"00"},
    {...response,signature:response.signature.toUpperCase()}, {...response,extra:"unbound"},
    {...response,get signature(){throw Error("getter executed")}},
  ]) {
    const denied=checkResponse(retained.pin,challenge,invalid);
    assert.equal(denied.challenge_response_verified,false);
    assert.equal(denied.status,"response_invalid");
    assertNoExternalClaims(denied);
  }
  assert.throws(()=>createAuditCheckpointChallenge("hocker-one",{...retained.pin,project_id:"other"},signer.publicKey));
  assert.equal(checkResponse({...retained.pin,seq:0},challenge,response).status,"trusted_pin_invalid");
  assert.equal(calls.length,0);
  assert.equal(inserts.length,0);
});
