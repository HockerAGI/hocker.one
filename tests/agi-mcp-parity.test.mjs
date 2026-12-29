import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("unified NOVA MCP loop reuses the authoritative Hocker registry", async () => {
  const runtime = await read("src/lib/agi-mcp-runtime.ts");
  assert.match(runtime, /getMcpRegistry/);
  assert.match(runtime, /isReadOnlyMcpTool/);
  assert.match(runtime, /registry\.executeTool/);
  assert.match(runtime, /MAX_TOOL_CALLS = 8/);
  assert.match(runtime, /MAX_TOOL_ARGS_BYTES = 16 \* 1024/);
  assert.match(runtime, /MCP_MUTATION_REQUIRES_HOCKER_ONE_OWNER_GATE/);
  assert.match(runtime, /execution_target: "hocker\.one\.owner-gate"/);
});

test("MCP tool results and Vercel environment values are sanitized before inference", async () => {
  const runtime = await read("src/lib/agi-mcp-runtime.ts");
  assert.match(runtime, /SENSITIVE_KEY/);
  assert.match(runtime, /"\[redacted\]"/);
  assert.match(runtime, /env\\\.list\|list_env\|list_environment_variables/);
  assert.match(runtime, /key\.toLowerCase\(\) === "value"/);
  assert.doesNotMatch(runtime, /process\.env\[[^\]]+\].*sanitized_payload/s);
});

test("unified chat executes at most one read-tool round and defers mutations", async () => {
  const runtime = await read("src/lib/unified-nova-chat-runtime.ts");
  assert.match(runtime, /parseAgiMcpEnvelope/);
  assert.match(runtime, /executeAgiMcpToolCalls/);
  assert.match(runtime, /collectAgiMcpDeferredActions/);
  assert.match(runtime, /buildAgiMcpResultBlock/);
  assert.match(runtime, /deferred_actions: deferredActions/);
  assert.match(runtime, /owner_gate_only/);
  const executeCount = (runtime.match(/executeAgiMcpToolCalls\(/g) ?? []).length;
  assert.equal(executeCount, 1);
});

test("raw MCP tool-call JSON is never used as a public NOVA reply", async () => {
  const runtime = await read("src/lib/unified-nova-chat-runtime.ts");
  assert.match(runtime, /function publicReplyFromToolEnvelope/);
  assert.match(runtime, /tool_call_count > 0/);
  assert.match(runtime, /phase === "post-tool"/);
  assert.match(runtime, /No ejecuté una segunda ronda automáticamente/);
  assert.doesNotMatch(runtime, /finalReply\s*=\s*safeText\(followUpEnvelope\.reply\s*\|\|\s*finalCompletion\.text\)/);
});

test("Hocker One is primary and dedicated NOVA cannot succeed without durable fallback import", async () => {
  const route = await read("src/app/api/nova/chat/route.ts");
  const unifiedCall = route.indexOf("runToolEnabledUnifiedNovaChat");
  const dedicatedFetch = route.indexOf('fetch(`${baseUrl}/api/v1/chat`');
  const durableImport = route.indexOf("persistDedicatedNovaFallbackTurn");
  assert.ok(unifiedCall >= 0);
  assert.ok(dedicatedFetch > unifiedCall);
  assert.ok(durableImport >= 0);
  assert.match(route, /memory_import_failed/);
  assert.match(route, /fallback_memory_imported: true/);
});

test("same thread and request trace identify a turn across runtime fallback", async () => {
  const route = await read("src/app/api/nova/chat/route.ts");
  const store = await read("src/lib/agi-session-store.ts");
  assert.match(route, /const requestThreadId = parsed\.data\.thread_id \?\? randomUUID\(\)/);
  assert.match(route, /const requestTraceId = randomUUID\(\)/);
  assert.match(route, /thread_id: requestThreadId/);
  assert.match(route, /trace_id: requestTraceId/);
  assert.match(route, /request_trace_id: requestTraceId/);
  assert.match(store, /`\$\{input\.request_trace_id\}:user`/);
  assert.match(store, /`\$\{input\.request_trace_id\}:assistant`/);
});

// Isolated module boundary: no real registry, Supabase or model transport.
test("specialist dispatch cannot trust model counters or exceed the server turn budget across rounds", async () => {
  const { registerHooks } = await import("node:module");
  const writes = [];
  let readinessChecks = 0;
  const mocks = {
    "@/lib/mcp/mcp-policy": { MCP_PROVIDER_IDS: ["agi", "github"], assertMcpReadToolPolicy: () => {}, isKnownMcpProviderId: () => true, isReadOnlyMcpTool: () => true },
    "@/lib/mcp/mcp-registry": { getMcpRegistry: () => ({ isInitialized: true, getStatus: () => ({ providers: [] }) }) },
    "@/lib/github-runtime-executor": { hasGitHubRuntimeToken: () => false },
    "@/lib/nova-github-proposal": { NOVA_GITHUB_PROPOSAL_TOOL: "propose_code_change", parseNovaGithubCodeProposal: () => {}, serializeNovaGithubProposalArgs: () => {} },
    "@/lib/mcp/mcp-github-read-arguments": { normalizeGitHubListCommitsArguments: () => {} },
    "@/lib/serverless-agi-runtime": { createServerlessAgiTask: async (params) => {
      writes.push(params);
      if (params.subject === "uncertain") throw Error("fixture_uncertain");
      return { ok: true, task_id: "task-" + writes.length };
    } },
    "@/lib/nova-agi-delegation-gate": { inspectNovaDelegationReadiness: async () => { readinessChecks++; return { ready: true }; }, novaDelegationDispatchConfigured: () => true },
    "@/lib/hocker-capabilities-contract": { getHockerCapabilitiesContract: () => ({ capabilities: [] }) },
  };
  globalThis.__delegationBudgetTestMocks = mocks;
  const hook = registerHooks({ resolve(spec, context, next) {
    if (spec === "@/lib/hocker-agi-operational" || spec === "@/lib/hocker-agi-canon") {
      return { url: new URL("../src/lib/" + spec.split("/").at(-1) + ".ts", import.meta.url).href, shortCircuit: true };
    }
    if (!mocks[spec]) return next(spec, context);
    const code = Object.keys(mocks[spec]).map(k =>
      "export const " + k + "=globalThis.__delegationBudgetTestMocks[" + JSON.stringify(spec) + "][" + JSON.stringify(k) + "];"
    ).join("\n");
    return { url: "data:text/javascript," + encodeURIComponent(code), shortCircuit: true };
  } });
  let runtime;
  try { runtime = await import("../src/lib/agi-mcp-runtime.ts"); }
  finally { hook.deregister(); delete globalThis.__delegationBudgetTestMocks; }
  const parent = "00000000-0000-4000-8000-000000000011";
  const call = (id, args = {}) => ({ id: String(id), provider: "agi", tool: "delegate", qualified_name: "agi.delegate",
    args: { agi_id: "hostia", subject: "bounded test", body: "isolated test", intent: "analysis", write_policy: "read_only", ...args } });
  const opts = { project_id: "hocker-one", allow_actions: true, parent_run_id: parent, source_agi_id: "nova", created_by: "fixture" };
  const missing = await runtime.executeAgiMcpToolCalls([call("no-budget")], opts);
  assert.equal(missing[0].executed, false, "no request-scoped budget must deny before any write");
  assert.equal(writes.length, 0);
  const budget = runtime.createRootDelegationBudget("hocker-one");
  const scoped = { ...opts, delegation_budget: budget };
  for (const invalid of [-1, 0.5, "0", 1, null, NaN, Infinity]) {
    for (const field of ["delegation_depth", "delegation_fanout"]) {
      const result = await runtime.executeAgiMcpToolCalls([call(field + String(invalid), { [field]: invalid })], scoped);
      assert.equal(result[0].executed, false);
    }
  }
  for (const mismatch of [{ source_agi_id: "shadows" }, { project_id: "other" }, { parent_run_id: "bad" }]) {
    const result = await runtime.executeAgiMcpToolCalls([call("mismatch")], { ...scoped, ...mismatch });
    assert.equal(result[0].executed, false);
  }
  for (const invalid of [null, "", " ", ["hostia"], { id: "hostia" }, "host!ia", "constructor", "unknown", "shadows", "shadows_ia"]) {
    const denied = await runtime.executeAgiMcpToolCalls([call("invalid-identity", { agi_id: invalid })], scoped);
    assert.equal(denied[0].executed, false);
  }
  assert.equal(writes.length, 0); assert.equal(readinessChecks, 0);
  const first = await runtime.executeAgiMcpToolCalls(Array.from({length: 5}, (_, i) => call(i, i === 0 ? { subject: "uncertain" } : {})), scoped);
  assert.equal(first.filter(r => r.executed).length, 4);
  const foreignParent = await runtime.executeAgiMcpToolCalls([call("foreign")], { ...scoped, parent_run_id: "00000000-0000-4000-8000-000000000022" });
  assert.equal(foreignParent[0].executed, false);
  const second = await runtime.executeAgiMcpToolCalls(Array.from({length: 5}, (_, i) => call(i + 5)), scoped);
  assert.equal(second.filter(r => r.executed).length, 3);
  assert.equal(writes.length, 8, "uncertain DB outcome still consumes one server slot");
  assert.deepEqual(writes.map(r => r.delegation_fanout), [1,2,3,4,5,6,7,8]);
  assert.ok(writes.every(r => r.delegation_depth === 1 && r.parent_run_id === parent));
  assert.ok(writes.every(r => r.context.delegation_depth === 1 && r.context.delegation_fanout === r.delegation_fanout));
  assert.ok(second.slice(3).every(r => r.result.error === "AGI_DELEGATION_LIMIT_REACHED"));
  const aliasScoped = { ...opts, delegation_budget: runtime.createRootDelegationBudget("hocker-one") };
  for (const variant of ["CANDY-ADS", "candy"]) {
    const result = await runtime.executeAgiMcpToolCalls([call("alias-replay", { agi_id: variant })], aliasScoped);
    assert.equal(result[0].executed, true);
  }
  assert.equal(writes[8].to_agi, "candy");
  assert.equal(writes[9].to_agi, "candy");
  assert.equal(writes[8].idempotency_key, writes[9].idempotency_key);
});
