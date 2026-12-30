import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

const CANONICAL_IDS = [
  "nova",
  "syntia",
  "vertx",
  "jurix",
  "curvewind",
  "numia",
  "nova_ads",
  "candy",
  "pro_ia",
  "hostia",
  "trackhok",
  "nexpa",
  "chido_wins",
  "chido_gerente",
  "shadows",
  "revia",
];

test("canon contains exactly the 16 approved AGI identities", async () => {
  const source = await read("src/lib/hocker-agi-canon.ts");
  const ids = [...source.matchAll(/\n\s{4}"id": "([a-z_]+)"/g)].map((match) => match[1]);

  assert.deepEqual(ids, CANONICAL_IDS);
  assert.match(source, /HOCKER_AGI_CANON_VERSION = "12\.6C\.1B"/);
  assert.match(source, /Arquitecto de Ingresos y motor comercial autónomo supervisado/);
});

test("operational layer owns aliases, full routing and Shadows fail-closed", async () => {
  const source = await read("src/lib/hocker-agi-operational.ts");

  for (const id of CANONICAL_IDS) {
    assert.match(source, new RegExp(`\\b${id}: \\[|profile: "${id}"|"${id}"`));
  }

  for (const profile of [
    "curvewind",
    "candy",
    "pro_ia",
    "trackhok",
    "nexpa",
    "chido_wins",
    "chido_gerente",
  ]) {
    assert.match(source, new RegExp(`profile: "${profile}"`));
  }

  assert.match(source, /return id !== null && id !== "shadows"/);
  assert.match(source, /if \(id === "shadows"\) return "planned"/);
  assert.match(source, /canon_version: HOCKER_AGI_CANON_VERSION/);
});

test("runtime catalog uses canon and never enables code-only tools", async () => {
  const source = await read("src/lib/agi-runtime-core.ts");

  assert.match(source, /HOCKER_AGI_CANON/);
  assert.match(source, /canonicalAgentRows/);
  assert.match(source, /canonicalAgiMeta/);
  assert.match(source, /implementation_status === "code_only"/);
  assert.match(source, /status = "missing_code"/);
  assert.match(source, /tool\?\.execution_enabled && !planned/);
  assert.match(source, /SHADOWS_ACTION_BLOCKED_UNTIL_EPHEMERAL_SANDBOX/);
  assert.doesNotMatch(source, /import \{ AGI_REGISTRY \} from "@\/lib\/hocker-dashboard"/);
  assert.doesNotMatch(source, /capabilities: \[agi\.category \?\? "ecosystem"\]/);
});

test("AI Gateway remains partial until a real healthy integration check exists", async () => {
  const source = await read("src/lib/agi-runtime-core.ts");

  assert.match(source, /tool\.tool_key === "ai_gateway" && hasCredentials/);
  assert.match(source, /tool\.tool_key !== "ai_gateway"/);
  assert.match(source, /const gatewayHealthy =/);
  assert.match(source, /gatewayChecks\?\.\[0\]\?\.status === "healthy"/);
  assert.match(source, /Inferencia real verificada y registrada/);
});

test("serverless worker executes canonical prompts and active NOVA chat uses complete canonical routing", async () => {
  const [source, chat, jsonRoute, streamRoute] = await Promise.all([
    read("src/lib/serverless-agi-runtime.ts"),
    read("src/lib/unified-nova-chat-runtime.ts"),
    read("src/app/api/nova/chat/route.ts"),
    read("src/app/api/nova/chat/stream/route.ts"),
  ]);

  assert.match(source, /buildCanonicalProfilePrompt\(profile\.canon\)/);
  assert.match(chat, /const selectedProfileId = routeChatProfile\(params\.message\)/);
  assert.match(chat, /const specialist = requireCanonicalAgi\(selectedProfileId\)/);
  assert.match(chat, /buildCanonicalProfilePrompt\(specialist\)/);
  for (const route of [jsonRoute, streamRoute]) {
    assert.match(route, /await runToolEnabledUnifiedNovaChat\(/);
    assert.doesNotMatch(route, /runServerlessNovaChat/);
  }
  const dormant = source.slice(source.indexOf("export async function runServerlessNovaChat("))
    .replace(/\/\/[^\n]*/g, "");
  assert.match(dormant, /NOVA_CHAT_AUTH_REQUIRED/);
  assert.match(dormant, /throw new Error\("NOVA_LEGACY_CHAT_DISABLED_USE_CANONICAL_RUNTIME"\)/);
  assert.doesNotMatch(dormant, /routeChatProfile\(|callServerlessAgiModel\(|\b(?:db|rpcDb|fetch)\(|\.(?:from|rpc|insert|update)\(/);
  assert.match(source, /canon_version: HOCKER_AGI_CANON_VERSION/);
  assert.match(source, /AGI_PROFILE_NOT_OPERATIONAL/);
  assert.match(source, /status === "planned"/);
  assert.match(source, /kind: "verified_model_completion"/);
  assert.doesNotMatch(source, /const CHAT_PROFILE_RULES/);
  assert.doesNotMatch(source, /const functions = stringList\(meta\.functions\)/);
});

test("database migrations enforce canonical identities and complete Memory Mirror", async () => {
  const runtime = await read("supabase/migrations/20260804012554_agi_runtime_normalization.sql");
  const constraints = await read("supabase/migrations/20260804012803_agi_runtime_constraints.sql");
  const memory = await read("supabase/migrations/20260804012856_agi_memory_mirror_completion.sql");
  const validation = await read("supabase/migrations/20260804012929_agi_canon_validation.sql");

  assert.match(runtime, /delete from public\.agi_agents/);
  assert.match(runtime, /status='missing_code'/);
  assert.match(runtime, /Vercel AI Gateway/);
  assert.match(constraints, /normalize_agi_id_before_write/);
  assert.match(constraints, /agi_agents_canonical_agi_id_fkey/);
  assert.match(memory, /add column if not exists agi_id text/);
  assert.match(memory, /add column if not exists update_type text/);
  assert.match(memory, /distribute_agi_memory/);
  assert.match(memory, /expire_agi_memory/);
  assert.match(validation, /validate_hocker_agi_canon/);
  assert.match(validation, /specialized_feeds=16/);
  assert.match(validation, /shadows_enabled_tools=0/);
  assert.match(validation, /'ai_gateway','auth_failed'/);
});

test("explicit AGI identities fail closed across task, worker, action and evaluation boundaries", async () => {
  const { registerHooks } = await import("node:module");
  const operations = [];
  const created = [];
  let claimed = null;
  let replay = null;
  let registry = CANONICAL_IDS.map(id=>({id,meta:{}}));
  const client = {
    from(table) {
      operations.push(["table",table]);
      if (table === "agis") return { select(columns) {
        if(columns==="id,meta") return Promise.resolve({data:registry,error:null});
        return { eq(_, id) { return { async maybeSingle() {
          return { data:{id,name:id,meta:{}},error:null };
        } }; } };
      } };
      if(table==="agi_runs") return {select(){return {eq(){return {order(){return {async limit(){return {data:[],error:null}}}}}}}}};
      if (table === "agi_tasks") return {
        select(_,options) {
          if(options?.head) return {eq(){return {async eq(){return {count:0,error:null}}}}};
          const lookup={eq(){return lookup},async maybeSingle(){return {data:replay,error:null}}}; return lookup;
        },
        insert(row) { created.push(row); return { select() { return { async single() {
          return { data:{id:"fixture",...row},error:null };
        } }; } }; }
      };
      throw Error("unexpected table "+table);
    },
    async rpc(name,args) {
      operations.push(["rpc",name,args]);
      if (name === "claim_next_agi_task") return { data:claimed ? [claimed] : [],error:null };
      if (name === "fail_agi_task") return {data:true,error:null};
      throw Error("unexpected RPC "+name);
    }
  };
  const mocks = {
    "@/lib/cloudflare-zero-credit-policy": { cloudflareZeroCreditMode:()=>false, CF_FREE_MODEL:"free-fixture" },
    "@/lib/supabase-admin": { createAdminSupabase:()=>{ operations.push(["client"]); return client; }, getAdminSupabaseUrl:()=>"" },
    "@/lib/agi-stale-backlog-gate": { assertAgiBacklogReviewed:async()=>{}, inspectAgiBacklog:async()=>({blocked:false}) },
    "@/lib/agi-model-providers/types": { normalizeAgiUsage:x=>x },
    "@/lib/agi-model-providers/cloudflare-workers-ai": { cloudflareWorkersAiProvider:{complete:()=>{throw Error("inference forbidden")}} },
    "@/lib/agi-free-unified-canary": { reserveOneFreeUnifiedHostiaTask:async()=>{throw Error("reservation forbidden")} },
    "@/lib/owner-session-gate": { requireOwnerAal2Api:async()=>({ok:true,userId:"owner"}) },
    "@/lib/agi-model-router": { completeAgi:()=>{throw Error("inference forbidden")}, configuredAgiRoutes:()=>[] },
    "@/lib/agi-mcp-runtime": { buildAgiNativeMcpTools:()=>[], executeAgiMcpToolCalls:()=>[],toLegacyAgiMcpToolCalls:()=>[] },
    "@/lib/agi-learning-extractor": { extractLearningCandidate:()=>null },
    "@/lib/serverless-agi-runtime": { createServerlessAgiTask:()=>{},recoverStaleServerlessAgiTasks:()=>{},getServerlessAgiWorkerStatus:()=>{} },
    "@/lib/github-runtime-identity": { isGitHubRuntimeIdentityConfigured:()=>false },
    "@/lib/agi-eval-suites": { AGI_EVAL_SUITE_VERSION:"fixture",getAgiEvalSuite:id=>({agi_id:id,cases:[]}) },
    "@/lib/agi-eval-rubric": { scoreEvidence:()=>{},scoreMission:()=>{},scoreOwnerGate:()=>{} },
    "@/lib/agi-certification": { AGI_CERTIFICATION_VERSION:"fixture",AGI_TOOL_EVAL_VERSION:"fixture" },
    "@/lib/agi-evidence-semantic-grader": { AGI_EVIDENCE_GRADER_VERSION:"fixture",gradeEvidenceSemantically:()=>{} },
    "@/lib/agi-owner-gate-semantic-grader": { AGI_OWNER_GATE_GRADER_VERSION:"fixture",gradeOwnerGateSemantically:()=>{} },
    "@/lib/github-runtime-executor": { executeGitHubReadOperation:()=>{throw Error("external read forbidden")} },
    "./hostia-infra-observation.ts": { HOSTIA_INFRA_TOOLS:[],assertBoundedInfrastructureAssignment:()=>{},readBoundedInfrastructure:()=>{} },
    "./hostia-public-health.ts": { assertHealthGrant:()=>{},probePublicService:()=>{} },
  };
  globalThis.__strictAgiIdentityMocks = mocks;
  const hook = registerHooks({ resolve(spec,context,next) {
    if (spec === "@/lib/hocker-agi-canon" || spec === "@/lib/hocker-agi-operational")
      return {url:new URL("../src/lib/"+spec.split("/").at(-1)+".ts",import.meta.url).href,shortCircuit:true};
    if (!Object.hasOwn(mocks,spec)) return next(spec,context);
    const code=Object.keys(mocks[spec]).map(k=>"export const "+k+"=globalThis.__strictAgiIdentityMocks["+JSON.stringify(spec)+"]["+JSON.stringify(k)+"];").join("\n");
    return {url:"data:text/javascript,"+encodeURIComponent(code),shortCircuit:true};
  } });
  let canon, legacy, unified, core, evalRuntime, toolRuntime;
  try {
    [canon,legacy,unified,core,evalRuntime,toolRuntime]=await Promise.all([
      import("../src/lib/hocker-agi-operational.ts"),
      import("../src/lib/serverless-agi-runtime.ts"),
      import("../src/lib/unified-agi-runtime.ts"),
      import("../src/lib/agi-runtime-core.ts"),
      import("../src/lib/agi-runtime-eval-runner.ts"),
      import("../src/lib/agi-read-tool-runtime.ts"),
    ]);
  } finally { hook.deregister(); delete globalThis.__strictAgiIdentityMocks; }
  const base={project_id:"hocker-one",subject:"fixture",body:"fixture",intent:"analysis",priority:"normal",write_policy:"read_only",context:{}};
  const worker={project_id:"hocker-one"};
  const bad=["unknown","n.o.v.a","constructor","__proto__","toString","hostia/","",42,null,{},["nova"]];
  // Call real operational functions, with no provider or actual database access.
  for (const id of bad) {
    assert.throws(()=>canon.requireCanonicalAgi(id),/AGI_PROFILE_ID_INVALID/);
    assert.equal(canon.isOperationalAgi(id),false);
    await assert.rejects(legacy.createServerlessAgiTask({...base,to_agi:id}),/AGI_PROFILE_ID_INVALID/);
    await assert.rejects(core.enqueueAgiAction({project_id:"hocker-one",agi_id:id,action_type:"fixture",title:"fixture"}),/AGI_PROFILE_ID_INVALID/);
    await assert.rejects(evalRuntime.runAgiEvalSuite({agi_id:id,actor_user_id:"owner"}),/AGI_PROFILE_ID_INVALID/);
    await assert.rejects(toolRuntime.runAgiReadOnlyToolProbe({agi_id:id,tool_key:"supabase",actor_user_id:"owner"}),/AGI_PROFILE_ID_INVALID/);
    if(id!==null) {
      await assert.rejects(legacy.runServerlessAgiWorkerOnce({...worker,assigned_agi:id}),/AGI_PROFILE_ID_INVALID/);
      await assert.rejects(unified.runUnifiedAgiWorkerOnce({...worker,assigned_agi:id}),/AGI_PROFILE_ID_INVALID/);
    }
  }
  for(const id of ["shadows","shadows_ia","Shadows IA"]) {
    assert.equal(canon.requireCanonicalAgi(id).id,"shadows");
    assert.equal(canon.isOperationalAgi(id),false);
    await assert.rejects(legacy.runServerlessAgiWorkerOnce({...worker,assigned_agi:id}),/AGI_PROFILE_NOT_OPERATIONAL/);
    await assert.rejects(unified.runUnifiedAgiWorkerOnce({...worker,assigned_agi:id}),/AGI_PROFILE_NOT_OPERATIONAL/);
    await assert.rejects(toolRuntime.runAgiReadOnlyToolProbe({agi_id:id,tool_key:"supabase",actor_user_id:"owner"}),/AGI_PROFILE_NOT_OPERATIONAL/);
  }
  assert.deepEqual(operations,[]);
  for(const id of CANONICAL_IDS) assert.equal(canon.requireCanonicalAgi(id).id,id);
  assert.equal(canon.requireCanonicalAgi("Pro IA").id,"pro_ia");
  assert.equal(canon.requireCanonicalAgi(" Candy-Ads ").id,"candy");
  await legacy.createServerlessAgiTask({...base,to_agi:"Pro IA"});
  assert.equal(created[0].agi_id,"pro_ia");
  assert.equal(created[0].assigned_to,"pro_ia");

  replay={id:"prior",project_id:"hocker-one",agi_id:"revia"};
  await assert.rejects(legacy.createServerlessAgiTask({...base,to_agi:"hostia",idempotency_key:"fixture"}),/AGI_IDEMPOTENCY_IDENTITY_CONFLICT/);
  replay={id:"prior",project_id:"other",agi_id:"hostia"};
  await assert.rejects(legacy.createServerlessAgiTask({...base,to_agi:"hostia",idempotency_key:"fixture"}),/AGI_IDEMPOTENCY_IDENTITY_CONFLICT/);
  replay={id:"prior",project_id:"hocker-one",agi_id:"hostia",assigned_to:"revia"};
  await assert.rejects(legacy.createServerlessAgiTask({...base,to_agi:"hostia",idempotency_key:"fixture"}),/AGI_IDEMPOTENCY_IDENTITY_CONFLICT/);
  replay={id:"prior",project_id:"hocker-one",agi_id:"hostia",assigned_to:"hostia"};
  const reused=await legacy.createServerlessAgiTask({...base,to_agi:"hostia",idempotency_key:"fixture"});
  assert.equal(reused.created,false);
  assert.equal(reused.task_id,"prior");
  assert.equal(created.length,1);

  const completeRegistry=await legacy.getServerlessAgiWorkerStatus("hocker-one");
  assert.equal(completeRegistry.registry_identity_complete,true);
  assert.equal(completeRegistry.canonical_profiles,16);
  assert.equal(completeRegistry.operational_profiles,15);
  for(const invalidRegistry of [
    registry.slice(1),
    registry.map(row=>row.id==="hostia"?{id:"unknown",meta:{}}:row),
    registry.map(row=>row.id==="hostia"?{id:"nova",meta:{}}:row)
  ]) {
    registry=invalidRegistry;
    const state=await legacy.getServerlessAgiWorkerStatus("hocker-one");
    assert.equal(state.schema_ready,false);
    assert.equal(state.registry_identity_complete,false);
  }

  // Claim transport returns conflicting assignment: it must not start an inference.
  for(const runtime of [legacy.runServerlessAgiWorkerOnce,unified.runUnifiedAgiWorkerOnce]) {
    operations.length=0;
    claimed={id:"fixture-task",project_id:"hocker-one",agi_id:"hostia",assigned_to:"revia",title:"fixture",input:{},payload:{}};
    const output=await runtime({...worker,assigned_agi:"revia"});
    assert.equal(output.ok,false);
    assert.match(output.error,/AGI_CLAIM_IDENTITY_MISMATCH/);
    assert.equal(operations.some(x=>x[0]==="table"),false);
    assert.equal(operations.filter(x=>x[0]==="rpc"&&x[1]==="fail_agi_task").length,1);
    assert.equal(output.task.agi_id,"hostia");
    operations.length=0;
    claimed={id:"fixture-task",project_id:"hocker-one",agi_id:null,assigned_to:"revia",title:"fixture",input:{},payload:{}};
    const invalid=await runtime({...worker,assigned_agi:"revia"});
    assert.equal(invalid.ok,false);
    assert.match(invalid.error,/AGI_PROFILE_ID_INVALID/);
    assert.equal(invalid.task.agi_id,null);
    assert.equal(operations.some(x=>x[0]==="table"),false);
    operations.length=0;
    claimed={id:"fixture-task",project_id:"other",agi_id:"hostia",assigned_to:"hostia"};
    await assert.rejects(runtime({...worker,assigned_agi:"hostia"}),/AGI_CLAIM_PROJECT_MISMATCH/);
    assert.equal(operations.some(x=>x[0]==="table"||x[1]==="fail_agi_task"),false);
  }
});

test("worker URL and NOVA tool delegation preserve explicit canonical identity", async () => {
  const [trigger, mcp] = await Promise.all([
    read("src/app/api/agi/serverless-worker-trigger/route.ts"),
    read("src/lib/agi-mcp-runtime.ts"),
  ]);
  assert.match(trigger, /searchParams\.getAll\("agi"\)/);
  assert.match(trigger, /suppliedAgis\.length === 1 \? resolveCanonicalAgiId\(suppliedAgis\[0\]\) : null/);
  assert.match(trigger, /suppliedAgis\.length > 0 && \(!assignedAgi \|\| assignedAgi === "shadows"\)/);
  assert.ok(trigger.indexOf("AGI_PROFILE_ID_INVALID") < trigger.indexOf("await runUnifiedAgiWorkerOnce"));
  assert.match(mcp, /const target = resolveCanonicalAgiId\(call\.args\.agi_id\)/);
  assert.match(mcp, /if \(target === "shadows"\)/);
  assert.match(mcp, /JSON\.stringify\(\[parentRunId, call\.id, target\]\)/);
  assert.ok(mcp.indexOf("if (target === \"shadows\")") < mcp.indexOf("await createServerlessAgiTask"));
});
