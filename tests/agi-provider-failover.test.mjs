import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("AGI router is provider-independent and Gateway is not a single point of failure", async () => {
  const router = await read("src/lib/agi-model-router.ts");
  const types = await read("src/lib/agi-model-providers/types.ts");
  for (const route of ["vercel-gateway", "openai-direct", "gemini-direct", "anthropic-direct", "ollama"]) {
    assert.match(types, new RegExp(route));
  }
  assert.match(router, /completeAgi/);
  assert.match(router, /vercel-gateway/);
  assert.match(router, /openai-direct/);
  assert.match(router, /gemini-direct/);
  assert.match(router, /anthropic-direct/);
  assert.match(router, /ollama/);
  assert.match(router, /429|quota|balance|rate/i);
  assert.match(router, /401|403/);
  assert.match(router, /5\d\d|>=\s*500|timeout/i);
});

test("direct provider adapters use independent endpoints", async () => {
  const openai = await read("src/lib/agi-model-providers/openai.ts");
  const gemini = await read("src/lib/agi-model-providers/gemini.ts");
  const anthropic = await read("src/lib/agi-model-providers/anthropic.ts");
  const ollama = await read("src/lib/agi-model-providers/ollama.ts");
  assert.match(openai, /api\.openai\.com\/v1\/responses/);
  assert.match(openai, /store: false/);
  assert.match(gemini, /generativelanguage\.googleapis\.com/);
  assert.match(anthropic, /api\.anthropic\.com\/v1\/messages/);
  assert.match(ollama, /\/api\/chat/);
});

test("provider and model remain telemetry while the public identity stays NOVA", async () => {
  const runtime = await read("src/lib/unified-nova-chat-runtime.ts");
  assert.match(runtime, /provider: finalCompletion\.provider/);
  assert.match(runtime, /model: finalCompletion\.model/);
  assert.match(runtime, /Identidad pública: NOVA/);
  assert.match(runtime, /La identidad pública siempre es NOVA/);
  assert.match(runtime, /No menciones proveedores, modelos, créditos, cuotas, balance, fallback/);
  assert.match(runtime, /owner_gate_only/);
});


test("NUMIA token evidence validates untrusted provider counts without inventing zero, cost, or total", async () => {
  const { normalizeAgiUsage, deriveAgiUsageFromComponents } = await import("../src/lib/agi-model-providers/types.ts");
  const empty = { tokens_in: null, tokens_out: null, total_tokens: null };
  for (const malformed of [undefined, null, 0, "", [], {}]) {
    assert.deepEqual(normalizeAgiUsage(malformed), empty);
  }
  for (const token of [undefined, null, "", "12", false, -1, 1.5, NaN, Infinity, 2_147_483_648, Number.MAX_SAFE_INTEGER + 1]) {
    assert.deepEqual(normalizeAgiUsage({ tokens_in: token, tokens_out: token, total_tokens: token }), empty);
  }
  assert.deepEqual(normalizeAgiUsage({ tokens_in: 0, tokens_out: 4 }), { tokens_in: 0, tokens_out: 4, total_tokens: null });
  assert.deepEqual(normalizeAgiUsage({ tokens_in: 12, tokens_out: 8, total_tokens: 25, cost_usd: 0 }), { tokens_in: 12, tokens_out: 8, total_tokens: 25 });
  assert.deepEqual(normalizeAgiUsage({ tokens_in: 2_147_483_647, tokens_out: "6", total_tokens: 59 }), { tokens_in: 2_147_483_647, tokens_out: null, total_tokens: 59 });
  assert.deepEqual(normalizeAgiUsage({ total_tokens: 8 }), { tokens_in: null, tokens_out: null, total_tokens: 8 });
  assert.deepEqual(deriveAgiUsageFromComponents(-1, 10), { tokens_in: null, tokens_out: 10, total_tokens: null });
  assert.deepEqual(deriveAgiUsageFromComponents(3, "7"), { tokens_in: 3, tokens_out: null, total_tokens: null });
  assert.deepEqual(deriveAgiUsageFromComponents(0, 7), { tokens_in: 0, tokens_out: 7, total_tokens: 7 });
  assert.deepEqual(deriveAgiUsageFromComponents(2_147_483_647, 1), { tokens_in: 2_147_483_647, tokens_out: 1, total_tokens: null });
});

test("NUMIA usage boundary is used on the central router, worker and canonical chat before persistence", async () => {
  const [router, legacy, runtime, store, persistence, historicalPersistence] = await Promise.all([
    read("src/lib/agi-model-router.ts"),
    read("src/lib/serverless-agi-runtime.ts"),
    read("src/lib/unified-nova-chat-runtime.ts"),
    read("src/lib/agi-session-store.ts"),
    read("supabase/migrations/20260816215830_unified_agi_sessions.sql"),
    read("supabase/migrations/20260803010205_atomic_serverless_nova_chat_persistence.sql"),
  ]);
  assert.match(router, /return \{ \.\.\.result, usage: normalizeAgiUsage\(result\.usage\), attempts \}/);
  assert.match(legacy, /usage: normalizeAgiUsage\(\{[\s\S]*?tokens_in: payload\.usage\?\.prompt_tokens \?\? null/);
  assert.match(legacy, /usage: completion\.usage,/);
  // The active chat must preserve normalized intermediate and final counts,
  // with the canonical append RPC preserving null, not inventing zero.
  assert.match(runtime, /tokens_in: input\.completion\.usage\.tokens_in,/);
  assert.match(runtime, /tokens_out: input\.completion\.usage\.tokens_out,/);
  assert.match(runtime, /const assistantMessage = await appendAgiMessage\(\{[\s\S]*?tokens_in: finalCompletion\.usage\.tokens_in,[\s\S]*?tokens_out: finalCompletion\.usage\.tokens_out,/);
  assert.match(store, /p_tokens_in: input\.tokens_in \?\? null,/);
  assert.match(store, /p_tokens_out: input\.tokens_out \?\? null,/);
  assert.match(persistence, /p_tokens_in, p_tokens_out, coalesce\(p_meta/);
  assert.match(persistence, /insert into public\.llm_usage[\s\S]*?p_tokens_in, p_tokens_out,/);
  assert.doesNotMatch(persistence, /coalesce\(p_tokens_(?:in|out),\s*0\)/i);
  // Historical SQL remains null-preserving, but the dormant application entry
  // point cannot invoke that old persistence path or any model.
  assert.match(historicalPersistence, /p_tokens_in,\s*p_tokens_out,\s*coalesce\(p_usage_meta/);
  assert.doesNotMatch(historicalPersistence, /coalesce\(p_tokens_(?:in|out),\s*0\)/i);
  const dormant = legacy.slice(legacy.indexOf("export async function runServerlessNovaChat("))
    .replace(/\/\/[^\n]*/g, "");
  assert.match(dormant, /throw new Error\("NOVA_LEGACY_CHAT_DISABLED_USE_CANONICAL_RUNTIME"\)/);
  assert.doesNotMatch(dormant, /p_tokens_(?:in|out)|callServerlessAgiModel\(|\b(?:db|rpcDb|fetch)\(|\.(?:from|rpc|insert|update)\(/);
});


test("NUMIA usage stays unknown across central and direct Cloudflare, legacy Gateway, Anthropic and Ollama code paths (network disabled)", async () => {
  const { spawnSync } = await import("node:child_process");
  // Isolate the alias loader, local fixture flags, and the fetch stub. Do not
  // inherit provider credentials, contact services, execute a model, or touch DB.
  const root = new URL("../", import.meta.url).href;
  const script = `
    import assert from "node:assert/strict";
    import { registerHooks } from "node:module";
    const root = ${JSON.stringify(root)};
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === "@/lib/supabase-admin") {
          return { url: "data:text/javascript,export function createAdminSupabase(){throw new Error('DB disabled in usage laboratory')}", shortCircuit: true };
        }
        if (specifier === "server-only") {
          return { url: "data:text/javascript,export {}", shortCircuit: true };
        }
        if (specifier.startsWith("@/")) {
          return nextResolve(new URL("src/" + specifier.slice(2) + ".ts", root).href, context);
        }
        return nextResolve(specifier, context);
      },
    });
    const { completeAgi } = await import(new URL("src/lib/agi-model-router.ts", root));
    const { callServerlessAgiModel } = await import(new URL("src/lib/serverless-agi-runtime.ts", root));
    const { getHockerAgiCanon } = await import(new URL("src/lib/hocker-agi-canon.ts", root));
    const { CF_FREE_ACCOUNT } = await import(new URL("src/lib/cloudflare-zero-credit-policy.ts", root));
    const fakeToken = "local-test-not-a-credential";
    let expectedUrl;
    let calls = 0;
    let usage;
    globalThis.fetch = async (url, options) => {
      assert.equal(String(url), expectedUrl, "no uncontrolled network");
      assert.equal(options.method, "POST");
      assert.equal(options.headers.Authorization, "Bearer " + fakeToken);
      calls += 1;
      return Response.json({ choices: [{ message: { content: "fixture" } }], usage });
    };

    // Current free route; flags and token are disposable process-only fixtures.
    process.env.AGI_ZERO_CREDIT_ONLY = "true";
    process.env.CLOUDFLARE_WORKERS_AI_ENABLED = "true";
    process.env.CLOUDFLARE_WORKERS_AI_FREE_PLAN_VERIFIED = "true";
    process.env.CLOUDFLARE_ACCOUNT_ID = CF_FREE_ACCOUNT;
    process.env.CLOUDFLARE_WORKERS_AI_API_TOKEN = fakeToken;
    expectedUrl = "https://api.cloudflare.com/client/v4/accounts/" + CF_FREE_ACCOUNT + "/ai/v1/chat/completions";
    usage = { prompt_tokens: "41", completion_tokens: -1, total_tokens: 2_147_483_648 };
    let result = await completeAgi({ messages: [{ role: "user", content: "fixture" }], free_only: true });
    assert.equal(result.route, "cloudflare-workers-ai");
    assert.deepEqual(result.usage, { tokens_in: null, tokens_out: null, total_tokens: null });
    usage = { prompt_tokens: 0, completion_tokens: 7 };
    result = await completeAgi({ messages: [{ role: "user", content: "fixture" }], free_only: true });
    assert.deepEqual(result.usage, { tokens_in: 0, tokens_out: 7, total_tokens: null });

    const { cloudflareWorkersAiProvider } = await import(new URL("src/lib/agi-model-providers/cloudflare-workers-ai.ts", root));
    usage = { prompt_tokens: -1, completion_tokens: "7", total_tokens: 11 };
    const directInput = { messages: [{ role: "user", content: "fixture" }], free_only: true };
    const invalidDirect = await cloudflareWorkersAiProvider.complete(directInput);
    assert.deepEqual(invalidDirect.usage, { tokens_in: null, tokens_out: null, total_tokens: 11 });
    usage = { prompt_tokens: 6, completion_tokens: 2, total_tokens: 11 };
    const validDirect = await cloudflareWorkersAiProvider.complete(directInput);
    assert.deepEqual(validDirect.usage, { tokens_in: 6, tokens_out: 2, total_tokens: 11 });

    // Legacy Gateway function is tested only in this isolated fixture; no
    // routing/credential changes in the application or provider.
    process.env.AGI_ZERO_CREDIT_ONLY = "false";
    expectedUrl = "https://ai-gateway.vercel.sh/v1/chat/completions";
    const canon = getHockerAgiCanon("numia");
    assert.ok(canon);
    const profile = { id: canon.id, name: canon.name, canon, meta: {} };
    usage = { prompt_tokens: null, completion_tokens: 1.5, total_tokens: 9 };
    const legacy = await callServerlessAgiModel({ profile, prompt: "fixture", oidc_token: fakeToken });
    assert.deepEqual(legacy.usage, { tokens_in: null, tokens_out: null, total_tokens: 9 });
    usage = { prompt_tokens: 6, completion_tokens: 2, total_tokens: 11 };
    const separateTotal = await callServerlessAgiModel({ profile, prompt: "fixture", oidc_token: fakeToken });
    assert.deepEqual(separateTotal.usage, { tokens_in: 6, tokens_out: 2, total_tokens: 11 });

    // Component-only adapters preserve their existing valid derived sum but
    // must not combine malformed input with another positive count.
    const { anthropicDirectProvider } = await import(new URL("src/lib/agi-model-providers/anthropic.ts", root));
    const { ollamaProvider } = await import(new URL("src/lib/agi-model-providers/ollama.ts", root));
    const input = { messages: [{ role: "user", content: "fixture" }] };
    process.env.ANTHROPIC_API_KEY = fakeToken;
    process.env.ANTHROPIC_MODEL = "fixture-model";
    let raw = { content: [{ type: "text", text: "fixture" }], usage: { input_tokens: -4, output_tokens: 9 } };
    globalThis.fetch = async (url, options) => {
      assert.equal(String(url), "https://api.anthropic.com/v1/messages");
      assert.equal(options.method, "POST");
      assert.equal(options.headers["x-api-key"], fakeToken);
      calls += 1;
      return Response.json(raw);
    };
    let derived = await anthropicDirectProvider.complete(input);
    assert.deepEqual(derived.usage, { tokens_in: null, tokens_out: 9, total_tokens: null });
    raw = { content: [{ type: "text", text: "fixture" }], usage: { input_tokens: 0, output_tokens: 7 } };
    derived = await anthropicDirectProvider.complete(input);
    assert.deepEqual(derived.usage, { tokens_in: 0, tokens_out: 7, total_tokens: 7 });
    process.env.OLLAMA_BASE_URL = "http://localhost:1";
    process.env.OLLAMA_MODEL = "fixture-model";
    raw = { message: { content: "fixture" }, prompt_eval_count: 0.5, eval_count: 3 };
    globalThis.fetch = async (url, options) => {
      assert.equal(String(url), "http://localhost:1/api/chat");
      assert.equal(options.method, "POST");
      calls += 1;
      return Response.json(raw);
    };
    derived = await ollamaProvider.complete(input);
    assert.deepEqual(derived.usage, { tokens_in: null, tokens_out: 3, total_tokens: null });
    raw = { message: { content: "fixture" }, prompt_eval_count: 8, eval_count: 2 };
    derived = await ollamaProvider.complete(input);
    assert.deepEqual(derived.usage, { tokens_in: 8, tokens_out: 2, total_tokens: 10 });
    assert.equal(calls, 10);
  `;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { PATH: process.env.PATH ?? "" }, encoding: "utf8", timeout: 15_000,
  });
  assert.equal(child.status, 0, child.stderr || String(child.error ?? ""));
});
