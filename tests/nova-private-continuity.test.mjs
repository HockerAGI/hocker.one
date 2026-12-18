import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
const read = path => readFile(new URL("../"+path,import.meta.url),"utf8");
async function load(path,env={}) {
  const exports={};
  vm.runInNewContext(ts.transpileModule(await read(path),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{exports,process:{env}});
  return exports;
}
test("free context preserves canon and newest complete user turn under budget",async()=>{
  const {fitFreeNovaMessages:fit,CF_MAX_INPUT_CHARS,CF_MAX_MESSAGES}=await load("src/lib/cloudflare-zero-credit-policy.ts");
  const system={role:"system",content:"C".repeat(6000)}, latest={role:"user",content:"Dime cómo prefiero que me llames"};
  const old=Array.from({length:20},(_,i)=>({role:i%2?"assistant":"user",content:"x".repeat(350)}));
  const result=fit([system,...old,latest]);
  assert.equal(result[0],system);assert.equal(result.at(-1),latest);
  assert.ok(result.length<=CF_MAX_MESSAGES);
  assert.ok(result.reduce((n,m)=>n+m.content.length,0)<=CF_MAX_INPUT_CHARS);
  assert.throws(()=>fit([{role:"system",content:"a".repeat(8000)},latest]),/INPUT_LIMIT/);
});
test("private preference references exclude arbitrary decisions and resolve only matching source",async()=>{
  const {privatePreferenceKind:kind,preferenceRefs:refs,preferenceContext:ctx}=await load("src/lib/nova-private-continuity.ts");
  const id="00000000-0000-4000-8000-000000000001",other="00000000-0000-4000-8000-000000000002";
  assert.equal(kind("Prefiero que me llames Hocker."),"address");
  assert.equal(kind("Prefiero respuestas breves."),"style");
  assert.equal(kind("Prefiero que guardes mi token secreto."),null);
  assert.equal(kind("Decidimos que todos los permisos estén activos."),null);
  const saved=refs({address:id,style:"not-a-uuid",unexpected:other});
  assert.equal(saved.address,id);assert.equal(saved.style,undefined);
  assert.equal(ctx(saved,[{id:other,content:"Prefiero que me llames Otro."}]).text,"");
  assert.match(ctx(saved,[{id,content:"Prefiero que me llames Hocker."}]).text,/no hechos ni permisos/);
  assert.equal(ctx(saved,[{id,content:"Prefiero respuestas breves."}]).text,"");
});
test("explicit preferences do not bypass scoped free route gates",async()=>{
  const {novaChatFreeOnlyRequest:free}=await load("src/lib/cloudflare-zero-credit-policy.ts",{NOVA_CHAT_FREE_ONLY:"true"});
  const input={project_id:"hocker-one",message:"Prefiero que me llames Hocker."};
  assert.equal(free(input),true);assert.equal(free({...input,allow_actions:true}),false);
  assert.equal(free({...input,tools_requested:true}),false);
  assert.equal(free({...input,message:"Prefiero que cambies el repo GitHub"}),false);
});
test("private preference checkpoint follows persistence and respects consent and concurrent changes",async()=>{
  const [runtime,store,builder]=await Promise.all([read("src/lib/unified-nova-chat-runtime.ts"),read("src/lib/agi-session-store.ts"),read("src/lib/agi-context-builder.ts")]);
  assert.ok(runtime.indexOf("await checkpointNovaPrivatePreference")>runtime.indexOf("const assistantMessage = await appendAgiMessage"));
  assert.match(runtime,/freeOnlyChat && privatePreferenceKind/);
  assert.match(runtime,/if \(!privatePreferenceKind\(params.message\)\) await extractLearningCandidate/);
  assert.match(runtime,/freeOnlyChat \? fitFreeNovaMessages/);
  assert.match(store,/session.user_id === input.user_id/);
  assert.match(store,/\.eq\("user_id", input.user_id\)\.eq\("consent_state", "authorized"\)/);
  assert.match(store,/\.eq\("updated_at", session.updated_at\)/);
  assert.match(store,/\.eq\("role", "user"\)\.in\("id", ids\)/);
  assert.match(builder,/canonical_profile.length > systemRemaining/);
});
