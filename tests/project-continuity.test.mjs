import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function source(path) {
  return readFile(new URL(`../${path}`, import.meta.url), "utf8");
}

test("continuity reconciler is read-only toward GitHub and writes normalized checkpoints", async () => {
  const code = await source("src/lib/project-continuity.ts");
  assert.match(code, /createContextBridgeCheckpoint/);
  assert.match(code, /\/user\/repos\?affiliation=owner/);
  assert.match(code, /github\.ecosystem/);
  assert.match(code, /supabase\.agi-evidence/);
  assert.match(code, /vercel\.hocker-one-runtime/);
  assert.match(code, /listVercelDeployments/);
  assert.match(code, /HOCKER_ONE_VERCEL_PROJECT_ID/);
  assert.match(code, /latestProduction\.state !== "READY"/);
  assert.match(code, /gitRef !== "main"/);
  assert.match(code, /main\.object\?\.sha/);
  assert.match(code, /sha !== expectedMainSha/);
  assert.match(code, /observed_at: new Date\(\)\.toISOString\(\)/);
  assert.match(code, /observed_at: observedAt/);
  assert.doesNotMatch(code, /method:\s*["'](?:POST|PUT|PATCH|DELETE)["']/i);
});

test("continuity cron fails closed and cannot activate manifests or external writes", async () => {
  const route = await source("src/app/api/context-bridge/reconcile/route.ts");
  assert.match(route, /CRON_SECRET/);
  assert.match(route, /HOCKER_ONE_INTERNAL_TOKEN/);
  assert.match(route, /timingSafeEqual/);
  assert.match(route, /manifest_activated:\s*false/);
  assert.match(route, /external_mutations:\s*false/);
  assert.match(route, /status:\s*401/);
});

test("Vercel continuity backstop stays compatible with once-daily Hobby cron", async () => {
  const config = JSON.parse(await source("vercel.json"));
  const continuity = config.crons?.find((cron) => cron.path === "/api/context-bridge/reconcile");
  assert.ok(continuity);
  assert.equal(continuity.schedule, "17 8 * * *");
});

test("required CI check reports on Markdown-only changes without running the full suite", async () => {
  const workflow = await source(".github/workflows/ci.yml");
  assert.doesNotMatch(workflow, /paths-ignore:/);
  assert.match(workflow, /name: Verify Hocker ONE/);
  assert.match(workflow, /git diff --name-only -z --no-renames/);
  assert.match(workflow, /if \[\[ "\$path" != \*\.md \]\]/);
  assert.match(workflow, /name: Check documentation diff\n\s+if: steps\.scope\.outputs\.full_suite == 'false'/);
  for (const step of ["Setup Node 22", "Install dependencies", "Regression tests", "Typecheck", "Lint", "Build", "Full dependency audit"]) {
    assert.match(workflow, new RegExp(`name: ${step}\\n\\s+if: steps\\.scope\\.outputs\\.full_suite == 'true'`));
  }
});

test("backend-only Hocker One and NOVA tables get explicit deny policies without new grants", async () => {
  const migration = await source("supabase/migrations/20260816215532_hocker_nova_service_only_policy_intent.sql");
  for (const relation of [
    "private.nova_rate_limit_buckets",
    "public.agi_chat_messages",
    "public.agi_integration_checks",
    "public.agi_runtime_tokens",
    "public.context_bridge_capabilities",
    "public.context_bridge_checkpoints",
    "public.context_bridge_coverage",
    "public.context_bridge_manifests",
    "public.context_bridge_sources",
    "public.owner_gate_approvals",
  ]) {
    assert.match(migration, new RegExp(relation.replaceAll(".", "\\.")));
  }
  assert.match(migration, /to anon, authenticated using \(false\) with check \(false\)/i);
  assert.doesNotMatch(migration, /grant\s+(select|insert|update|delete|all)/i);
});

test("agent contract requires durable recovery and milestone handoff", async () => {
  const agents = await source("AGENTS.md");
  assert.match(agents, /docs\/operations\/INDEX\.md/);
  assert.match(agents, /active handoff/i);
  assert.match(agents, /LAST_KNOWN_STATE\.md/);
  assert.match(agents, /At startup:/i);
  assert.match(agents, /At a material milestone,/i);
  assert.match(agents, /Do not duplicate the same narrative/i);
});

test("HOCKER cleanup rule is durable across code, docs and providers", async () => {
  const [agents, readme] = await Promise.all([source("AGENTS.md"), source("README.md")]);
  for (const contract of [
    /useful and current → keep/i,
    /useful but stale → rebuild\/adapt/i,
    /overlapping → merge/i,
    /no value for understanding, operating, recovering or auditing → discard/i,
  ]) {
    assert.match(agents, contract);
  }
  for (const contract of [
    /aporta y sigue vigente → conservar/i,
    /aporta pero quedó viejo → reconstruir\/adaptar/i,
    /se solapa → fusionar/i,
    /no ayuda a comprender, operar, recuperar o auditar → eliminar\/descartar/i,
  ]) {
    assert.match(readme, contract);
  }
  assert.match(agents, /Supabase/i);
  assert.match(agents, /Vercel/i);
  assert.match(agents, /`nova\.agi`/i);
  assert.match(agents, /`hocker-node-agent`/i);
});

test("current UX and score-v5 recovery contracts stay explicit without freezing mutable wrappers", async () => {
  const [readme, handoff, closure] = await Promise.all([
    source("README.md"),
    source("docs/operations/HANDOFF_2026-09-05-R2.md"),
    source("docs/operations/PLATFORM_CLOSURE_2026-08-30.md"),
  ]);

  assert.match(readme, /`\/chat`/);
  assert.match(readme, /`\/agis`/);
  assert.match(readme, /score-v5/);
  assert.match(readme, /npm ci/);
  assert.match(readme, /npm run typecheck/);

  assert.match(handoff, /Known durable baseline/i);
  assert.match(handoff, /2026\.08\.21-8/);
  assert.match(handoff, /score-v5/);
  assert.match(handoff, /Release rule/);
  assert.match(handoff, /exact-head CI/);
  assert.match(handoff, /exact-head Preview/);
  assert.match(handoff, /protected merge/);

  assert.match(closure, /PRODUCTION-READINESS HARDENING/);
  assert.match(closure, /Owner AAL1\/AAL2/);
  assert.match(closure, /score-v5/);
});

test("context freshness policy makes operational continuity event-driven and memory review-only", async () => {
  const [policy, bridge, protocol] = await Promise.all([
    source("docs/operations/CONTEXT_FRESHNESS_POLICY.md"),
    source("docs/operations/CONTEXT_BRIDGE_V1.md"),
    source("docs/operations/CONTINUITY_PROTOCOL.md"),
  ]);

  assert.match(policy, /milestone|hito/i);
  assert.match(policy, /17 8 \* \* \*/);
  assert.match(policy, /CRON_SECRET/);
  assert.match(policy, /GitHub App|webhook/i);
  assert.match(policy, /changes\.watch/);
  assert.match(policy, /renew|renov/i);
  assert.match(policy, /Memory Mirror/i);
  assert.match(policy, /revisad|review/i);
  assert.match(policy, /chat crudo|raw chat/i);
  assert.match(policy, /credencial|secret/i);
  assert.match(policy, /manifiest/i);
  assert.match(policy, /AAL2/i);
  assert.match(bridge, /capability.*evidence|evidencia.*capacidad/i);
  assert.match(protocol, /CONTEXT_FRESHNESS_POLICY\.md/);
});

test("recovery card keeps current production and certification pointers explicit", async () => {
  const state = await source("docs/operations/LAST_KNOWN_STATE.md");
  assert.match(state, /REQUERY MUTABLE FACTS BEFORE ACTION/);
  assert.match(state, /HANDOFF_2026-09-05-R2\.md/);
  const [active, historical] = state.split(/^## Prior recovery snapshot — historical, not current instructions$/m);
  assert.ok(historical, "historical recovery evidence remains separate");
  assert.match(active, /^## Current verified functional baseline$/m);
  assert.match(active, /functional main[^\n]*[a-f0-9]{40}/i);
  assert.match(active, /Vercel production[^\n]*READY/);
  assert.match(historical, /^### Historical verified pointers$/m);
  assert.match(historical, /Core AGI certification baseline: `2026\.08\.21-8` \+ `score-v5`/i);
  assert.match(state, /allow_actions=false/);
  assert.match(historical, /^### Current architecture$/m);
  assert.match(state, /Release rule/);
  assert.match(state, /Historical sources remain preserved for audit/i);
  assert.doesNotMatch(state, /32244656734|TS18047|progress possibly null/i);
  assert.doesNotMatch(state, /f122b15c8136c8885edfd24396115c6bda1b6329/);
  assert.doesNotMatch(state, /dpl_4ouB2HxXuNBkz3PBu8xDo5EQi7Pf/);
  assert.doesNotMatch(state, /9dfdc688f73f6cad69c40179c1bb3a0a831bbb45/);
});

// Keep this file focused on durable contracts; mutable status belongs in the active handoff/recovery sources.


test("live summary does not claim the dedicated NOVA runtime is live before certification", async () => {
  const live = await source("src/lib/hocker-live-summary.ts");
  assert.match(live, /runtime dedicado nova\.agi permanece sin certificación live/i);
  assert.doesNotMatch(live, /NOVA está viva y responde desde Railway/i);
});


test("Vercel checkpoint freshness comes from existing REST credentials and exact current main", async () => {
  const code = await source("src/lib/project-continuity.ts");
  const executor = await source("src/lib/vercel-runtime-executor.ts");
  assert.match(executor, /VERCEL_TOKEN/);
  assert.match(executor, /VERCEL_TEAM_ID/);
  assert.match(code, /readVercelProductionEvidence/);
  assert.match(code, /target: "production"/);
  assert.match(executor, /query\.set\("target", input\.target\)/);
  assert.match(code, /row\) => row\.target === "production"/);
  assert.match(code, /\/repos\/HockerAGI\/hocker\.one\/git\/ref\/heads\/main/);
  assert.match(code, /status: verified \? "verified" : "partial"/);
  assert.match(code, /vercel_production_rest_verification_unavailable/);
  assert.doesNotMatch(code, /VERCEL_TOKEN\s*=/);
});

test("continuity focuses PR tracking on exactly the three HOCKER core repos", async () => {
  const code = await source("src/lib/project-continuity.ts");
  const declaration = code.match(/const FOCUS_REPOSITORIES = new Set\(\[([^\]]+)\]\);/);
  assert.ok(declaration, "explicit core repo allowlist must exist");
  const repositories = [...declaration[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(repositories.sort(), [
    "hocker-node-agent",
    "hocker.one",
    "nova.agi",
  ]);
  assert.match(code, /\.filter\(\(repo\) => FOCUS_REPOSITORIES\.has\(repo\.name\)\)/);
  assert.match(code, /const pulls = await listOpenPulls\(owner, repo\.name\)/);
});
