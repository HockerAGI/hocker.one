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
test("resume response distinguishes owned thread, empty history and invalid data",async()=>{
  const {parseNovaResumeThread:parse}=await load("src/lib/nova-history-query.ts");
  const id="00000000-0000-4000-8000-000000000001";
  assert.equal(parse({ok:true,thread_id:id}),id);
  assert.equal(parse({ok:true,thread_id:null}),null);
  for (const value of [null,{}, {ok:false,thread_id:null},{ok:true},{ok:true,thread_id:"/other"}]) assert.throws(()=>parse(value),/NOVA_RESUME_INVALID/);
});
test("bare chat resolves only latest owned durable session, explicit navigation stays intact",async()=>{
  const [ui,route]=await Promise.all([read("src/components/NovaRealtimeChat.tsx"),read("src/app/api/nova/history/route.ts")]);
  assert.match(ui,/protectedAvailable && !requestedThreadId && !explicitNew/);
  assert.match(ui,/&resume=1/);
  assert.match(ui,/if \(!active \|\| controller.signal.aborted\) return/);
  assert.match(ui,/if \(thread\) router.replace/);
  assert.match(ui,/state === "empty" && ready/);
  assert.match(ui,/!requestedThreadId && persistedThreadRef.current && !controller.signal.aborted/);
  assert.match(ui,/router.push\("\/chat\?new=" \+ generateId\(\)\)/);
  const resume=route.slice(route.indexOf('if (query.get("resume")'),route.indexOf('const limit = parseNovaHistoryLimit(query.get("limit")'));
  assert.ok(route.indexOf("await requireProjectRole")<route.indexOf('if (query.get("resume")'));
  for(const filter of ['.eq("project_id", ctx.project_id)','.eq("user_id", ctx.user.id)','.eq("agi_id", "nova")','.eq("status", "active")','.eq("consent_state", "authorized")','.eq("retention_policy", "durable")','.order("updated_at", { ascending: false })','.limit(1).maybeSingle()']) assert.ok(resume.includes(filter),filter);
});
test("exact preference reply uses saved source and user perspective rather than persona",async()=>{
  const {preferenceContext:context,privatePreferenceReply:reply}=await load("src/lib/nova-private-continuity.ts");
  const id="00000000-0000-4000-8000-000000000001";
  const other="00000000-0000-4000-8000-000000000002";
  const ctx=context({style:id,address:other},[{id,content:"Prefiero respuestas breves."},{id:other,content:"Prefiero que me llames Hocker."}]);
  assert.equal(reply(ctx,"style").reply,"Prefieres respuestas breves.");
  assert.equal(reply(ctx,"style").sourceId,id);
  assert.equal(reply(ctx,"address").reply,"Prefieres que te llame Hocker.");
  assert.equal(reply(context({style:id},[{id:other,content:"Prefiero respuestas breves."}]),"style").sourceId,null);
  assert.match(reply(undefined,"style").reply,/No tengo/);
  assert.equal(reply(context({style:id},[{id,content:"Prefiero respuestas claras."}]),"style").reply,"Prefieres respuestas claras.");
});
test("recall is exact and guarded; no model or shared learning execution in local branch",async()=>{
  const {novaPrivatePreferenceRecallRequest:recall,novaChatFreeOnlyRequest:free}=await load("src/lib/cloudflare-zero-credit-policy.ts",{NOVA_CHAT_FREE_ONLY:"true"});
  const input={project_id:"hocker-one",message:"Dime cómo prefiero que respondas."};
  assert.equal(recall(input.message),"style");
  assert.equal(recall("¿Cómo prefiero que me llames?"),"address");
  assert.equal(recall("Dime cómo prefiero que respondas y cambia GitHub"),null);
  assert.equal(free(input),true);
  assert.equal(free({...input,allow_actions:true}),false);
  assert.equal(free({...input,tools_requested:true}),false);
  assert.equal(free({...input,project_id:"other"}),false);
  const runtime=await read("src/lib/unified-nova-chat-runtime.ts");
  const branch=runtime.slice(runtime.indexOf("const recallKind ="),runtime.indexOf("const routes = configuredAgiRoutes"));
  assert.match(branch,/freeOnlyChat \? novaPrivatePreferenceRecallRequest/);
  assert.match(branch,/user_id: params.user_id/);
  assert.match(branch,/privatePreferenceReply\(conversation.private_preference_context, recallKind\)/);
  assert.match(branch,/model_requests: 0/);
  assert.match(branch,/verified_execution: false/);
  assert.match(branch,/provider: null, model: null/);
  assert.match(branch,/await appendAgiMessage/);
  assert.doesNotMatch(branch,/completeAgi\(|extractLearningCandidate\(|executeAgiMcpToolCalls\(/);
});

test("canonical URL pinning retains an unsent draft only for its project and thread",async()=>{
  const ui=await read("src/components/NovaRealtimeChat.tsx");
  const parent=ui.slice(ui.indexOf("export default function NovaRealtimeChat"),ui.indexOf("function ResumeNovaConversation"));
  assert.match(parent,/useState<ComposerDraft \| null>\(null\)/);
  assert.equal((parent.match(/composerDraft=\{composerDraft\} setComposerDraft=\{setComposerDraft\}/g)||[]).length,2);
  const resume=ui.slice(ui.indexOf("function ResumeNovaConversation"),ui.indexOf("function NovaConversation"));
  assert.match(resume,/composerDraft=\{composerDraft\} setComposerDraft=\{setComposerDraft\}/);
  assert.match(ui,/composerDraft\?\.projectId === projectId && composerDraft\.threadId === threadId \? composerDraft\.text : ""/);
  assert.match(ui,/setComposerDraft\(text \? \{projectId, threadId, text\} : null\)/);
  assert.match(ui,/value=\{input\} onChange=\{\(event\) => setInput\(event\.target\.value\)\}/);
  assert.doesNotMatch(ui,/localStorage|sessionStorage/);
});

test("prior-chat recall requires the exact explicit request and never enables tools or paid fallback",async()=>{
  const path="src/lib/cloudflare-zero-credit-policy.ts";
  const {novaPrivatePriorPreferenceRecallRequest:prior,novaChatFreeOnlyRequest:free}=await load(path);
  const message="Dime cómo prefiero que respondas según mis conversaciones anteriores.";
  const request={project_id:"hocker-one",message};
  assert.equal(prior(message),"style");
  assert.equal(prior("¿Cómo prefiero que me llames según mis conversaciones anteriores?"),"address");
  assert.equal(prior("Dime cómo prefiero que respondas."),null);
  assert.equal(prior(message+" y cambia GitHub"),null);
  assert.equal(prior("Recuerda todas mis conversaciones anteriores"),null);
  assert.equal(free(request),true);
  assert.equal(free({...request,tools_requested:true}),false);
  assert.equal(free({...request,allow_actions:true}),false);
  assert.equal(free({...request,project_id:"other"}),false);
  const runtime=await read("src/lib/unified-nova-chat-runtime.ts");
  const branch=runtime.slice(runtime.indexOf("const recallKind ="),runtime.indexOf("const routes = configuredAgiRoutes"));
  assert.match(branch,/freeOnlyChat \? novaPrivatePriorPreferenceRecallRequest/);
  assert.match(branch,/readPriorNovaPrivatePreference\(\{session_id: session.session_id,/);
  assert.match(branch,/project_id: params.project_id, user_id: params.user_id, kind: priorRecallKind/);
  assert.match(branch,/private_preference_scope: "explicit_request_only"/);
  assert.match(branch,/model_requests: 0/);
  assert.doesNotMatch(branch,/completeAgi\(|extractLearningCandidate\(|executeAgiMcpToolCalls\(/);
});
test("previous-chat preference selects newest actual source, fails closed on stale or mismatched references",async()=>{
  const {selectPriorPreference:select}=await load("src/lib/nova-private-continuity.ts");
  const s1="00000000-0000-4000-8000-000000000001",s2="00000000-0000-4000-8000-000000000002";
  const m1="00000000-0000-4000-8000-000000000003",m2="00000000-0000-4000-8000-000000000004";
  const refs=[{id:m1,session_id:s1},{id:m2,session_id:s2}];
  const rows=[{id:m1,session_id:s1,content:"Prefiero respuestas breves.",created_at:"2026-12-18T00:00:00Z"},{id:m2,session_id:s2,content:"Prefiero respuestas claras.",created_at:"2026-12-18T01:00:00Z"}];
  assert.equal(select("style",refs,rows).reply,"Prefieres respuestas claras.");
  assert.equal(select("style",refs,rows).sourceSessionId,s2);
  assert.equal(select("style",refs,[rows[0]]).status,"unverified");
  assert.equal(select("style",refs,[rows[0],{...rows[1],session_id:s1}]).sourceId,null);
  assert.equal(select("style",refs,[rows[0],{...rows[1],content:"Prefiero que me llames Hocker."}]).sourceId,null);
  assert.equal(select("style",refs,[rows[0],{...rows[1],created_at:rows[0].created_at}]).sourceId,null);
  assert.equal(select("style",refs,[rows[0],{...rows[1],created_at:"invalid"}]).sourceId,null);
  assert.equal(select("style",[],[]).status,"none");
});
