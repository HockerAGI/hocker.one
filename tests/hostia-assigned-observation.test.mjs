import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import test from "node:test";
const calls=[];
let effectiveUrl="https://yvuibbcuntqpyqiuqggd.supabase.co";
let assigned=true,permission="read_guarded",ready=true,guarded=true,repo="HockerAGI/hocker.one";
function from(table){
  const filters={};let selected;
  assert.ok(["agi_agent_tools","agi_agents"].includes(table));
  return {select(value){selected=value;return this},eq(key,value){filters[key]=value;return this},
    abortSignal(signal){assert.ok(signal instanceof AbortSignal);return this},
    async maybeSingle(){
      calls.push({table,filters,selected});
      assert.equal(filters.project_id,"hocker-one");assert.equal(filters.agi_id,"hostia");
      if(table==="agi_agent_tools"){
        assert.equal(filters.enabled,true);
        return {data:assigned?{permission_level:permission,policy:{normalized_status:"connected",implementation_status:ready?"executor_ready":"missing_code",execution_enabled:ready}}:null,error:null};
      }
      return {data:{agi_id:"hostia",status:"active",autonomy_level:"read_only",allow_actions:!guarded},error:null};
    }};
}
globalThis.hostiaDeps={
  createAdminSupabase:()=>({from}),
  getAdminSupabaseUrl:()=>effectiveUrl,
  executeGitHubReadOperation:async (op,input,signal)=>{calls.push({op,input});assert.ok(signal instanceof AbortSignal);return {repository:repo,default_branch:"main",private:true,pushed_at:"2026-12-19T12:00:00Z",unused:"not forwarded"}},
  requireOperationalAgiId:x=>x,AGI_CERTIFICATION_VERSION:"fixture",AGI_TOOL_EVAL_VERSION:"fixture"
};
const mock=names=>"data:text/javascript,"+encodeURIComponent(names.map(n=>"export const "+n+"=globalThis.hostiaDeps."+n+";").join("\n"));
registerHooks({resolve(spec,ctx,next){
  const names={"@/lib/supabase-admin":["createAdminSupabase","getAdminSupabaseUrl"],"@/lib/github-runtime-executor":["executeGitHubReadOperation"],"@/lib/hocker-agi-operational":["requireOperationalAgiId"],"@/lib/agi-certification":["AGI_CERTIFICATION_VERSION","AGI_TOOL_EVAL_VERSION"]}[spec];
  return names?{url:mock(names),shortCircuit:true}:next(spec,ctx);
}});
const {assertHostiaInspectionAssignments,readHostiaAssignedObservation}=await import("../src/lib/agi-read-tool-runtime.ts");
test("fixed read scope checks actual assignment every time without certification writes",async()=>{
  process.env.NEXT_PUBLIC_SUPABASE_URL="https://yvuibbcuntqpyqiuqggd.supabase.co";
  await assertHostiaInspectionAssignments();assert.equal(calls.length,2);
  assert.deepEqual(calls.map(x=>x.filters.tool_key),["supabase","github"]);
  calls.length=0;
  const github=await readHostiaAssignedObservation("github");
  assert.deepEqual(calls[1],{op:"get_repo",input:{repository:"HockerAGI/hocker.one"}});
  assert.equal(github.summary.repo_found,true);assert.equal(github.summary.unused,undefined);
  const sb=await readHostiaAssignedObservation("supabase");
  assert.equal(sb.summary.actions_guarded,true);assert.match(sb.source_url,/\/rest\/v1\/agi_agents$/);
  calls.length=0;assigned=false;
  await assert.rejects(readHostiaAssignedObservation("github"),/AGI_TOOL_NOT_ASSIGNED/);assert.equal(calls.length,1);
  assigned=true;permission="admin_guarded";await assert.rejects(readHostiaAssignedObservation("github"),/AGI_TOOL_ASSIGNMENT_NOT_READABLE/);
  permission="read_guarded";ready=false;await assert.rejects(readHostiaAssignedObservation("github"),/AGI_TOOL_ASSIGNMENT_NOT_EXECUTOR_READY/);
  ready=true;repo="other/repo";await assert.rejects(readHostiaAssignedObservation("github"),/AGI_GITHUB_READ_PROBE_MISMATCH/);
  guarded=false;await assert.rejects(readHostiaAssignedObservation("supabase"),/AGI_SUPABASE_READ_PROBE_FAILED/);
  await assert.rejects(readHostiaAssignedObservation("vercel"),/AGI_TOOL_READ_PROBE_NOT_SUPPORTED/);
  effectiveUrl="https://other.test";calls.length=0;await assert.rejects(readHostiaAssignedObservation("supabase"),/AGI_SUPABASE_READ_PROBE_FAILED/);assert.equal(calls.length,0);
  await assert.rejects(assertHostiaInspectionAssignments(),/AGI_SUPABASE_READ_PROBE_FAILED/);
  effectiveUrl="https://yvuibbcuntqpyqiuqggd.supabase.co/other";await assert.rejects(readHostiaAssignedObservation("github"),/AGI_SUPABASE_READ_PROBE_FAILED/);
});
