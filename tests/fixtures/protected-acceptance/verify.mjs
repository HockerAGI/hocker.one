import assert from "node:assert/strict";
import { readFileSync, openSync, closeSync, existsSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { createHmac, randomUUID, randomBytes } from "node:crypto";
import { resolve, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { verifyMobile } from "./mobile.mjs";

// Real Auth/PostgREST and actual application routes; synthetic local records only.
// This fixture is not a production schema restore, browser acceptance or a new AGI certificate.
assert.equal(process.env.GITHUB_ACTIONS, "true");
assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted");
assert.equal(process.env.GITHUB_REPOSITORY, "HockerAGI/hocker.one");
const root = process.cwd();
const lab = join(process.env.RUNNER_TEMP, "hocker-acceptance");
const status = JSON.parse(readFileSync(join(lab, "status.json"), "utf8"));
const url = new URL(status.API_URL);
assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && url.protocol === "http:" && url.port === "54321");
const dbUrl = new URL(status.DB_URL);
assert.ok(["127.0.0.1", "localhost"].includes(dbUrl.hostname) && dbUrl.port === "54322");
const api = url.origin;
const anon = status.ANON_KEY;
const service = status.SERVICE_ROLE_KEY;
assert.ok(typeof anon === "string" && anon.length > 20 && typeof service === "string" && service.length > 20 && anon !== service);
for (const name of [".env", ".env.local", ".env.development", ".env.development.local", ".env.production", ".env.production.local"]) {
  assert.ok(!existsSync(resolve(root, name)), "Unexpected environment file");
}
function read(path) { return readFileSync(resolve(root, path), "utf8"); }
function table(source, name) {
  const marker = "create table if not exists public." + name + " (";
  const i = source.indexOf(marker);
  assert.ok(i >= 0, "Canonical table not found: " + name);
  const end = source.indexOf("\n);", i);
  assert.ok(end > i, "Canonical table terminator missing: " + name);
  return source.slice(i, end + 3);
}
const sessionSource = read("supabase/migrations/20260816215830_unified_agi_sessions.sql");
const cut = sessionSource.indexOf("create or replace function public.ensure_agi_session");
assert.ok(cut > 0, "Session table DDL boundary missing");
const members = table(read("supabase/schema.sql"), "project_members");
const queue = table(read("supabase/migrations/20260518_140722_agi_runtime_core.sql"), "agi_action_queue");
const sql = [
  "begin;",
  // Minimal membership fixture; actual Auth identity and RLS evaluation, not full production membership schema.
  "create table public.projects (id text primary key);",
  "alter table public.projects enable row level security;",
  "revoke all on public.projects from public, anon, authenticated;", members,
  "create unique index project_members_fixture_uniq on public.project_members(project_id,user_id);",
  "alter table public.project_members enable row level security;",
  "revoke all on public.project_members from public, anon, authenticated;",
  "grant select on public.project_members to authenticated;",
  "grant select, insert on public.project_members, public.projects to service_role;",
  "create policy fixture_member_read on public.project_members for select to authenticated using ((select auth.uid()) = user_id);",
  sessionSource.slice(0, cut),
  read("supabase/migrations/20260816215914_unified_agi_session_explicit_deny_policies.sql"),
  read("supabase/migrations/20260816220145_unified_agi_sessions_service_role_least_privilege.sql"),
  queue,
  "alter table public.agi_action_queue enable row level security;",
  "revoke all on public.agi_action_queue from public, anon, authenticated;",
  "grant select, insert on public.agi_action_queue to service_role;",
  "create policy fixture_queue_deny on public.agi_action_queue for all to public using (false) with check (false);",
  // Minimal research evidence and explicit Owner stop fixture; no production data or schema migration.
  "create table public.agi_learning_events (id uuid primary key, project_id text, source_agi_id text, source_agi_name text, source_module text, learning_title text, learning_summary text, learning_category text, evidence jsonb, suggested_targets text[], applies_to_agi_ids text[], risk_level text, status text, update_type text, source_type text, source_name text, source_url text, source_platform text, source_hash text, semantic_hash text, canonical_memory_key text, client_id text, brand_id text, campaign_id text, content_id text, profile_id text, confidence_score integer, freshness_score integer, valid_from timestamptz, expires_at timestamptz, prevents_error boolean, error_pattern text, recommended_action text, requires_owner_approval boolean, retention_tier text, action_scope text, submitted_by text, times_seen integer default 1, created_at timestamptz default now(), updated_at timestamptz default now(), reviewed_at timestamptz, reviewed_by text, contains_sensitive_data boolean, sensitive_data_note text, applies_to_modules text[], official_source boolean);",
  "create table public.agi_learning_reviews (id uuid primary key default gen_random_uuid(),project_id text,learning_event_id uuid,reviewer_agi_id text,reviewer_agi_name text,reviewer_role text,decision text,reason text,risk_level text,created_at timestamptz default now(),policy_notes jsonb);",
  "create table public.agi_memory_mirror (id uuid primary key,project_id text,learning_event_id uuid,source_url text,source_hash text,summary text,target_agi_ids text[],active boolean,safety_status text,approved_by_nova boolean,approved_by_syntia boolean,valid_from timestamptz,expires_at timestamptz,memory_payload jsonb,canonical_memory_key text);",
  "alter table public.agi_learning_events enable row level security; alter table public.agi_learning_reviews enable row level security; alter table public.agi_memory_mirror enable row level security;",
  "revoke all on public.agi_learning_events, public.agi_learning_reviews, public.agi_memory_mirror from public, anon, authenticated;",
  "grant select, insert on public.agi_learning_events, public.agi_learning_reviews, public.agi_memory_mirror to service_role;",
  "grant update on public.agi_learning_events to service_role;",
  "create table public.events (id uuid primary key default gen_random_uuid(), project_id text not null, level text not null default 'info', type text not null, message text not null, data jsonb not null default '{}'::jsonb, created_at timestamptz not null default now());",
  "alter table public.events enable row level security; revoke all on public.events from public, anon, authenticated; grant select, insert on public.events to service_role;",
  "create table public.agi_tasks (id uuid primary key,project_id text,agi_id text,status text,idempotency_key text,attempt_count integer,max_attempts integer,input jsonb,output jsonb,result_hash text,error text,evidence jsonb,created_by uuid);",
  "alter table public.agi_tasks enable row level security;",
  "revoke all on public.agi_tasks from public, anon, authenticated;",
  "grant select on public.agi_tasks to service_role;",
  "insert into public.projects(id) values ('hocker-one');",
  "notify pgrst, 'reload schema';", "commit;"
].join("\n");
const psql = spawnSync("docker", ["exec", "-i", "supabase_db_hocker-acceptance", "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres"], {input:sql,encoding:"utf8",timeout:30000});
assert.equal(psql.status, 0, "Local schema fixture could not be applied");
const admin = createClient(api, service, {auth:{persistSession:false,autoRefreshToken:false}});
function checked(result,label) {
  assert.ok(!result.error, label + ": " + (result.error?.code || "error"));
  return result.data;
}
for (let i=0;i<15;i++) {
  const result = await admin.from("project_members").select("role").limit(1);
  if (!result.error) break;
  if (i===14) throw new Error("PostgREST schema cache did not become ready");
  await sleep(1000);
}
function cookieClient() {
  const jar = new Map();
  const client = createServerClient(api, anon, {
    cookies: {
      getAll: () => [...jar].map(([name,value])=>({name,value})),
      setAll: values => values.forEach(({name,value}) => value ? jar.set(name,value) : jar.delete(name))
    },
    auth: {autoRefreshToken:false}
  });
  return {client, cookie:()=>[...jar].map(([k,v])=>k+"="+v).join("; ")};
}
async function identity(role) {
  const email = randomUUID()+"@example.com";
  const password = randomBytes(24).toString("hex")+"Aa1!";
  const created = checked(await admin.auth.admin.createUser({email,password,email_confirm:true}), "create local test user");
  if (role) checked(await admin.from("project_members").insert({project_id:"hocker-one",user_id:created.user.id,role}), "seed membership");
  const ssr = cookieClient();
  checked(await ssr.client.auth.signInWithPassword({email,password}),"actual password sign in");
  assert.ok(ssr.cookie().length > 10, "SSR session cookie absent");
  const assurance = checked(await ssr.client.auth.mfa.getAuthenticatorAssuranceLevel(),"initial assurance");
  assert.equal(assurance.currentLevel,"aal1");
  return {...ssr,id:created.user.id};
}
function totp(secret) {
  const alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits=0, buffer=0; const bytes=[];
  for (const char of secret.toUpperCase().replace(/=+$/,"")) {
    const value=alphabet.indexOf(char); assert.ok(value>=0,"invalid TOTP seed");
    buffer=(buffer<<5)|value; bits+=5;
    if(bits>=8){bits-=8; bytes.push((buffer>>bits)&255);}
  }
  const counter=Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
  const digest=createHmac("sha1",Buffer.from(bytes)).update(counter).digest();
  const offset=digest[digest.length-1]&15;
  return String((digest.readUInt32BE(offset)&0x7fffffff)%1000000).padStart(6,"0");
}
const owner=await identity("owner"), viewer=await identity("viewer"), outsider=await identity(null);
const own= {id:randomUUID(), thread_id:randomUUID(), project_id:"hocker-one", agi_id:"nova", user_id:owner.id,title:"Local owner fixture"};
const foreign={id:randomUUID(), thread_id:randomUUID(), project_id:"hocker-one", agi_id:"nova", user_id:viewer.id,title:"Local other fixture"};
checked(await admin.from("agi_sessions").insert([own,foreign]),"seed isolated history");
checked(await admin.from("agi_messages").insert([
  {session_id:own.id,project_id:"hocker-one",agi_id:"nova",role:"assistant",content:"LOCAL_OWN_MESSAGE"},
  {session_id:foreign.id,project_id:"hocker-one",agi_id:"nova",role:"assistant",content:"LOCAL_FOREIGN_MESSAGE"}
]),"seed isolated messages");
const action={id:randomUUID(),project_id:"hocker-one",agi_id:"nova",tool_key:"github",action_type:"github.create_branch",title:"Local fixture only",status:"needs_approval",risk_level:"medium",requires_approval:true,dry_run:true,payload:{materializer_version:"12.7K-2A",repository:"fixture/never-executed",target_branch:"fixture-no-write",write_plan:{valid:true,repository:"fixture/never-executed",target_branch:"fixture-no-write",steps:["No external action"],rollback_plan:{steps:["None"]}}}};
checked(await admin.from("agi_action_queue").insert(action),"seed local action");
const snapshot=async()=>checked(await admin.from("agi_action_queue").select("status,updated_at,approved_at,executed_at").eq("id",action.id).single(),"action state");
const before=await snapshot();
const fixtureClock=Date.now();
const fixtureResearch={id:randomUUID(),project_id:"hocker-one",source_type:"official_source",official_source:true,source_url:"https://sre.google/workbook/monitoring/",applies_to_agi_ids:["hostia"],status:"pending_review",source_agi_id:"syntia",learning_category:"specialist_research",contains_sensitive_data:false,requires_owner_approval:true,action_scope:"recommendation",source_hash:"a".repeat(64),created_at:new Date(fixtureClock-30_000).toISOString(),expires_at:new Date(fixtureClock+5*86400000).toISOString(),learning_title:"Local fixture only",learning_summary:"Local source fixture",evidence:{specialist_research:{version:"specialist-source-evidence-v1",source_id:"sre-monitoring",consulted_at:new Date(fixtureClock-60_000).toISOString(),revision:"Local fixture",risk_note:"Local fixture only",provenance:"local_test"}}};
const expiredResearch={...fixtureResearch,id:randomUUID(),source_url:"https://developers.cloudflare.com/workers/observability/logs/workers-logs/",source_hash:"b".repeat(64),
  created_at:new Date(fixtureClock-6*86400000+60_000).toISOString(),expires_at:new Date(fixtureClock-86400000).toISOString(),
  evidence:{specialist_research:{...fixtureResearch.evidence.specialist_research,source_id:"cloudflare-observability",consulted_at:new Date(fixtureClock-6*86400000).toISOString()}}};
// Explicit dates on every bulk row: PostgREST otherwise treats omitted columns as null.
const fixtureRows=[fixtureResearch,expiredResearch,{...fixtureResearch,id:randomUUID(),project_id:"fixture-other",applies_to_agi_ids:["nova"]}];
const seededResearch=checked(await admin.from("agi_learning_events").insert(fixtureRows).select("id,created_at,expires_at"),"seed local pending, expired and foreign source scope");
assert.equal(seededResearch.length,fixtureRows.length);
for(const expected of fixtureRows){
  const persisted=seededResearch.find(row=>row.id===expected.id);
  assert.ok(persisted,"Seeded local research row missing");
  assert.equal(Date.parse(persisted.created_at),Date.parse(expected.created_at),"Local research created_at roundtrip");
  assert.equal(Date.parse(persisted.expires_at),Date.parse(expected.expires_at),"Local research expires_at roundtrip");
}

for(const tableName of ["agi_sessions","agi_messages","agi_action_queue"]) {
  const result=await owner.client.from(tableName).select("id").limit(1);
  assert.ok([401,403].includes(result.status) && result.error?.code === "42501", "Expected PostgREST permission denial: "+tableName+" status="+result.status);
}
console.log("PASS real PostgREST direct-access denial for private history and queue");
const log=openSync(join(lab,"next.log"),"w",0o600);
const fixtureInternalToken=randomBytes(32).toString("hex");
const child=spawn(process.execPath,["node_modules/next/dist/bin/next","dev","--webpack","--hostname","127.0.0.1","--port","3000"],{
  cwd:root,stdio:["ignore",log,log],
  // Deliberately do not inherit CI tokens, external provider credentials or production configuration.
  env:{PATH:process.env.PATH,HOME:lab,TMPDIR:lab,NEXT_TELEMETRY_DISABLED:"1",
    NEXT_PUBLIC_SUPABASE_URL:api,NEXT_PUBLIC_SUPABASE_ANON_KEY:anon,
    SUPABASE_URL:api,SUPABASE_SERVICE_ROLE_KEY:service,NEXT_PUBLIC_HOCKER_PROJECT_ID:"hocker-one",HOCKER_ONE_INTERNAL_TOKEN:fixtureInternalToken}
});
closeSync(log);
const history="/api/nova/history?project_id=hocker-one";
const detail="/api/agi/runtime/actions/decision?project_id=hocker-one&action_id="+action.id;
async function get(path,identity,expected,label) {
  const res=await fetch("http://127.0.0.1:3000"+path,{redirect:"manual",headers:identity?{Cookie:identity.cookie()}:{},signal:AbortSignal.timeout(90000)});
  assert.equal(res.status,expected,label+" HTTP status");
  return res.json();
}
const researchPath="/api/agi/runtime/memory/review?project_id=hocker-one";
async function queueResearch(identity,expected,origin="http://127.0.0.1:3000",body={project_id:"hocker-one",action:"queue_specialist_research",confirm:true}){
  const headers={"content-type":"application/json",Origin:origin,...(identity?{Cookie:identity.cookie()}:{})};
  const res=await fetch("http://127.0.0.1:3000/api/agi/runtime/memory/review",{method:"POST",headers,body:JSON.stringify(body),redirect:"manual",signal:AbortSignal.timeout(90000)});
  assert.equal(res.status,expected,"specialist intake authorization");
  return res.json();
}
try {
  // Readiness only; the first route may compile lazily.
  let ready=false;
  for(let i=0;i<30;i++) {
    assert.equal(child.exitCode,null,"Next process exited");
    try {
      const response=await fetch("http://127.0.0.1:3000/api/nova/history",{redirect:"manual",signal:AbortSignal.timeout(90000)});
      assert.equal(response.status,401,"Unauthenticated history must fail closed");
      ready=true; break;
    } catch(e) {
      if(e.name==="AssertionError") throw e;
      if(i===29) throw e;
      await sleep(1000);
    }
  }
  assert.ok(ready,"Next server not ready");
  console.log("PASS anonymous history denied (401)");
  await get(history,outsider,403,"nonmember history");
  const list=await get(history,owner,200,"owner history list");
  assert.equal(list.ok,true);
  assert.equal(list.count,1);
  assert.equal(list.sessions[0].thread_id,own.thread_id);
  const ownThread=await get(history+"&thread_id="+own.thread_id,owner,200,"owner history detail");
  assert.equal(ownThread.session.id,own.id);
  assert.equal(ownThread.messages.length,1);
  assert.equal(ownThread.messages[0].content,"LOCAL_OWN_MESSAGE");
  await get(history+"&thread_id="+foreign.thread_id,owner,404,"foreign history");
  console.log("PASS actual authenticated history list/detail and foreign-thread denial");
  await get(detail,null,401,"anonymous decision read");
  const aal1=await get(detail,owner,403,"Owner AAL1");
  assert.equal(aal1.owner_gate_reason,"owner_mfa_required");
  const nonowner=await get(detail,viewer,403,"nonowner action detail");
  assert.equal(nonowner.owner_gate_reason,"owner_role_required");
  console.log("PASS actual Owner AAL1 and nonowner action detail denial");
  await get(researchPath,null,401,"anonymous research state");
  await get(researchPath,outsider,403,"nonmember research state");
  const sourceStatus=await get(researchPath,owner,200,"Owner read-only specialist evidence");
  assert.equal(sourceStatus.specialist_research.ok,true);
  assert.equal(sourceStatus.specialist_research.sre_renewal_ready,false);
  assert.equal(sourceStatus.specialist_advisory.status,"not_started");
  assert.equal(sourceStatus.specialist_advisory_second_trial.status,"disabled");
  assert.equal(sourceStatus.specialist_advisory_second_trial.can_start,false);
  assert.equal(sourceStatus.specialist_renewal_review.status,"disabled");
  assert.equal(sourceStatus.specialist_renewal_review.can_start,false);
  assert.equal(sourceStatus.specialist_renewal_review.approved,false);
  assert.equal(sourceStatus.specialist_renewal_review.published,false);
  assert.equal(sourceStatus.specialist_renewal_review.semantic_correction??null,null,"no correction without verified original execution");
  assert.deepEqual(sourceStatus.specialist_vertx_preparation,{status:"signature_verifier_prepared",identity_provisioned:false,
    reviewer_activated:false,replay_protection:"not_persisted",formal_learning_review:false,owner_decision_required:true,approved:false,published:false});

  assert.equal(sourceStatus.specialist_research.specialists.length,16);
  assert.equal(sourceStatus.specialist_research.counts.pending,1);
  assert.equal(sourceStatus.specialist_research.counts.current,0);
  assert.equal(sourceStatus.specialist_research.counts.stale,1);
  const plan=sourceStatus.specialist_research.renewal_plan;
  assert.equal(plan.source_count,1);
  assert.equal(plan.assignment_count,1);
  assert.equal(plan.sources[0].source_id,"cloudflare-observability");
  assert.deepEqual(plan.sources[0].assignments.map(x=>[x.agi_id,x.reason]),[["hostia","expired_pending_review"]]);
  assert.equal(plan.requires_new_observation,true);
  assert.equal(plan.authorizes_submission,false);
  assert.equal(plan.authorizes_publication,false);
  assert.equal(sourceStatus.specialist_research.specialists.find(x=>x.agi_id==="hostia").sources.find(x=>x.source_id==="cloudflare-observability").ready_for_owner,false);
  console.log("PASS expired source read-only renewal plan from real local PostgREST");
  assert.equal(sourceStatus.specialist_research.specialists.find(x=>x.agi_id==="nova").sources.find(x=>x.source_id==="sre-monitoring").state,"missing");
  await queueResearch(owner,403);
  await queueResearch(viewer,403);
  const secondBody={project_id:"hocker-one",action:"run_specialist_advisory_v2",confirm:true};
  await queueResearch(null,401,undefined,secondBody);
  await queueResearch(owner,403,undefined,secondBody);
  await queueResearch(viewer,403,undefined,secondBody);
  const renewalBody={project_id:"hocker-one",action:"queue_sre_specialist_renewal",confirm:true};
  await queueResearch(null,401,undefined,renewalBody);
  await queueResearch(owner,403,undefined,renewalBody);
  await queueResearch(viewer,403,undefined,renewalBody);
  const renewalReviewBody={project_id:"hocker-one",action:"run_sre_renewal_review",confirm:true};
  await queueResearch(null,401,undefined,renewalReviewBody);
  await queueResearch(owner,403,undefined,renewalReviewBody);
  await queueResearch(viewer,403,undefined,renewalReviewBody);
  await queueResearch(outsider,403,undefined,renewalReviewBody);
  console.log("PASS local real PostgREST source status, project isolation and AAL1/nonowner intake denial");

  // Enroll only the disposable laboratory identity. No real Owner account or factor is touched.
  const enrolled=checked(await owner.client.auth.mfa.enroll({factorType:"totp"}),"local factor enrollment");
  // Avoid codes generated immediately before a 30-second boundary.
  if(Date.now()%30000>27000) await sleep(3500);
  checked(await owner.client.auth.mfa.challengeAndVerify({factorId:enrolled.id,code:totp(enrolled.totp.secret)}),"local TOTP challenge");
  const level=checked(await owner.client.auth.mfa.getAuthenticatorAssuranceLevel(),"local MFA assurance");
  assert.equal(level.currentLevel,"aal2");
  const reviewed=await get(detail,owner,200,"Owner AAL2 detail");
  assert.equal(reviewed.ok,true);
  assert.equal(reviewed.review.id,action.id);
  assert.equal(reviewed.review.repository,"fixture/never-executed");
  assert.match(reviewed.review.fingerprint,/^[a-f0-9]{64}$/);
  assert.equal(reviewed.can_approve,false);
  assert.deepEqual(await snapshot(),before,"GET action detail mutated the fixture");
  console.log("PASS real laboratory TOTP/AAL2 protected action detail; queue unchanged");
  const wrongOrigin=await queueResearch(owner,403,"https://foreign.example");
  assert.equal(wrongOrigin.reason,"origin_not_allowed");
  const disabled=await queueResearch(owner,409);
  assert.equal(disabled.reason,"intake_disabled");
  assert.equal((await queueResearch(owner,403,"https://foreign.example",secondBody)).reason,"origin_not_allowed");
  assert.equal((await queueResearch(owner,400,undefined,{...secondBody,confirm:false})).reason,"confirmation_required");
  assert.equal((await queueResearch(owner,400,undefined,{...secondBody,source_url:"https://foreign.example"})).reason,"second_pilot_fixed_scope_required");
  const secondDisabled=await queueResearch(owner,409,undefined,secondBody);
  assert.equal(secondDisabled.status,"disabled");
  assert.equal(secondDisabled.published,false);
  assert.equal(secondDisabled.approved,false);
  assert.equal(checked(await admin.from("agi_tasks").select("id").eq("idempotency_key","syntia-specialist-sre-advisory-v2:owner-once"),"no v2 task in lab").length,0);
  console.log("PASS second SYNTIA trial AAL2, strict body, origin, disabled outside production; no task or model call");
  assert.equal((await queueResearch(owner,403,"https://foreign.example",renewalBody)).reason,"origin_not_allowed");
  assert.equal((await queueResearch(owner,400,undefined,{...renewalBody,confirm:false})).reason,"confirmation_required");
  assert.equal((await queueResearch(owner,400,undefined,{...renewalBody,source_url:"https://foreign.example"})).reason,"renewal_fixed_scope_required");
  const renewalDisabled=await queueResearch(owner,409,undefined,renewalBody);
  assert.equal(renewalDisabled.reason,"renewal_disabled");
  assert.equal(renewalDisabled.proposed,0);
  assert.equal(renewalDisabled.published,0);
  assert.equal(renewalDisabled.model_calls,0);
  console.log("PASS renewal AAL2, strict fixed body, origin, disabled outside production; no source observation or draft");
  assert.equal((await queueResearch(owner,403,"https://foreign.example",renewalReviewBody)).reason,"origin_not_allowed");
  assert.equal((await queueResearch(owner,403,"",renewalReviewBody)).reason,"origin_not_allowed");
  assert.equal((await queueResearch(owner,400,undefined,{...renewalReviewBody,confirm:false})).reason,"confirmation_required");
  for(const extra of [{learning_event_id:fixtureResearch.id},{provider:"fixture"},{source_url:"https://foreign.example"},{publish_to_memory:true},{decision:"approved"},{policy_notes:{specialist_advisory_run_id:randomUUID()}}]){
    assert.equal((await queueResearch(owner,400,undefined,{...renewalReviewBody,...extra})).reason,"renewal_review_fixed_scope_required");
  }
  const renewalReviewDisabled=await queueResearch(owner,409,undefined,renewalReviewBody);
  assert.equal(renewalReviewDisabled.status,"disabled");
  assert.equal(renewalReviewDisabled.can_start,false);
  assert.equal(renewalReviewDisabled.approved,false);
  assert.equal(renewalReviewDisabled.published,false);
  assert.equal(checked(await admin.from("agi_tasks").select("id"),"no independent review task in lab").length,0);
  assert.equal(checked(await admin.from("agi_learning_reviews").select("id"),"no independent review approval in lab").length,0);
  assert.equal(checked(await admin.from("agi_memory_mirror").select("id"),"no independent review publication in lab").length,0);
  // Semantic correction is a derived read-only assessment, never a caller-triggered action.
  const fakeCorrection={project_id:"hocker-one",action:"run_sre_renewal_semantic_correction",confirm:true};
  const forbiddenCorrection=await queueResearch(owner,400,undefined,fakeCorrection);
  assert.equal(forbiddenCorrection.reason,"unsupported_memory_review_action");
  assert.equal(forbiddenCorrection.allowed_actions.includes(fakeCorrection.action),false);
  assert.equal(checked(await admin.from("agi_tasks").select("id"),"no correction task").length,0);
  console.log("PASS separate renewal review AAL2, strict fixed body, same origin, disabled outside production; no task, approval or publication");
  // Actual internal-gate credential generated exclusively for this local stack:
  // caller-supplied proof may not impersonate an actual recorded reviewer run.
  const fakeProof=await fetch("http://127.0.0.1:3000/api/agi/learning/review",{method:"POST",headers:{"content-type":"application/json","x-hocker-internal-key":fixtureInternalToken},body:JSON.stringify({project_id:"hocker-one",learning_event_id:fixtureResearch.id,decision:"approved",publish_to_memory:false,policy_notes:{specialist_advisory_run_id:randomUUID(),specialist_advisory_result_hash:"a".repeat(64)}}),redirect:"manual",signal:AbortSignal.timeout(90000)});
  assert.equal(fakeProof.status,409,"Internal caller cannot approve specialist source without verified advisory");
  assert.equal((await fakeProof.json()).reason,"specialist_verified_advisory_required");
  assert.equal(checked(await admin.from("agi_learning_reviews").select("id"),"verify no forged review").length,0);
  console.log("PASS actual internal API gate rejects caller-supplied advisory proof");
  // Change only disposable fixture metadata, one field at a time. Neither
  // the status read nor the real internal review endpoint may accept it.
  for(const changed of [{contains_sensitive_data:true},{requires_owner_approval:false},{action_scope:"execution"},{source_agi_id:"nova"}]){
    checked(await admin.from("agi_learning_events").update(changed).eq("id",fixtureResearch.id),"tamper disposable specialist safety flag");
    const unsafe=await get(researchPath,owner,200,"unsafe specialist evidence read");
    assert.equal(unsafe.specialist_research.specialists.find(x=>x.agi_id==="hostia").sources.find(x=>x.source_id==="sre-monitoring").state,"unverified");
    const denied=await fetch("http://127.0.0.1:3000/api/agi/learning/review",{method:"POST",headers:{"content-type":"application/json","x-hocker-internal-key":fixtureInternalToken},body:JSON.stringify({project_id:"hocker-one",learning_event_id:fixtureResearch.id,decision:"approved",publish_to_memory:false}),redirect:"manual",signal:AbortSignal.timeout(90000)});
    assert.equal(denied.status,409);
    assert.equal((await denied.json()).reason,"specialist_source_proposal_invalid_or_expired");
    checked(await admin.from("agi_learning_events").update(Object.fromEntries(Object.keys(changed).map(k=>[k,fixtureResearch[k]]))).eq("id",fixtureResearch.id),"restore disposable specialist safety flag");
  }
  assert.equal(checked(await admin.from("agi_learning_reviews").select("id"),"verify unsafe metadata never creates review").length,0);
  console.log("PASS real specialist read and review deny altered safety metadata");
  const noSyntia=await fetch("http://127.0.0.1:3000/api/agi/runtime/memory/review",{method:"POST",headers:{"content-type":"application/json",Cookie:owner.cookie()},body:JSON.stringify({project_id:"hocker-one",action:"decision",learning_event_id:fixtureResearch.id,decision:"approved",publish_to_memory:true}),redirect:"manual",signal:AbortSignal.timeout(90000)});
  assert.equal(noSyntia.status,409,"Owner cannot publish specialist source before SYNTIA approval");
  assert.equal((await noSyntia.json()).reason,"specialist_syntia_review_required");

  assert.equal(checked(await admin.from("agi_learning_events").select("id").eq("project_id","hocker-one"),"verify no source write").length,2);
  console.log("PASS authenticated source intake remains disabled outside production and denies foreign origin");

  await verifyMobile({lab,cookie:owner.cookie(),own,foreign,action});
  assert.deepEqual(await snapshot(),before,"Authenticated browser changed the fixture queue");

  // Exercise the exact resolver against real PostgREST and canonical schema,
  // without any model provider, new Auth session, or production credentials.
  const preferenceExports = {};
  const ts = (await import("typescript")).default;
  const vm = await import("node:vm");
  function compileFixture(path, exports, require) {
    const js = ts.transpileModule(read(path), {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
    vm.runInNewContext(js,{exports,require});
  }
  compileFixture("src/lib/nova-private-continuity.ts",preferenceExports,()=>{throw new Error("unexpected import");});
  const storeExports = {};
  compileFixture("src/lib/agi-session-store.ts",storeExports,name=>{
    if(name==="@/lib/supabase-admin") return {createAdminSupabase:()=>admin};
    if(name==="@/lib/nova-private-continuity") return preferenceExports;
    throw new Error("Unexpected import: "+name);
  });
  const destination={id:randomUUID(),thread_id:randomUUID(),project_id:"hocker-one",agi_id:"nova",user_id:owner.id,channel:"hocker-one",surface:"nova-chat"};
  checked(await admin.from("agi_sessions").insert(destination),"seed destination");
  async function priorFixture(userId,content,created_at,patch={},messagePatch={}) {
    const sessionId=randomUUID(),id=randomUUID();
    checked(await admin.from("agi_sessions").insert({
      id:sessionId,thread_id:randomUUID(),project_id:"hocker-one",agi_id:"nova",user_id:userId,channel:"hocker-one",surface:"nova-chat",
      meta:{nova_private_preference_refs_v1:{style:id}},...patch
    }),"seed preference session");
    checked(await admin.from("agi_messages").insert({id,session_id:sessionId,project_id:"hocker-one",agi_id:"nova",role:"user",content,created_at,...messagePatch}),"seed preference source");
    return {sessionId,id};
  }
  const older=await priorFixture(owner.id,"Prefiero respuestas breves.","2026-01-01T00:00:00Z");
  const newer=await priorFixture(owner.id,"Prefiero respuestas claras.","2026-01-02T00:00:00Z");
  await priorFixture(viewer.id,"Prefiero respuestas detalladas.","2026-01-03T00:00:00Z");
  await priorFixture(owner.id,"Prefiero respuestas detalladas.","2026-01-04T00:00:00Z",{consent_state:"revoked"});
  await priorFixture(owner.id,"Prefiero respuestas detalladas.","2026-01-05T00:00:00Z",{retention_policy:"ephemeral"});
  await priorFixture(owner.id,"Prefiero respuestas detalladas.","2026-01-06T00:00:00Z",{surface:"other"});
  await priorFixture(owner.id,"Prefiero respuestas detalladas.","2026-01-07T00:00:00Z",{status:"archived"});
  const input={session_id:destination.id,project_id:"hocker-one",user_id:owner.id,kind:"style"};
  const recall=storeExports.readPriorNovaPrivatePreference;
  let answer=await recall(input);
  assert.equal(answer.reply,"Prefieres respuestas claras.");
  assert.equal(answer.sourceId,newer.id);
  assert.equal((await recall({...input,user_id:viewer.id})).status,"unverified");
  assert.equal((await recall({...input,project_id:"other"})).status,"unverified");
  checked(await admin.from("agi_sessions").update({consent_state:"revoked"}).eq("id",newer.sessionId),"revoke local source");
  answer=await recall(input);
  assert.equal(answer.sourceId,older.id);
  const wrongRole=await priorFixture(owner.id,"Prefiero respuestas detalladas.","2026-01-08T00:00:00Z",{},{role:"assistant"});
  assert.equal((await recall(input)).status,"unverified");
  checked(await admin.from("agi_sessions").update({status:"archived"}).eq("id",wrongRole.sessionId),"retire invalid local source");
  assert.equal((await recall({...input,kind:"address"})).status,"none");
  checked(await admin.from("agi_sessions").update({consent_state:"revoked"}).eq("id",destination.id),"revoke destination");
  assert.equal((await recall(input)).status,"unverified");
  console.log("PASS real PostgREST explicit prior preference: owner isolation, scope, recency, revocation, no provider");
  // Exercise raw-context boundary with real Auth membership and PostgREST joins.
  const loadContext=storeExports.loadAgiConversationContext;
  const contextScope={session_id:own.id,project_id:"hocker-one",agi_id:"nova",user_id:owner.id};
  assert.ok((await loadContext(contextScope)).recent_messages.length>0);
  await assert.rejects(loadContext({...contextScope,user_id:null}),/AGI_PRIVATE_SESSION_ACCESS/);
  await assert.rejects(loadContext({...contextScope,user_id:viewer.id}),/AGI_PRIVATE_SESSION_ACCESS/);
  await assert.rejects(loadContext({...contextScope,session_id:destination.id}),/AGI_PRIVATE_SESSION_ACCESS/);

  const revocable=await identity("viewer");
  const privateSession={id:randomUUID(),thread_id:randomUUID(),project_id:"hocker-one",agi_id:"nova",user_id:revocable.id,channel:"hocker-one",surface:"nova-chat",summary:"PRIVATE_LOCAL_SUMMARY"};
  checked(await admin.from("agi_sessions").insert(privateSession),"seed local private session");
  const privateMessage={id:randomUUID(),session_id:privateSession.id,project_id:"hocker-one",agi_id:"nova",role:"user",content:"PRIVATE_LOCAL_MESSAGE",meta:{}};
  const echo={...privateMessage,id:randomUUID(),role:"assistant",content:"PRIVATE_PRIOR_ECHO",meta:{private_preference_scope:"explicit_request_only"}};
  checked(await admin.from("agi_messages").insert([privateMessage,echo,{...privateMessage,id:randomUUID(),agi_id:"other",content:"WRONG_AGI_PRIVATE"},{...privateMessage,id:randomUUID(),project_id:"other",content:"WRONG_PROJECT_PRIVATE"}]),"seed local scoped messages");
  const scoped={session_id:privateSession.id,project_id:"hocker-one",agi_id:"nova",user_id:revocable.id};
  const normal=await loadContext(scoped);
  assert.equal(normal.summary,"PRIVATE_LOCAL_SUMMARY");
  assert.deepEqual(Array.from(normal.recent_messages,row=>row.content),["PRIVATE_LOCAL_MESSAGE"]);
  assert.equal((await loadContext({...scoped,include_prior_recall_replies:true})).recent_messages.length,2);
  checked(await admin.from("agi_sessions").update({retention_policy:"ephemeral"}).eq("id",privateSession.id),"mark local session ephemeral");
  await assert.rejects(loadContext(scoped),/AGI_PRIVATE_SESSION_ACCESS/);
  checked(await admin.from("agi_sessions").update({retention_policy:"durable",consent_state:"revoked"}).eq("id",privateSession.id),"revoke local private session");
  await assert.rejects(loadContext(scoped),/AGI_PRIVATE_SESSION_ACCESS/);
  const listAfterRevoke=await get(history,revocable,200,"local revoked history list");
  assert.ok(!listAfterRevoke.sessions.some(row=>row.id===privateSession.id));
  checked(await admin.from("agi_sessions").update({consent_state:"authorized"}).eq("id",privateSession.id),"restore disposable local consent for membership predicate");
  await priorFixture(revocable.id,"Prefiero respuestas breves.","2026-01-01T00:00:00Z");
  assert.equal((await recall({...scoped,kind:"style"})).status,"found");
  // Membership deletion is performed ONLY inside the disposable test database;
  // do not broaden any application service-role grants for this fixture.
  const revokeMembership=spawnSync("docker",["exec","-i","supabase_db_hocker-acceptance","psql","-X","-v","ON_ERROR_STOP=1","-U","postgres","-d","postgres"],{input:`delete from public.project_members where project_id='hocker-one' and user_id='${revocable.id}';`,encoding:"utf8",timeout:30000});
  assert.equal(revokeMembership.status,0,"isolated membership deletion");
  await assert.rejects(loadContext(scoped),/AGI_PRIVATE_SESSION_ACCESS/);
  assert.equal((await recall({...scoped,kind:"style"})).status,"unverified");
  await get(history,revocable,403,"actual revoked membership history denied");
  console.log("PASS real PostgREST private session scope, revoked consent, membership removal and explicit-only recall echo");

  // Actual PostgREST join for the new chat-origin source contract; no provider or task writes.
  const delegationContract = {}, delegationSource = {};
  compileFixture("src/lib/nova-chat-delegation-contract.ts",delegationContract,()=>{throw new Error("unexpected import");});
  compileFixture("src/lib/nova-chat-delegation-source.ts",delegationSource,name=>{
    if(name==="server-only") return {};
    if(name==="@/lib/supabase-admin") return {createAdminSupabase:()=>admin};
    if(name==="@/lib/nova-chat-delegation-contract") return delegationContract;
    throw new Error("Unexpected import: "+name);
  });
  const confirmation={session_id:randomUUID(),thread_id:randomUUID(),message_id:randomUUID(),trace_id:randomUUID()};
  checked(await admin.from("agi_sessions").insert({id:confirmation.session_id,thread_id:confirmation.thread_id,project_id:"hocker-one",agi_id:"nova",user_id:owner.id,channel:"hocker-one",surface:"nova-chat"}),"seed disposable delegation session");
  checked(await admin.from("agi_messages").insert({id:confirmation.message_id,session_id:confirmation.session_id,trace_id:confirmation.trace_id,project_id:"hocker-one",agi_id:"nova",role:"user",content:"Confirmo delegar una revisión de solo lectura a HOSTIA."}),"seed disposable authorization");
  await delegationSource.assertChatSource(confirmation,owner.id);
  await assert.rejects(delegationSource.assertChatSource(confirmation,viewer.id),/FREE_DELEGATION_CHAT_SOURCE_INVALID/);
  await assert.rejects(delegationSource.assertChatSource({...confirmation,trace_id:randomUUID()},owner.id),/FREE_DELEGATION_CHAT_SOURCE_INVALID/);
  checked(await admin.from("agi_sessions").update({consent_state:"revoked"}).eq("id",confirmation.session_id),"revoke disposable delegation session");
  await assert.rejects(delegationSource.assertChatSource(confirmation,owner.id),/FREE_DELEGATION_CHAT_SOURCE_INVALID/);
  const inspection={session_id:randomUUID(),thread_id:randomUUID(),message_id:randomUUID(),trace_id:randomUUID(),kind:"inspection"};
  checked(await admin.from("agi_sessions").insert({id:inspection.session_id,thread_id:inspection.thread_id,project_id:"hocker-one",agi_id:"nova",user_id:owner.id,channel:"hocker-one",surface:"nova-chat"}),"seed disposable inspection session");
  checked(await admin.from("agi_messages").insert({id:inspection.message_id,session_id:inspection.session_id,trace_id:inspection.trace_id,project_id:"hocker-one",agi_id:"nova",role:"user",content:"Confirmo que HOSTIA consulte GitHub y Supabase en solo lectura."}),"seed disposable inspection consent");
  await delegationSource.assertChatSource(inspection,owner.id);
  await assert.rejects(delegationSource.assertChatSource({...inspection,kind:undefined},owner.id),/FREE_DELEGATION_CHAT_SOURCE_INVALID/);
  await assert.rejects(delegationSource.assertChatSource(inspection,viewer.id),/FREE_DELEGATION_CHAT_SOURCE_INVALID/);
  checked(await admin.from("agi_sessions").update({consent_state:"revoked"}).eq("id",inspection.session_id),"revoke disposable inspection session");
  await assert.rejects(delegationSource.assertChatSource(inspection,owner.id),/FREE_DELEGATION_CHAT_SOURCE_INVALID/);
  const recovery={session_id:randomUUID(),thread_id:randomUUID(),message_id:randomUUID(),trace_id:randomUUID(),kind:"inspection_recovery"};
  checked(await admin.from("agi_sessions").insert({id:recovery.session_id,thread_id:recovery.thread_id,project_id:"hocker-one",agi_id:"nova",user_id:owner.id,channel:"hocker-one",surface:"nova-chat"}),"seed disposable recovery session");
  checked(await admin.from("agi_messages").insert({id:recovery.message_id,session_id:recovery.session_id,trace_id:recovery.trace_id,project_id:"hocker-one",agi_id:"nova",role:"user",content:"Confirmo recuperar la revisión de HOSTIA de GitHub y Supabase en solo lectura."}),"seed disposable recovery consent");
  await delegationSource.assertChatSource(recovery,owner.id);
  await assert.rejects(delegationSource.assertChatSource({...recovery,kind:"inspection"},owner.id),/FREE_DELEGATION_CHAT_SOURCE_INVALID/);
  await assert.rejects(delegationSource.assertChatSource(recovery,viewer.id),/FREE_DELEGATION_CHAT_SOURCE_INVALID/);
  checked(await admin.from("agi_sessions").update({consent_state:"revoked"}).eq("id",recovery.session_id),"revoke disposable recovery session");
  await assert.rejects(delegationSource.assertChatSource(recovery,owner.id),/FREE_DELEGATION_CHAT_SOURCE_INVALID/);
  const infrastructure={session_id:randomUUID(),thread_id:randomUUID(),message_id:randomUUID(),trace_id:randomUUID(),kind:"infrastructure"};
  checked(await admin.from("agi_sessions").insert({id:infrastructure.session_id,thread_id:infrastructure.thread_id,project_id:"hocker-one",agi_id:"nova",user_id:owner.id,channel:"hocker-one",surface:"nova-chat"}),"seed disposable infrastructure session");
  checked(await admin.from("agi_messages").insert({id:infrastructure.message_id,session_id:infrastructure.session_id,trace_id:infrastructure.trace_id,project_id:"hocker-one",agi_id:"nova",role:"user",content:"Confirmo que HOSTIA consulte Vercel y Cloudflare en solo lectura."}),"seed disposable infrastructure consent");
  await delegationSource.assertChatSource(infrastructure,owner.id);
  await assert.rejects(delegationSource.assertChatSource({...infrastructure,kind:"inspection"},owner.id),/FREE_DELEGATION_CHAT_SOURCE_INVALID/);
  await assert.rejects(delegationSource.assertChatSource(infrastructure,viewer.id),/FREE_DELEGATION_CHAT_SOURCE_INVALID/);
  checked(await admin.from("agi_sessions").update({consent_state:"revoked"}).eq("id",infrastructure.session_id),"revoke disposable infrastructure session");
  await assert.rejects(delegationSource.assertChatSource(infrastructure,owner.id),/FREE_DELEGATION_CHAT_SOURCE_INVALID/);
  const publicHealth={session_id:randomUUID(),thread_id:randomUUID(),message_id:randomUUID(),trace_id:randomUUID(),kind:"public_health"};
  checked(await admin.from("agi_sessions").insert({id:publicHealth.session_id,thread_id:publicHealth.thread_id,project_id:"hocker-one",agi_id:"nova",user_id:owner.id,channel:"hocker-one",surface:"nova-chat"}),"seed disposable publicHealth session");
  checked(await admin.from("agi_messages").insert({id:publicHealth.message_id,session_id:publicHealth.session_id,trace_id:publicHealth.trace_id,project_id:"hocker-one",agi_id:"nova",role:"user",content:"Confirmo que HOSTIA compruebe la salud pública de Hocker ONE y el coordinador NOVA en solo lectura."}),"seed disposable publicHealth consent");
  await delegationSource.assertChatSource(publicHealth,owner.id);
  await assert.rejects(delegationSource.assertChatSource({...publicHealth,kind:"inspection"},owner.id),/FREE_DELEGATION_CHAT_SOURCE_INVALID/);
  await assert.rejects(delegationSource.assertChatSource(publicHealth,viewer.id),/FREE_DELEGATION_CHAT_SOURCE_INVALID/);
  checked(await admin.from("agi_sessions").update({consent_state:"revoked"}).eq("id",publicHealth.session_id),"revoke disposable publicHealth session");
  await assert.rejects(delegationSource.assertChatSource(publicHealth,owner.id),/FREE_DELEGATION_CHAT_SOURCE_INVALID/);
  console.log("PASS real PostgREST chat delegation source: exact session/trace, owner isolation, revoked consent; no model calls");
  // Disposable fixture only: both submission paths reject forged reserved receipts,
  // including duplicate attempts using only the stored source hash.
  const reservedKey="specialist.research.sre-monitoring.renewal."+"c".repeat(64);
  const legacySubmit="http://127.0.0.1:3000/api/agi/learning/submit";
  const genericWrite="http://127.0.0.1:3000/api/agi/runtime/memory/write-gate";
  const submitFixture=async(url,body,code)=>{
    const res=await fetch(url,{method:"POST",headers:{"content-type":"application/json","x-hocker-internal-key":fixtureInternalToken},body:JSON.stringify(body),redirect:"manual",signal:AbortSignal.timeout(90000)});
    assert.equal(res.status,code);assert.equal((await res.json()).reason,"renewal_server_only");
  };
  const reservedInput={project_id:"hocker-one",source_agi_id:"syntia",learning_title:"Local reserved proof",learning_summary:"Local fixture",canonical_memory_key:reservedKey,source_hash:"c".repeat(64)};
  await submitFixture(legacySubmit,reservedInput,403);
  await submitFixture(genericWrite,{...reservedInput,action:"submit_proposal"},403);
  for(const forged of [{canonical_memory_key:[reservedKey]},{canonical_memory_key:[[reservedKey]]},{canonical_memory_key:"fixture.nonreserved",submitted_by:[" specialist-sre-renewal-v1 "]}]){
    await submitFixture(legacySubmit,{...reservedInput,...forged},403);
    await submitFixture(genericWrite,{...reservedInput,...forged,action:"submit_proposal"},403);
  }
  const reservedId=randomUUID();
  checked(await admin.from("agi_learning_events").insert({...reservedInput,id:reservedId,status:"pending_review",times_seen:1,official_source:false}),"seed nonofficial reserved fixture");
  const {canonical_memory_key:ignoredReservedKey,...hashOnly}=reservedInput;
  await submitFixture(legacySubmit,hashOnly,403);
  const storedReserved=checked(await admin.from("agi_learning_events").select("id,times_seen,canonical_memory_key").eq("id",reservedId).single(),"verify reserved receipt unchanged");
  assert.equal(storedReserved.times_seen,1);
  assert.equal(storedReserved.canonical_memory_key,reservedKey);
  console.log("PASS generic and legacy writes cannot forge or mutate reserved renewal receipts");
  // Even a reserved successor with a tampered category cannot turn an
  // independent advisory or caller-supplied evidence into publication authority.
  const renewalFixtureId="c5a04fea-ea01-54ae-8a4a-21c261f69fc7";
  checked(await admin.from("agi_learning_events").insert({id:renewalFixtureId,project_id:"hocker-one",status:"pending_review",
    learning_category:"general",learning_title:"Reserved successor fixture",learning_summary:"Disposable local fixture",official_source:false}),"seed reserved ID for denied approval");
  const renewalDecision={project_id:"hocker-one",learning_event_id:renewalFixtureId,decision:"approved",policy_notes:{specialist_advisory_run_id:randomUUID(),specialist_advisory_result_hash:"a".repeat(64)}};
  const legacyRenewalDecision=await fetch("http://127.0.0.1:3000/api/agi/learning/review",{method:"POST",headers:{"content-type":"application/json","x-hocker-internal-key":fixtureInternalToken},body:JSON.stringify({...renewalDecision,publish_to_memory:false}),redirect:"manual",signal:AbortSignal.timeout(90000)});
  assert.equal(legacyRenewalDecision.status,409);
  assert.equal((await legacyRenewalDecision.json()).reason,"renewal_review_not_publication_authority");
  const ownerRenewalDecision=await fetch("http://127.0.0.1:3000/api/agi/runtime/memory/review",{method:"POST",headers:{"content-type":"application/json",Cookie:owner.cookie()},body:JSON.stringify({...renewalDecision,action:"decision",publish_to_memory:true}),redirect:"manual",signal:AbortSignal.timeout(90000)});
  assert.equal(ownerRenewalDecision.status,409);
  assert.equal((await ownerRenewalDecision.json()).reason,"renewal_review_not_publication_authority");
  // Even a claimed deterministic semantic correction with the historical run ID
  // and digest cannot be promoted into formal approval/publication.
  const forgedCorrectionDecision={...renewalDecision,policy_notes:{...renewalDecision.policy_notes,
    semantic_correction:{status:"verified_renewal_semantic_correction",task_id:"5e163aca-bc7f-4a3f-9994-1690abf3f871",
      run_id:"f0532101-9e2f-496a-a554-6072ed7f3e2a",result_hash:"2ef66a1c0add3cde42e2cbc01833cecf51ed8f9785469736fb921d214077baf5",
      publication_authority:true, approved:true,published:true}}};
  // The internal endpoint intentionally refuses publication without a real
  // Owner session (401), before reaching the reserved proposal barrier.
  // Exercise internal approval without publication and Owner publication
  // separately so both reach the explicit 409 barrier.
  for(const [url,headers,body,expected] of [
    ["http://127.0.0.1:3000/api/agi/learning/review",{"content-type":"application/json","x-hocker-internal-key":fixtureInternalToken},{...forgedCorrectionDecision,publish_to_memory:true},401],
    ["http://127.0.0.1:3000/api/agi/learning/review",{"content-type":"application/json","x-hocker-internal-key":fixtureInternalToken},{...forgedCorrectionDecision,publish_to_memory:false},409],
    ["http://127.0.0.1:3000/api/agi/runtime/memory/review",{"content-type":"application/json",Cookie:owner.cookie()},{...forgedCorrectionDecision,action:"decision",publish_to_memory:true},409],
  ]){
    const denied=await fetch(url,{method:"POST",headers,body:JSON.stringify(body),redirect:"manual",signal:AbortSignal.timeout(90000)});
    assert.equal(denied.status,expected);
    if(expected===409)assert.equal((await denied.json()).reason,"renewal_review_not_publication_authority");
  }
  console.log("PASS semantic correction has no execution action and cannot authorize approval or publication");
  // Shared keys and authenticated Owner notes are not independent review.
  const beforeRenewal=checked(await admin.from("agi_learning_events").select("*").eq("id",renewalFixtureId).single(),"reserved successor before denied decisions");
  const unsignedVertx=await fetch("http://127.0.0.1:3000/api/agi/runtime/memory/review",{method:"POST",headers:{"content-type":"application/json",Cookie:owner.cookie()},
    body:JSON.stringify({project_id:"hocker-one",action:"submit_vertx_review",confirm:true,proof:{signature:"forged",approved:true}}),redirect:"manual",signal:AbortSignal.timeout(90000)});
  assert.equal(unsignedVertx.status,400);
  assert.equal((await unsignedVertx.json()).reason,"unsupported_memory_review_action");
  console.log("PASS VERTX verification preparation exposes no acceptance action even with authenticated Owner");

  for(const id of [renewalFixtureId,reservedId]){
    for(const decision of ["noted","rejected","blocked","needs_changes"]){
      const denied=await fetch("http://127.0.0.1:3000/api/agi/learning/review",{method:"POST",headers:{"content-type":"application/json","x-hocker-internal-key":fixtureInternalToken},body:JSON.stringify({...forgedCorrectionDecision,learning_event_id:id,decision,publish_to_memory:false}),redirect:"manual",signal:AbortSignal.timeout(90000)});
      assert.equal(denied.status,409);
      assert.equal((await denied.json()).reason,"renewal_independent_reviewer_required");
    }
  }
  const ownerNote=await fetch("http://127.0.0.1:3000/api/agi/runtime/memory/review",{method:"POST",headers:{"content-type":"application/json",Cookie:owner.cookie()},body:JSON.stringify({...forgedCorrectionDecision,action:"decision",decision:"noted",publish_to_memory:false}),redirect:"manual",signal:AbortSignal.timeout(90000)});
  assert.equal(ownerNote.status,409);
  assert.equal((await ownerNote.json()).reason,"renewal_independent_reviewer_required");
  assert.deepEqual(checked(await admin.from("agi_learning_events").select("*").eq("id",renewalFixtureId).single(),"reserved successor after denied decisions"),beforeRenewal);
  console.log("PASS reserved independent reviewer gate rejects generic decisions and leaves genuine successor unchanged");
  assert.equal(checked(await admin.from("agi_learning_reviews").select("id"),"renewal blocking no review").length,0);
  assert.equal(checked(await admin.from("agi_memory_mirror").select("id"),"renewal blocking no mirror").length,0);
  console.log("PASS reserved successor advisory cannot authorize internal approval or Owner publication even with tampered category");
  // Preserve a genuine Owner's explicit stop, on the separate disposable
  // reservation-marker fixture only. Never treat it as reviewer approval.
  const ownerStop=await fetch("http://127.0.0.1:3000/api/agi/runtime/memory/review",{method:"POST",headers:{"content-type":"application/json",Cookie:owner.cookie()},body:JSON.stringify({...forgedCorrectionDecision,learning_event_id:reservedId,action:"decision",decision:"blocked",publish_to_memory:false}),redirect:"manual",signal:AbortSignal.timeout(90000)});
  const stopBody=await ownerStop.json();
  assert.equal(ownerStop.status,200,"Disposable Owner stop response: "+JSON.stringify(stopBody));
  assert.equal(stopBody.published,false);assert.equal(stopBody.reviewer_role,"owner");
  const stop=checked(await admin.from("agi_learning_reviews").select("decision,reviewer_role,policy_notes").eq("learning_event_id",reservedId).single(),"disposable authenticated Owner stop");
  assert.equal(stop.decision,"blocked");assert.equal(stop.reviewer_role,"owner");
  assert.equal(stop.policy_notes.reserved_renewal_owner_stop,true);
  assert.equal(stop.policy_notes.independent_review,false);
  assert.equal(stop.policy_notes.semantic_correction,undefined);
  const stoppedEvent=checked(await admin.from("agi_learning_events").select("status,reviewed_by,reviewed_at").eq("id",reservedId).single(),"Owner stop persisted");
  assert.equal(stoppedEvent.status,"blocked");assert.equal(stoppedEvent.reviewed_by,"nova");assert.ok(stoppedEvent.reviewed_at);
  const stopAudit=checked(await admin.from("events").select("data").eq("type","memory_review_gate.decision").eq("data->>learning_event_id",reservedId).single(),"Owner stop audit persisted");
  assert.equal(stopAudit.data.gate_actor,"session_owner");assert.equal(stopAudit.data.published,false);
  assert.equal(checked(await admin.from("agi_memory_mirror").select("id"),"Owner stop no mirror").length,0);
  console.log("PASS authenticated Owner can stop without granting reviewer authority or persisting claimed proof");
  console.log("ACCEPTANCE_SCOPE=local_actual_auth_postgrest_http_reads_and_authenticated_mobile_ui_with_fixture_schema; PRODUCTION=not_tested");
} finally {
  child.kill("SIGTERM");
}

