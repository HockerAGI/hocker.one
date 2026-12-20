import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
let calls=[],owner=true,enabled=true,mode="success";
globalThis.testDep={
  requireOwnerAal2Api:async()=>{calls.push("auth");return owner?{ok:true,userId:"owner"}:{ok:false,userId:null}},
  freeChatNovaHostiaDelegationConfigured:()=>enabled,
  ensureAgiSession: async x=>{calls.push("session");return {session_id:"session",thread_id:x.thread_id}},
  appendAgiMessage:async x=>{calls.push(x.role);return {id:x.role==="user"?"user-msg":"assistant-msg"}},
  syncAgiTurnToLegacyNova:async()=>{calls.push("sync");return {ok:true}},
  runOneChatNovaHostiaDelegation:async (ownerId,ref)=> {
    calls.push("run");
    assert.equal(ownerId,"owner");assert.equal(ref.session_id,"session");assert.equal(ref.message_id,"user-msg");assert.equal(ref.thread_id,"thread");assert.match(ref.trace_id,/^[0-9a-f-]{36}$/);
    if(mode==="replay")throw new Error("FREE_DELEGATION_ALREADY_STARTED");
    if(mode==="failure")throw new Error("FREE_DELEGATION_COMPLETION_UNVERIFIED");
    if(mode==="not-recoverable")throw new Error("FREE_DELEGATION_RECOVERY_NOT_ELIGIBLE");
    if(mode==="inspection"||mode==="partial")assert.equal(ref.kind,"inspection");else if(mode==="recovery")assert.equal(ref.kind,"inspection_recovery");else if(mode==="infra"||mode==="infra-partial")assert.equal(ref.kind,"infrastructure");else if(mode==="health"||mode==="health-partial")assert.equal(ref.kind,"public_health");else assert.equal(ref.kind,undefined);
    const healthSummary={http_state:"reachable",http_status:"200",dns_state:"resolved",tls_state:"valid",certificate_expires_at:"2027-02-01T00:00:00Z",uptime_verified:false,cron_verified:false,authenticated_endpoints_verified:false};
    const observations = (mode==="health"||mode==="health-partial") ? [
      {tool_key:"vercel",scope:"hostia_hocker_one_public_health",summary:healthSummary},
      {tool_key:"cloudflare",scope:"hostia_coordinator_public_health",summary:{...healthSummary,http_state:"unknown",http_status:null}}
    ] : (mode==="infra"||mode==="infra-partial") ? [
      {tool_key:"vercel",scope:"hostia_vercel_production_alias",summary:{production_alias:"hockerone.vercel.app",deployment_state:"READY"}},
      {tool_key:"cloudflare",scope:"hostia_cloudflare_workers_ai_catalog",summary:{model_listed:true,model:"@cf/zai-org/glm-4.7-flash"}}
    ] : [
      {tool_key:"github",summary:{repo_found:true,default_branch:"main",pushed_at:"2026-12-19T12:00:00Z"}},
      {tool_key:"supabase",summary:{profile_found:true,actions_guarded:true,status:"active"}}
    ];
    return {parent:{run_id:"parent",result_hash:"p",summary:"Propuesta. FIN_DELEGACION"},child:{run_id:"child",result_hash:"c",summary:"Revisión. FIN_DELEGACION",...((mode==="inspection"||mode==="recovery"||mode==="infra"||mode==="health")?{observations}:(mode==="partial"||mode==="infra-partial"||mode==="health-partial")?{observations:observations.slice(0,1)}:{})}};
  }
};
const mock = names => "data:text/javascript,"+encodeURIComponent(names.map(n=>"export const "+n+"=globalThis.testDep."+n+";").join("\n"));
registerHooks({resolve(spec,ctx,next){
  if(spec==="server-only")return {url:"data:text/javascript,export%20%7B%7D",shortCircuit:true};
  if(spec==="@/lib/owner-session-gate")return {url:mock(["requireOwnerAal2Api"]),shortCircuit:true};
  if(spec==="@/lib/agi-session-store")return {url:mock(["ensureAgiSession","appendAgiMessage","syncAgiTurnToLegacyNova"]),shortCircuit:true};
  if(spec==="@/lib/agi-free-delegation-canary")return {url:mock(["freeChatNovaHostiaDelegationConfigured","runOneChatNovaHostiaDelegation"]),shortCircuit:true};
  if(spec==="@/lib/nova-chat-delegation-contract")return {url:new URL("../src/lib/nova-chat-delegation-contract.ts",import.meta.url).href,shortCircuit:true};
  return next(spec,ctx);
}});
const {chatDelegationResponse}=await import("../src/lib/nova-chat-delegation.ts");
const request=(origin="https://hockerone.vercel.app")=>new Request("https://hockerone.vercel.app/api/nova/chat/stream",{method:"POST",headers:{origin,host:"hockerone.vercel.app"}});
const input={project_id:"hocker-one",user_id:"owner",thread_id:"thread",message:"Confirmo delegar una revisión de solo lectura a HOSTIA.",allow_actions:false};
test("actual handler isolated dependencies: origin, AAL2, disabled, duplicate, uncertain and success", async () => {
let result=await chatDelegationResponse(request("https://evil.test"),input);
assert.equal(result.status,403);assert.deepEqual(calls,[]);
result=await chatDelegationResponse(request(),{...input,allow_actions:true});
assert.equal(result.status,400);assert.deepEqual(calls,[]);
result=await chatDelegationResponse(request(),{...input,tools_requested:["git"]});
assert.equal(result.status,400);assert.deepEqual(calls,[]);
owner=false;result=await chatDelegationResponse(request(),input);assert.equal(result.status,403);assert.deepEqual(calls,["auth"]);
calls=[];owner=true;enabled=false;result=await chatDelegationResponse(request(),input);
assert.equal(result.status,409);assert.deepEqual(calls,["auth"]);
calls=[];enabled=true;mode="failure";result=await chatDelegationResponse(request(),input);
assert.equal(result.status,409);assert.deepEqual(calls,["auth","session","user","run"]);
calls=[];mode="replay";result=await chatDelegationResponse(request(),input);
assert.equal(result.status,409);assert.match(result.body.error,/ya fue iniciada/);assert.deepEqual(calls,["auth","session","user","run"]);
calls=[];mode="success";result=await chatDelegationResponse(request(),input);
assert.equal(result.status,200);assert.deepEqual(calls,["auth","session","user","run","assistant","sync"]);assert.equal(result.body.meta.model_requests,2);assert.equal(result.body.meta.persisted.assistant_message_id,"assistant-msg");assert.match(result.body.reply,/HOSTIA: Revisión/);

});

test("separate inspection consent never reports success without both observed facts",async()=>{
  const inspect={...input,message:"Confirmo que HOSTIA consulte GitHub y Supabase en solo lectura."};
  calls=[];mode="partial";let result=await chatDelegationResponse(request(),inspect);
  assert.equal(result.status,503);assert.deepEqual(calls,["auth","session","user","run"]);
  calls=[];mode="inspection";result=await chatDelegationResponse(request(),inspect);
  assert.equal(result.status,200);assert.equal(result.body.meta.tools_executed,2);assert.equal(result.body.meta.model_tools_executed,0);
  assert.equal(result.body.meta.observed_facts.length,2);assert.match(result.body.reply,/GitHub: repositorio HockerAGI\/hocker.one accesible/);
  assert.match(result.body.reply,/No se comprobó la disponibilidad de Vercel ni Cloudflare/);
});

test("new recovery consent is isolated, still requires owner and no material actions",async()=>{
 const recover={...input,message:"Confirmo recuperar la revisión de HOSTIA de GitHub y Supabase en solo lectura."};
 calls=[];mode="not-recoverable";let result=await chatDelegationResponse(request(),recover);assert.equal(result.status,409);assert.match(result.body.error,/recuperarse de forma segura/);
 calls=[];mode="recovery";result=await chatDelegationResponse(request(),recover);assert.equal(result.status,200);assert.equal(result.body.meta.route,"free-chat-nova-hostia-inspection-recovery");assert.equal(result.body.meta.tools_executed,2);assert.equal(result.body.meta.external_writes_executed,false);
 calls=[];result=await chatDelegationResponse(request(),{...recover,allow_actions:true});assert.equal(result.status,400);assert.deepEqual(calls,[]);
});

test("infrastructure handler distinguishes the two facts, partial failure and permission",async()=>{
 const infra={...input,message:"Confirmo que HOSTIA consulte Vercel y Cloudflare en solo lectura."};
 calls=[];mode="infra-partial";let result=await chatDelegationResponse(request(),infra);
 assert.equal(result.status,503);assert.deepEqual(calls,["auth","session","user","run"]);
 calls=[];mode="infra";result=await chatDelegationResponse(request(),infra);
 assert.equal(result.status,200);assert.equal(result.body.meta.route,"free-chat-nova-hostia-infrastructure");
 assert.equal(result.body.meta.tools_executed,2);assert.equal(result.body.meta.external_writes_executed,false);
 assert.match(result.body.reply,/estado: READY/);assert.match(result.body.reply,/No se comprobaron el tiempo de actividad/);
 calls=[];result=await chatDelegationResponse(request(),{...infra,allow_actions:true});assert.equal(result.status,400);assert.deepEqual(calls,[]);
});

test("public health reports unknown rather than availability, and requires both observations",async()=>{
 const health={...input,message:"Confirmo que HOSTIA compruebe la salud pública de Hocker ONE y el coordinador NOVA en solo lectura."};
 calls=[];mode="health-partial";let result=await chatDelegationResponse(request(),health);assert.equal(result.status,503);
 calls=[];mode="health";result=await chatDelegationResponse(request(),health);assert.equal(result.status,200);assert.equal(result.body.meta.route,"free-chat-nova-hostia-public-health");assert.equal(result.body.meta.tools_executed,2);assert.match(result.body.reply,/Coordinador NOVA: HTTP no confirmado/);assert.match(result.body.reply,/no demuestra una caída/);
 calls=[];result=await chatDelegationResponse(request(),{...health,allow_actions:true});assert.equal(result.status,400);assert.deepEqual(calls,[]);
});
