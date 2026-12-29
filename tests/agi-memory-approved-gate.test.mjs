import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL("../" + path, import.meta.url), "utf8");

test("pure memory policy accepts approved learning and canonical migration profiles only", () => {
  const script = [
    "import { isMemoryApprovedForAgi } from './src/lib/agi-memory-policy.ts';",
    "const now = Date.parse('2026-11-13T16:00:00Z');",
    "const row = {id:'m',project_id:'hocker-one',active:true,safety_status:'safe',",
    "approved_by_nova:true,approved_by_syntia:true,approved_by_vertx:true,approved_by_jurix:true,",
    "learning_event_id:'l',source_hash:'sha',source_type:'internal_metric',source_name:'NOVA',",
    "canonical_memory_key:'mirror:m',valid_from:'2026-01-01T00:00:00Z',expires_at:null};",
    "const approved = new Map([['l',{id:'l',project_id:'hocker-one',status:'approved',source_hash:'sha',valid_from:'2026-01-01T00:00:00Z',expires_at:null,contains_sensitive_data:false}]]);",
    "const pending = new Map([['l',{id:'l',project_id:'hocker-one',status:'pending_review',source_hash:'sha',valid_from:'2026-01-01T00:00:00Z',expires_at:null,contains_sensitive_data:false}]]);",
    "const check = (r, l) => isMemoryApprovedForAgi(r,l,'hocker-one',now);",
    "console.log(JSON.stringify([",
    "check(row,approved), check(row,pending),",
    "check({...row,approved_by_vertx:false},approved),",
    "check({...row,source_hash:'different'},approved),",
    "check({...row,project_id:'other'},approved),",
    "check({...row,expires_at:'2026-01-01T00:00:00Z'},approved),",
    "check({...row,learning_event_id:null,source_type:'owner_note'},approved),",
    "check({...row,learning_event_id:null,source_type:'official_source',source_name:'HOCKER AGI Canon 12.6C.1B',canonical_memory_key:'canon.profile.nova.12_6c_1b'},approved),",
    "]));",
  ].join("\n");
  const run = spawnSync(process.execPath,
    ["--experimental-strip-types", "--input-type=module", "--eval", script],
    { cwd: new URL("../", import.meta.url), encoding: "utf8", timeout: 10_000 });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout.trim()), [true,false,false,false,false,false,false,true]);
});

test("linked memory inherits the original approved source validity and privacy boundary", () => {
  const script = [
    "import { isMemoryApprovedForAgi } from './src/lib/agi-memory-policy.ts';",
    "const now = Date.parse('2026-11-13T16:00:00Z');",
    "const row = {id:'m',project_id:'hocker-one',active:true,safety_status:'safe',",
    "approved_by_nova:true,approved_by_syntia:true,approved_by_vertx:true,approved_by_jurix:true,",
    "learning_event_id:'l',source_hash:'sha',source_type:'internal_metric',source_name:'NOVA',",
    "canonical_memory_key:'mirror:m',valid_from:'2026-01-01T00:00:00Z',expires_at:null};",
    "const source = {id:'l',project_id:'hocker-one',status:'approved',source_hash:'sha',valid_from:'2026-01-01T00:00:00Z',expires_at:null,contains_sensitive_data:false};",
    "const check = (patch, at=now) => isMemoryApprovedForAgi(row,new Map([['l',{...source,...patch}]]),'hocker-one',at);",
    "console.log(JSON.stringify([check({}),",
    "check({expires_at:'2026-11-13T16:00:01Z'}), check({valid_from:'2026-11-13T16:00:00Z'}),",
    "check({expires_at:'2026-11-13T16:00:00Z'}), check({expires_at:'2025-01-01T00:00:00Z'}),",
    "check({valid_from:'2026-11-13T16:00:01Z'}), check({valid_from:'bad'}), check({expires_at:'bad'}),",
    "check({valid_from:null}), check({expires_at:undefined}), check({contains_sensitive_data:true}),",
    "check({contains_sensitive_data:null}), check({contains_sensitive_data:undefined}),",
    "check({status:'blocked'}), check({project_id:'foreign'}), check({id:'wrong'}), check({},NaN)]));",
  ].join("\n");
  const run = spawnSync(process.execPath,
    ["--experimental-strip-types", "--input-type=module", "--eval", script],
    { cwd: new URL("../", import.meta.url), encoding: "utf8", timeout: 10_000 });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout.trim()), [
    true,true,true,false,false,false,false,false,false,false,false,false,false,false,false,false,false,
  ]);
});

test("the live provenance lookup requests source validity and privacy fields", async () => {
  const code = await read("src/lib/agi-memory-approval-read.ts");
  assert.match(code, /\.select\("id,project_id,status,source_hash,valid_from,expires_at,contains_sensitive_data"\)/);
  assert.match(code, /\.eq\("project_id", projectId\)/);
  assert.match(code, /\.eq\("status", "approved"\)/);
});

test("approved memory resolver rechecks original evidence after the source read and fails closed on query errors", () => {
  const script = [
    "import assert from 'node:assert/strict';",
    "import { registerHooks } from 'node:module';",
    "const policyUrl = new URL('./src/lib/agi-memory-policy.ts', import.meta.url).href;",
    "registerHooks({ resolve(specifier, context, nextResolve) {",
    "if(specifier==='@/lib/supabase-admin') return {url:'data:text/javascript,export const createAdminSupabase=()=>globalThis.fixtureDb',shortCircuit:true};",
    "if(specifier==='@/lib/agi-memory-policy') return {url:policyUrl,shortCircuit:true};",
    "return nextResolve(specifier,context); }});",
    "const {resolveApprovedMemoryIds}=await import('./src/lib/agi-memory-approval-read.ts');",
    "const start = Date.parse('2026-11-13T16:00:00Z'); let clock=start; const originalNow=Date.now; Date.now=()=>clock;",
    "const flags={approved_by_nova:true,approved_by_syntia:true,approved_by_vertx:true,approved_by_jurix:true};",
    "const base={project_id:'hocker-one',active:true,safety_status:'safe',...flags,source_type:'internal_metric',source_name:'NOVA',valid_from:'2026-01-01T00:00:00Z',expires_at:null};",
    "const rows=[{...base,id:'m1',learning_event_id:'l1',source_hash:'a',canonical_memory_key:'mirror:m1'},",
    "{...base,id:'m2',learning_event_id:'l2',source_hash:'b',canonical_memory_key:'mirror:m2'},",
    "{...base,id:'m3',learning_event_id:'l3',source_hash:'c',canonical_memory_key:'mirror:m3'}];",
    "const sources=[{id:'l1',project_id:'hocker-one',status:'approved',source_hash:'a',valid_from:base.valid_from,expires_at:new Date(start+100).toISOString(),contains_sensitive_data:false},",
    "{id:'l2',project_id:'hocker-one',status:'approved',source_hash:'b',valid_from:base.valid_from,expires_at:null,contains_sensitive_data:false},",
    "{id:'l3',project_id:'hocker-one',status:'approved',source_hash:'c',valid_from:base.valid_from,expires_at:null,contains_sensitive_data:true}];",
    "let failed=false; let selects=0; const query={select(v){selects++;assert.equal(v,'id,project_id,status,source_hash,valid_from,expires_at,contains_sensitive_data');return this},",
    "eq(k,v){assert.ok((k==='project_id'&&v==='hocker-one')||(k==='status'&&v==='approved')); return this},",
    "in(k,v){assert.equal(k,'id');assert.deepEqual(v,['l1','l2','l3']);return this},",
    "async limit(n){assert.equal(n,3);clock=start+101;return failed?{data:null,error:{message:'fixture'}}:{data:sources,error:null}}};",
    "globalThis.fixtureDb={from(table){assert.equal(table,'agi_learning_events');return query}};",
    "try { assert.deepEqual([...await resolveApprovedMemoryIds(rows,'hocker-one')],['m2']);",
    "failed=true; await assert.rejects(resolveApprovedMemoryIds(rows,'hocker-one'),/AGI_MEMORY_APPROVAL_PROVENANCE_READ_FAILED/); assert.equal(selects,2);",
    "} finally { Date.now=originalNow; delete globalThis.fixtureDb; }",
  ].join("\n");
  const run = spawnSync(process.execPath,
    ["--experimental-strip-types", "--input-type=module", "--eval", script],
    { cwd: new URL("../", import.meta.url), encoding: "utf8", timeout: 10_000 });
  assert.equal(run.status, 0, run.stderr);
});

test("AGI context blocks partially approved and pending-learning memories before prompts", async () => {
  const code = await read("src/lib/agi-context-builder.ts");
  for (const flag of ["approved_by_nova","approved_by_syntia","approved_by_vertx","approved_by_jurix"]) {
    assert.ok(code.includes('.eq("' + flag + '", true)'));
  }
  assert.match(code, /resolveApprovedMemoryIds\(rows, input\.project_id\)/);
  assert.ok(code.indexOf("resolveApprovedMemoryIds(rows") < code.indexOf("Memory Mirror seguro, activo y aplicable"));
});

test("Memory Mirror GET is fail-closed by default and retains explicit Owner audit mode", async () => {
  const code = await read("src/app/api/agi/memory-mirror/route.ts");
  assert.match(code, /if \(!includeInactive\)/);
  assert.match(code, /resolveApprovedMemoryIds\(/);
  assert.match(code, /memory_approval_check_unavailable/);
  assert.match(code, /requireOwnerOrInternal/);
});

test("active AGI feeds must point to an eligible mirror row; historical review rows remain inspectable", async () => {
  const code = await read("src/app/api/agi/updates/feed/route.ts");
  assert.match(code, /resolveApprovedMemoryIds\(memories/);
  assert.match(code, /row\.status !== "active"/);
  assert.match(code, /feed_memory_approval_check_failed/);
  assert.match(code, /requireOwnerOrInternal/);
});
