import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { probeCloudflareWorkersAiReadiness as probe } from "../src/lib/cloudflare-workers-ai-readiness.ts";

const env = { VERCEL_ENV: "production", CLOUDFLARE_ACCOUNT_ID: "e53a864ed398f9d933c88b8a2c68c52b", CLOUDFLARE_WORKERS_AI_API_TOKEN: "fixture-secret" };
const model = "@cf/zai-org/glm-4.7-flash";
const response = (result, status = 200) => new Response(JSON.stringify(result), { status });

test("one authenticated metadata GET, never inference, billing or secret disclosure", async () => {
  let calls = 0;
  let request;
  const actual = await probe(env, async (url, options) => {
    calls++;
    request = { url, options };
    return response({ success: true, result: [{ name: model }] });
  });
  assert.equal(calls, 1);
  assert.equal(request.url.origin, "https://api.cloudflare.com");
  assert.equal(request.url.pathname, "/client/v4/accounts/" + env.CLOUDFLARE_ACCOUNT_ID + "/ai/models/search");
  assert.equal(request.url.searchParams.get("search"), "glm-4.7-flash");
  assert.equal(request.options.method, "GET");
  assert.equal(request.options.headers.Authorization, "Bearer fixture-secret");
  assert.equal(request.options.redirect, "error");
  assert.equal(request.options.body, undefined);
  assert.deepEqual(actual, { state: "verified_read", verified_read: true, model, inference_verified: false, billing_verified: false, model_requests: 0 });
  assert.ok(!JSON.stringify(actual).includes("fixture-secret"));
});

test("preview, missing credential and wrong account never contact provider", async () => {
  let calls = 0;
  const deny = async () => { calls++; throw Error("unexpected provider request"); };
  for (const [overrides, state] of [[{ VERCEL_ENV: "preview" }, "production_required"], [{ CLOUDFLARE_WORKERS_AI_API_TOKEN: "" }, "not_configured"], [{ CLOUDFLARE_ACCOUNT_ID: "other" }, "not_configured"]]) {
    const actual = await probe({ ...env, ...overrides }, deny);
    assert.equal(actual.state, state);
    assert.equal(actual.verified_read, false);
  }
  assert.equal(calls, 0);
});

test("401 and 403 rejected without returning provider body", async () => {
  for (const status of [401, 403]) {
    const actual = await probe(env, async () => response({ message: "fixture-secret" }, status));
    assert.equal(actual.state, "authentication_rejected");
    assert.equal(actual.verified_read, false);
    assert.ok(!JSON.stringify(actual).includes("fixture-secret"));
  }
});

test("empty or unrelated model listing cannot verify readiness", async () => {
  for (const result of [[], [{ name: "other" }]]) {
    assert.equal((await probe(env, async () => response({ success: true, result }))).state, "model_not_listed");
  }
});

test("malformed and failed provider responses fail closed", async () => {
  assert.equal((await probe(env, async () => response({ success: false, result: [] }))).state, "invalid_response");
  assert.equal((await probe(env, async () => response({}, 429))).state, "provider_unavailable");
  assert.equal((await probe(env, async () => { throw Error("fixture-secret"); })).state, "provider_unavailable");
});

test("opt-in probe requires Owner gate before provider request", async () => {
  const route = await readFile(new URL("../src/app/api/agi/runtime/integrations/readiness/route.ts", import.meta.url), "utf8");
  const gate = route.indexOf("await requireOwnerAal2Api(PROJECT_ID)");
  const optIn = route.indexOf('searchParams.get("verify_workers_ai") === "1"');
  const call = route.indexOf("await probeCloudflareWorkersAiReadiness()");
  assert.ok(gate >= 0 && optIn > gate && call > optIn);
  assert.match(route, /Cache-Control": "no-store/);
});
