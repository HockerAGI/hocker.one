import assert from "node:assert/strict";
import test from "node:test";
import { chatDelegationKey, isNovaChatInspectionConfirmation, isNovaChatInspectionRecoveryConfirmation, isChatDelegationSource, isValidRecoveryModelText, isRecoverableInspectionParent } from "../src/lib/nova-chat-delegation-contract.ts";

const consent="Confirmo recuperar la revisión de HOSTIA de GitHub y Supabase en solo lectura.";
const initial="Confirmo que HOSTIA consulte GitHub y Supabase en solo lectura.";
const ref={session_id:"s",thread_id:"t",message_id:"m",trace_id:"tr",kind:"inspection_recovery"};
const row={id:"m",session_id:"s",trace_id:"tr",project_id:"hocker-one",agi_id:"nova",role:"user",content:consent,source:{id:"s",thread_id:"t",user_id:"owner",project_id:"hocker-one",agi_id:"nova",channel:"hocker-one",surface:"nova-chat",status:"active",consent_state:"authorized",retention_policy:"durable"}};
const worker="hocker-one-unified:sfo1:00000000-0000-0000-0000-000000000001";
const task={id:"failed-task",project_id:"hocker-one",agi_id:"nova",created_by:"owner",status:"failed",error:"FREE_DELEGATION_INFERENCE_CONTRACT_REJECTED",result_hash:null,parent_run_id:null,idempotency_key:chatDelegationKey("nova","inspection"),attempt_count:1,max_attempts:1,input:{no_tools:true,free_only:true,chat_source:{kind:"inspection"},chat_source_sha256:"a".repeat(64)},payload:{source:"hocker-one-free-nova-hostia-delegation-v1",no_external_actions:true,no_auto_dispatch:true},output:{},evidence:[{kind:"free_delegation_failure",task_id:"failed-task",run_id:"failed-run",worker_id:worker}]};
const run={id:"failed-run",task_id:"failed-task",project_id:"hocker-one",agi_id:"nova",status:"failed",error:task.error,result_hash:null,provider:"cloudflare-workers-ai",model:"@cf/zai-org/glm-4.7-flash",worker_id:worker,finished_at:"2026-12-19T23:48:30Z",output:{ok:false,verified_execution:false},input:{delegation_role:"nova",parent_run_id:null,input:{no_tools:true,chat_source_sha256:task.input.chat_source_sha256}}};

test("recovery requires fresh, narrow confirmation and a different project-wide one-time key",()=>{
  assert.equal(isNovaChatInspectionRecoveryConfirmation(consent),true);
  assert.equal(isNovaChatInspectionRecoveryConfirmation(initial),false);
  assert.equal(isNovaChatInspectionConfirmation(consent),false);
  for(const bad of [consent+" Cambia los permisos.", "No "+consent, consent.replace("Supabase","Vercel")]) assert.equal(isNovaChatInspectionRecoveryConfirmation(bad),false);
  assert.equal(isChatDelegationSource(row,ref,"owner"),true);
  assert.equal(isChatDelegationSource({...row,content:initial},ref,"owner"),false);
  assert.equal(isChatDelegationSource(row,{...ref,kind:"inspection"},"owner"),false);
  assert.equal(isChatDelegationSource({...row,source:{...row.source,consent_state:"revoked"}},ref,"owner"),false);
  for(const step of ["nova","hostia"]) for(const kind of [undefined,"inspection"]) assert.notEqual(chatDelegationKey(step,"inspection_recovery"),chatDelegationKey(step,kind));
});
test("recovery model text is bounded advisory prose, not an invented magic completion token",()=>{
  for(const s of ["Propuesta de revisión limitada.", "Propuesta. FIN_DELEGACION.", "Propuesta. FIN_DELEGACION","Propuesta con explicación"]) assert.equal(isValidRecoveryModelText(s),true);
  for(const s of ["", "  ", "FIN_DELEGACION", "FIN_DELEGACION.", "x".repeat(4001),null,{}]) assert.equal(isValidRecoveryModelText(s),false);
});
test("only an exact same-owner failed, no-tool, single-parent attempt can be recovered",()=>{
  const check=(tasks=[task],runs=[run],owner="owner")=>isRecoverableInspectionParent(tasks,runs,owner,run.model);
  assert.equal(check(),true);
  for(const patch of [{status:"completed"},{error:"OTHER"},{created_by:"different"},{result_hash:"x"},{attempt_count:2},{input:{...task.input,no_tools:false}},{input:{...task.input,chat_source:{kind:"inspection_recovery"}}},{evidence:[]},{output:{ok:true}}]) assert.equal(check([{...task,...patch}]),false,JSON.stringify(patch));
  for(const patch of [{status:"running"},{error:"OTHER"},{task_id:"other"},{result_hash:"x"},{provider:"paid"},{model:"other"},{worker_id:"other"},{output:{ok:true,verified_execution:true}}]) assert.equal(check([task],[{...run,...patch}]),false);
  assert.equal(check([task,{...task,agi_id:"hostia"}]),false);
  assert.equal(check([task],[run,run]),false);
  assert.equal(check([],[]),false);
  assert.equal(check([task],[run],"another-owner"),false);
});
