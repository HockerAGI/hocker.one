import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

// Isolated unit boundary only: the fake query records filters and emulates a
// conditional row update. No database, provider or Owner action is executed.
async function loadFinalizer(row, persistenceMode = "normal") {
  const source = await read("src/lib/agi-action-execution.ts");
  const start = source.indexOf("export async function finalizeClaimedAgiAction(");
  const end = source.indexOf("export async function listAgiActions(", start);
  assert.ok(start >= 0 && end > start, "claim finalizer must exist");
  const output = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const calls = [];
  let patch;
  const query = {
    from(table) { assert.equal(table, "agi_action_queue"); return this; },
    update(value) { patch = value; return this; },
    eq(key, value) { calls.push([key, value]); return this; },
    select() { return this; },
    async maybeSingle() {
      if (persistenceMode === "throw") throw new Error("connection lost");
      if (persistenceMode === "error") return { data: null, error: { message: "database unavailable" } };
      const matches = calls.every(([key, value]) => row[key] === value);
      if (!matches) return { data: null, error: null };
      Object.assign(row, patch);
      return { data: row, error: null };
    },
  };
  const mod = { exports: {} };
  vm.runInNewContext(output, {
    module: mod, exports: mod.exports, createAdminSupabase: () => query,
  });
  return { finalize: mod.exports.finalizeClaimedAgiAction, calls };
}

const claim = () => ({
  id: "action-a", project_id: "project-a", status: "executing",
  lock_owner: "worker-a", locked_at: "2026-12-13T00:00:00.000Z",
});

test("claimed worker finalizes only its exact project, action, state and lock", async () => {
  for (const terminal of ["executed", "execution_failed"]) {
    const original = claim();
    const row = { ...original };
    const { finalize, calls } = await loadFinalizer(row);
    await finalize(original, { status: terminal });
    assert.deepEqual(calls, [
      ["project_id", "project-a"], ["id", "action-a"],
      ["status", "executing"], ["lock_owner", "worker-a"],
    ]);
    assert.equal(row.status, terminal);
    assert.equal(row.lock_owner, null);
    assert.equal(row.locked_at, null);
  }
});

test("stale claims cannot overwrite changed project, action, state or lock", async () => {
  for (const change of [
    { project_id: "project-b" }, { id: "action-b" },
    { status: "approved" }, { status: "executed" }, { lock_owner: "worker-b" },
  ]) {
    const row = { ...claim(), ...change };
    const before = { ...row };
    const { finalize } = await loadFinalizer(row);
    await assert.rejects(finalize(claim(), { status: "executed" }), /AGI_EXECUTION_CLAIM_LOST_RECONCILIATION_REQUIRED/);
    assert.deepEqual(row, before);
  }
});

test("missing claim or nonterminal result fails before any update", async () => {
  const row = claim();
  const { finalize, calls } = await loadFinalizer(row);
  await assert.rejects(finalize({ ...claim(), lock_owner: null }, { status: "executed" }), /AGI_EXECUTION_CLAIM_REQUIRED/);
  await assert.rejects(finalize(claim(), { status: "approved" }), /AGI_EXECUTION_TERMINAL_STATUS_REQUIRED/);
  assert.equal(calls.length, 0);
});

test("GitHub, Vercel and MCP use the shared finalizer for both terminal paths", async () => {
  const [worker, router] = await Promise.all([
    read("src/lib/agi-action-execution.ts"),
    read("src/lib/agi-action-execution-router.ts"),
  ]);
  assert.equal((worker.match(/finalizeClaimedAgiAction\((?:item|claimed), \{/g) ?? []).length, 4);
  assert.equal((router.match(/finalizeClaimedAgiAction\(item, \{/g) ?? []).length, 2);
});

test("failed terminal writes persist uncertainty and disallow automatic retry", async () => {
  const row = claim();
  const { finalize } = await loadFinalizer(row);
  await finalize({ ...row }, {
    status: "execution_failed",
    execution_result: { ok: false, worker: "test", automatic_retry: true },
  });
  assert.equal(row.execution_result.provider_outcome, "unconfirmed");
  assert.equal(row.execution_result.reconciliation_required, true);
  assert.equal(row.execution_result.automatic_retry, false);
  assert.equal(row.execution_result.worker, "test");
  assert.equal(row.status, "execution_failed");
});

test("successful terminal writes preserve actual result without adding recovery flags", async () => {
  const row = claim();
  const { finalize } = await loadFinalizer(row);
  await finalize({ ...row }, { status: "executed", execution_result: { ok: true } });
  assert.equal(row.execution_result.ok, true);
  assert.equal(Object.hasOwn(row.execution_result, "provider_outcome"), false);
});

test("uncertain persistence reports a stable 503 and never writes a second result", async () => {
  for (const mode of ["throw", "error"]) {
    for (const terminal of ["executed", "execution_failed"]) {
      const row = claim();
      const before = { ...row };
      const { finalize, calls } = await loadFinalizer(row, mode);
      await assert.rejects(finalize({ ...row }, { status: terminal }), {
        message: "AGI_EXECUTION_RESULT_PERSISTENCE_UNCONFIRMED", status: 503,
      });
      assert.equal(calls.length, 4);
      assert.deepEqual(row, before);
    }
  }
});

test("MCP failure path does not suppress uncertain finalization", async () => {
  const router = await read("src/lib/agi-action-execution-router.ts");
  assert.doesNotMatch(router, /Preserve the original execution failure; the stale lock remains/);
  assert.match(router, /await finalizeClaimedAgiAction\(item, \{\s*status: "execution_failed"/);
});
