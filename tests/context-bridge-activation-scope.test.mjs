import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { meetsHockerActivationPolicy } from "../src/lib/context-bridge-activation-policy.ts";

const providers = ["chatgpt", "codex", "github", "google_drive", "supabase", "vercel"];
const manifest = (overrides = {}) => ({
  project_id: "hocker-one",
  scope: "global",
  required_providers: providers,
  max_staleness_hours: 168,
  ...overrides,
});

test("Hocker global and release activation require all six fresh providers", () => {
  assert.equal(meetsHockerActivationPolicy(manifest(), providers), true);
  assert.equal(meetsHockerActivationPolicy(manifest({ scope: "release" }), providers), true);
  assert.equal(meetsHockerActivationPolicy(manifest({ required_providers: ["github"] }), providers), false);
  assert.equal(meetsHockerActivationPolicy(manifest({ max_staleness_hours: 169 }), providers), false);
  assert.equal(meetsHockerActivationPolicy(manifest({ required_providers: Array(6).fill("github") }), providers), false);
  assert.equal(meetsHockerActivationPolicy(manifest({ scope: "repository", required_providers: ["github"], max_staleness_hours: 720 }), providers), true);
  assert.equal(meetsHockerActivationPolicy(manifest({ project_id: "other-project", required_providers: ["github"], max_staleness_hours: 720 }), providers), true);
});

test("activation binds Owner AAL2 to requested project before admin writes", async () => {
  const route = await readFile(new URL("../src/app/api/context-bridge/manifests/activate/route.ts", import.meta.url), "utf8");
  const initialGate = route.indexOf("requireOwnerAal2Api()");
  const parsed = route.indexOf("ContextBridgeManifestSchema.safeParse(body)");
  const scopedGate = route.indexOf("requireOwnerAal2Api(parsed.data.project_id)");
  const create = route.indexOf("createContextBridgeManifest(", parsed);
  assert.ok(initialGate >= 0 && parsed > initialGate && scopedGate > parsed && create > scopedGate);
  assert.match(route, /meetsHockerActivationPolicy\(parsed\.data, CONTEXT_BRIDGE_PROVIDERS\)/);
});

test("Hocker activation screen cannot submit a looser freshness window", async () => {
  const panel = await readFile(new URL("../src/app/owner/context-bridge/ContextBridgeActivationPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /max=\{168\}/);
  assert.match(panel, /freshnessHours <= 168/);
  assert.match(panel, /currentProofs && validFreshness && Number\.isFinite\(checkedAtMs\)/);
  assert.match(panel, /&& validFreshness\s*&& currentCoverageComplete/);
});
