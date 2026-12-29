import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import test from "node:test";
import {chatDelegationKey} from "../src/lib/nova-chat-delegation-contract.ts";
const worker="hocker-one-unified:sfo1:00000000-0000-0000-0000-000000000001";
const task={id:"failed-task",project_id:"hocker-one",agi_id:"nova",created_by:"owner",status:"failed",error:"FREE_DELEGATION_INFERENCE_CONTRACT_REJECTED",result_hash:null,parent_run_id:null,idempotency_key:chatDelegationKey("nova","inspection"),attempt_count:1,max_attempts:1,input:{no_tools:true,free_only:true,chat_source:{kind:"inspection"},chat_source_sha256:"a".repeat(64)},payload:{source:"hocker-one-free-nova-hostia-delegation-v1",no_external_actions:true,no_auto_dispatch:true},output:{},evidence:[{kind:"free_delegation_failure",task_id:"failed-task",run_id:"failed-run",worker_id:worker}]};
const run={id:"failed-run",task_id:"failed-task",project_id:"hocker-one",agi_id:"nova",status:"failed",error:task.error,result_hash:null,provider:"cloudflare-workers-ai",model:"@cf/zai-org/glm-4.7-flash",worker_id:worker,finished_at:"2026-12-19T23:48:30Z",output:{ok:false,verified_execution:false},input:{delegation_role:"nova",parent_run_id:null,input:{no_tools:true,chat_source_sha256:task.input.chat_source_sha256}}};


const records={agi_tasks:[structuredClone(task)],agi_runs:[structuredClone(run)],project_members:[{project_id:"hocker-one",role:"owner",user_id:"owner"}],agi_agents:["nova","hostia",...Array.from({length:14},(_,i)=>"other-"+i)].map(agi_id=>({project_id:"hocker-one",agi_id,allow_actions:false})),agi_action_queue:[]};
let calls=[],serial=0,wrongRunTrace=false;
const model="@cf/zai-org/glm-4.7-flash";
function query(table){
  let rows=records[table],filters=[],head=false,write=null;
  const result=()=>{
    let selected=rows.filter(x=>filters.every(fn=>fn(x)));
    if(write?.kind==="insert"){const added={id:"task-"+(++serial),...structuredClone(write.value)};rows.push(added);selected=[added];}
    if(write?.kind==="update")for (const r of selected)Object.assign(r,structuredClone(write.value));
    return {data:head?null:structuredClone(selected),count:head?selected.length:null,error:null};
  };
  return {select(_,opts){head=opts?.head===true;return this},eq(k,v){filters.push(x=>x[k]===v);return this},in(k,vs){filters.push(x=>vs.includes(x[k]));return this},insert(value){write={kind:"insert",value};return this},update(value){write={kind:"update",value};return this},maybeSingle(){const r=result();assert.ok(r.data.length<=1);return Promise.resolve({...r,data:r.data[0]??null})},single(){const r=result();assert.equal(r.data.length,1);return Promise.resolve({...r,data:r.data[0]})},then(resolve,reject){return Promise.resolve(result()).then(resolve,reject)}};
}
const sb={from:query,async rpc(name,p){
  const task=records.agi_tasks.find(x=>x.id===p.p_task_id);assert.ok(task);
  if(name==="start_serverless_agi_execution"){
    calls.push("start:"+p.p_agi_id);const r={id:"run-"+(++serial),task_id:task.id,agi_id:p.p_agi_id,project_id:p.p_project_id,worker_id:p.p_worker_id,provider:p.p_provider,model:p.p_model,input:structuredClone(p.p_input),trace_id:wrongRunTrace?"00000000-0000-4000-8000-000000000099":p.p_trace_id,status:"running",output:{},evidence:[],result_hash:null};
    records.agi_runs.push(r);return {data:[{run_id:r.id}],error:null};
  }
  if(name==="complete_serverless_agi_execution"){
    const r=records.agi_runs.find(x=>x.id===p.p_run_id);assert.ok(r);
    calls.push("complete:"+r.agi_id);Object.assign(r,{status:"completed",result_hash:p.p_result_hash,output:structuredClone(p.p_output),evidence:structuredClone(p.p_evidence)});
    Object.assign(task,{status:"completed",result_hash:p.p_result_hash,output:structuredClone(p.p_output),evidence:structuredClone(p.p_evidence)});return {data:[{run_id:r.id,result_hash:p.p_result_hash}],error:null};
  }
  if(name==="fail_agi_task"){Object.assign(task,{status:"failed",error:p.p_error,evidence:p.p_evidence});return {data:null,error:null}}
  throw Error(name);
}};
globalThis.recoveryDeps={
  createAdminSupabase:()=>sb,assertAgiBacklogReviewed:async()=>{},AGI_QUEUE_BLOCKING_STATUSES:["pending","approved","executing"],cloudflareFreePilotConfigured:()=>true,CF_FREE_MODEL:model,
  cloudflareWorkersAiProvider:{complete:async input=>{assert.equal(input.free_only,true);assert.deepEqual(input.tools,[]);assert.equal(input.web_search,false);calls.push("model");return {provider:"cloudflare-workers-ai",route:"cloudflare-workers-ai",model,text:"Explicación normal, sin marcador final.",usage:{tokens_in:1,tokens_out:1,total_tokens:2},tool_calls:[]}}},
  buildCanonicalProfilePrompt:()=>"",requireCanonicalAgi:x=>x,requireOwnerAal2Api:async()=>({ok:true,userId:"owner"}),
  assertChatSource:async(source,owner)=>{assert.ok(["inspection_recovery","infrastructure","public_health"].includes(source.kind));assert.equal(owner,"owner")},
  assertHostiaHealthAssignments:async()=>{calls.push("health-assignments")},
  readHostiaHealthObservation:async tool=>{calls.push("health:"+tool);assert.equal(records.agi_tasks.find(x=>x.idempotency_key===chatDelegationKey("nova","public_health")).status,"completed");return {tool_key:tool,summary:{fixture:true}}},
  assertHostiaInfrastructureAssignments:async()=>{calls.push("infra-assignments")},
  readHostiaInfrastructureObservation:async tool=>{calls.push("read:"+tool);assert.equal(records.agi_tasks.find(x=>x.idempotency_key===chatDelegationKey("nova","infrastructure")).status,"completed");return {tool_key:tool,summary:{fixture:true}}},
  assertHostiaInspectionAssignments:async()=>{calls.push("assignments")},
  readHostiaAssignedObservation:async tool=>{calls.push("read:"+tool);assert.equal(records.agi_tasks.find(x=>x.idempotency_key===chatDelegationKey("nova","inspection_recovery")).status,"completed");return {tool_key:tool,summary:{fixture:true}}}
};
const mock=names=>"data:text/javascript,"+encodeURIComponent(names.map(n=>"export const "+n+"=globalThis.recoveryDeps."+n+";").join("\n"));
registerHooks({resolve(spec,ctx,next){if(spec==="server-only")return {url:"data:text/javascript,export%20%7B%7D",shortCircuit:true};if(spec==="@/lib/nova-chat-delegation-contract")return {url:new URL("../src/lib/nova-chat-delegation-contract.ts",import.meta.url).href,shortCircuit:true};const names={"@/lib/supabase-admin":["createAdminSupabase"],"@/lib/agi-stale-backlog-gate":["assertAgiBacklogReviewed"],"@/lib/agi-queue-lock":["AGI_QUEUE_BLOCKING_STATUSES"],"@/lib/cloudflare-zero-credit-policy":["cloudflareFreePilotConfigured","CF_FREE_MODEL"],"@/lib/agi-model-providers/cloudflare-workers-ai":["cloudflareWorkersAiProvider"],"@/lib/hocker-agi-operational":["buildCanonicalProfilePrompt","requireCanonicalAgi"],"@/lib/owner-session-gate":["requireOwnerAal2Api"],"@/lib/nova-chat-delegation-source":["assertChatSource"],"@/lib/agi-read-tool-runtime":["assertHostiaInspectionAssignments","readHostiaAssignedObservation","assertHostiaInfrastructureAssignments","readHostiaInfrastructureObservation","assertHostiaHealthAssignments","readHostiaHealthObservation"]}[spec];return names?{url:mock(names),shortCircuit:true}:next(spec,ctx)}});
const {runOneChatNovaHostiaDelegation}=await import("../src/lib/agi-free-delegation-canary.ts");
test("real runner recovery preserves the failed parent, accepts advisory prose, and performs assigned reads exactly once",async()=>{
  const source={kind:"inspection_recovery",session_id:"s",thread_id:"t",message_id:"new-confirmation",trace_id:"00000000-0000-4000-8000-000000000010"};
  await assert.rejects(runOneChatNovaHostiaDelegation("owner",source),/FREE_DELEGATION_CONFIG_DISABLED/);
  process.env.AGI_FREE_NOVA_HOSTIA_CHAT_INSPECTION_RECOVERY_ENABLED="true";
  const invalid=records.agi_tasks[0];invalid.status="completed";
  await assert.rejects(runOneChatNovaHostiaDelegation("owner",source),/FREE_DELEGATION_RECOVERY_NOT_ELIGIBLE/);
  assert.ok(!calls.includes("model"));invalid.status="failed";calls=[];
  const result=await runOneChatNovaHostiaDelegation("owner",source);
  assert.deepEqual(calls,["assignments","start:nova","model","complete:nova","start:hostia","read:github","read:supabase","model","complete:hostia"]);
  assert.equal(result.child.observations.length,2);
  assert.equal(result.child.parent_run_id,result.parent.run_id);
  assert.deepEqual(records.agi_tasks[0],task);assert.deepEqual(records.agi_runs[0],run);
  const child=records.agi_runs.find(x=>x.id===result.child.run_id);
  for (const id of [result.parent.task_id,result.child.task_id]) assert.equal(records.agi_tasks.find(x=>x.id===id).trace_id,source.trace_id);
  for (const id of [result.parent.run_id,result.child.run_id]) {const row=records.agi_runs.find(x=>x.id===id);assert.equal(row.trace_id,source.trace_id);assert.equal(row.output.trace_id,source.trace_id);assert.equal(row.evidence[0].trace_id,source.trace_id);}
  assert.equal(child.output.tools_executed,2);assert.equal(child.output.model_tools_executed,0);assert.equal(child.output.external_writes_executed,false);
  assert.equal(child.output.model_text_contract,"bounded_advisory_v1");assert.match(child.output.model_response_sha256,/^[a-f0-9]{64}$/);
  const parent=records.agi_tasks.find(x=>x.id===result.parent.task_id);
  assert.deepEqual(parent.input.snapshot.recovery_of,{failed_task_id:task.id,failed_run_id:run.id});
  calls=[];await assert.rejects(runOneChatNovaHostiaDelegation("owner",source),/FREE_DELEGATION_ALREADY_STARTED/);assert.deepEqual(calls,[]);
});

test("distinct infrastructure reservation executes only assigned scopes; no replay",async()=>{
  const source={kind:"infrastructure",session_id:"s2",thread_id:"t2",message_id:"infra-confirmation",trace_id:"00000000-0000-4000-8000-000000000020"};
  calls=[];process.env.VERCEL_ENV="production";delete process.env.AGI_FREE_NOVA_HOSTIA_CHAT_INFRA_ENABLED;
  await assert.rejects(runOneChatNovaHostiaDelegation("owner",source),/FREE_DELEGATION_CONFIG_DISABLED/);
  assert.deepEqual(calls,[]);
  process.env.AGI_FREE_NOVA_HOSTIA_CHAT_INFRA_ENABLED="true";
  const result=await runOneChatNovaHostiaDelegation("owner",source);
  assert.deepEqual(calls,["infra-assignments","start:nova","model","complete:nova","start:hostia","read:vercel","read:cloudflare","model","complete:hostia"]);
  assert.deepEqual(result.child.observations.map(x=>x.tool_key),["vercel","cloudflare"]);
  assert.deepEqual(records.agi_tasks[0],task);assert.deepEqual(records.agi_runs[0],run);
  calls=[];await assert.rejects(runOneChatNovaHostiaDelegation("owner",source),/FREE_DELEGATION_ALREADY_STARTED/);
  assert.deepEqual(calls,[]);
});

test("public health has a new consent, scoped reads only and no replay",async()=>{
 const source={kind:"public_health",session_id:"s3",thread_id:"t3",message_id:"health-confirmation",trace_id:"00000000-0000-4000-8000-000000000030"};calls=[];process.env.VERCEL_ENV="production";delete process.env.AGI_FREE_NOVA_HOSTIA_CHAT_HEALTH_ENABLED;
 await assert.rejects(runOneChatNovaHostiaDelegation("owner",source),/FREE_DELEGATION_CONFIG_DISABLED/);assert.deepEqual(calls,[]);
 process.env.AGI_FREE_NOVA_HOSTIA_CHAT_HEALTH_ENABLED="true";const result=await runOneChatNovaHostiaDelegation("owner",source);
 assert.deepEqual(calls,["health-assignments","start:nova","model","complete:nova","start:hostia","health:vercel","health:cloudflare","model","complete:hostia"]);
 assert.deepEqual(result.child.observations.map(x=>x.tool_key),["vercel","cloudflare"]);calls=[];
 await assert.rejects(runOneChatNovaHostiaDelegation("owner",source),/FREE_DELEGATION_ALREADY_STARTED/);assert.deepEqual(calls,[]);
});

test("mismatched stored run trace fails closed before any provider or assigned read",async()=>{
  // Reset only this disposable fixture to its original historical baseline.
  records.agi_tasks.splice(1);records.agi_runs.splice(1);calls=[];wrongRunTrace=true;
  const source={kind:"public_health",session_id:"s4",thread_id:"t4",message_id:"trace-mismatch",trace_id:"00000000-0000-4000-8000-000000000040"};
  try {
    await assert.rejects(runOneChatNovaHostiaDelegation("owner",source),/FREE_DELEGATION_RUN_TRACE_UNVERIFIED/);
    assert.deepEqual(calls,["health-assignments","start:nova"]);
    assert.equal(records.agi_tasks[1].status,"failed");
    assert.equal(records.agi_runs[1].status,"failed");
    assert.deepEqual(records.agi_tasks[0],task);assert.deepEqual(records.agi_runs[0],run);
    calls=[];await assert.rejects(runOneChatNovaHostiaDelegation("owner",source),/FREE_DELEGATION_ALREADY_STARTED/);
    assert.deepEqual(calls,[]);
  } finally {wrongRunTrace=false;}
});
