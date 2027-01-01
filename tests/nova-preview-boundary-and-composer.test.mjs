import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const read=p=>readFile(new URL("../"+p,import.meta.url),"utf8");
test("preview never starts protected NOVA persistence or inference",async()=>{
 const [env,chat,stream,history,page]=await Promise.all(["src/lib/nova-environment.ts","src/app/api/nova/chat/route.ts","src/app/api/nova/chat/stream/route.ts","src/app/api/nova/history/route.ts","src/app/chat/page.tsx"].map(read));
 assert.match(env,/VERCEL_ENV === "preview"/);
 for(const route of [chat,stream,history]) {assert.match(route,/requireProjectRole/);assert.match(route,/!novaProtectedAvailability\(\).available/);}
 for(const route of [chat,stream]) assert.ok(route.indexOf("if (!novaProtectedAvailability().available)")<route.indexOf("const queueLock = await getAgiQueueLock"));
 assert.match(page,/protectedAvailable=\{availability.available\}/);
});
test("chat status and errors remain distinct; preview has no protected polling",async()=>{
 const [chat,lazy,render]=await Promise.all(["src/components/NovaRealtimeChat.tsx","src/components/NovaRealtimeChatLazy.tsx","src/components/NovaMessageContent.tsx"].map(read));
 assert.match(chat,/setRuntimeError\(nextError\)/);
 assert.match(chat,/if \(!protectedAvailable\) \{/);
 assert.match(chat,/protectedAvailable \? window.setInterval/);
 assert.match(chat,/\!protectedAvailable \|\| abortRef.current/);
 assert.match(chat,/allow_actions: false/);
 assert.match(chat,/Se detuvo la recepción/);
 assert.match(chat,/disabled=\{sending\} onClick=\{\(\) => router.push\("\/chat\?new=" \+ generateId\(\)\)\}/);
 assert.match(lazy,/toolbar=\{protectedAvailable \?/);
 assert.doesNotMatch(render,/dangerouslySetInnerHTML|eval\(/);
});

test("final-only NOVA SSE requires one complete final payload followed by successful done",async()=>{
 const {stripTypeScriptTypes}=await import("node:module");
 const asModule=source=>"data:text/javascript;base64,"+Buffer.from(stripTypeScriptTypes(source)).toString("base64");
 const types=asModule(await read("src/components/nova-chat-types.ts"));
 const helpers=await read("src/components/nova-chat-helpers.ts");
 const {createNovaFinalStream}=await import(asModule(helpers.replace('"./nova-chat-types"',JSON.stringify(types))));
 const block=(name,data)=>`event: ${name}\ndata: ${JSON.stringify(data)}`;
 const final=block("message",{ok:true,type:"final",content:"Respuesta",actions:[],meta:{persisted:{assistant_message_id:"id"}}});
 const done=block("done",{ok:true});
 const stream=createNovaFinalStream();
 stream.consume(block("meta",{ok:true,queue_lock:{locked:true}}));
 stream.consume(final);
 stream.consume(done);
 assert.equal(stream.finish().content,"Respuesta");
 assert.equal(stream.finish().meta.persisted.assistant_message_id,"id");
 assert.throws(()=>stream.finish(true),/Consulta Historial antes de repetir/);
 for(const blocks of [[final],[done],["data: raw"],[block("message",null)],[block("message",{ok:true,type:"delta",content:"partial"}),done],[final,final,done],[done,final],[final,done,final],[block("message",{ok:true,type:"final",content:"   "}),done]]) {
  const invalid=createNovaFinalStream();
  for(const item of blocks) invalid.consume(item);
  assert.throws(()=>invalid.finish(),/Consulta Historial antes de repetir/);
 }
 const denied=createNovaFinalStream();
 denied.consume(block("error",{ok:false,error:"No se pudo verificar el acceso a esta conversación.",reconciliation_required:true,retry_automatically:false}));
 denied.consume(block("done",{ok:false}));
 assert.throws(()=>denied.finish(),/No se pudo verificar el acceso.*Consulta Historial antes de repetir/);
});
test("NOVA UI never renders partial stream content as a completed turn, and dedicated SSE failures require reconciliation",async()=>{
 const [ui,route]=await Promise.all([read("src/components/NovaRealtimeChat.tsx"),read("src/app/api/nova/chat/stream/route.ts")]);
 const send=ui.slice(ui.indexOf("const sendStream ="),ui.indexOf("const sendSingleResponse ="));
 assert.match(send,/const outcome = stream.finish\(Boolean\(buffer.trim\(\)\)\)/);
 assert.ok(send.indexOf("const outcome = stream.finish(Boolean(buffer.trim()))")<send.indexOf("appendNovaText(novaMessageId, outcome.content)"));
 assert.doesNotMatch(send,/appendNovaText\(novaMessageId, payloadText\)/);
 assert.doesNotMatch(send,/if \(buffer.trim\(\)\) processBlock\(buffer\)/);
 const fallback=route.slice(route.indexOf("const fallbackScope ="));
 assert.match(fallback,/dedicatedRequestStarted = true;\s*const upstream = await fetch/);
 assert.match(fallback,/reconciliation_required: true/);
 assert.match(fallback,/retry_automatically: false/);
 assert.match(fallback,/dedicatedRequestStarted/);
});

async function mockNovaPost(route, scenario = {}) {
 const {stripTypeScriptTypes}=await import("node:module");
 const no=()=>false;
 const empty=()=>({});
 const state={primary:0,upstream:0,imports:0,bindings:[]};
 const canonical={session_id:"canonical-session",user_message_id:"canonical-user",assistant_message_id:"canonical-assistant"};
 class NovaPrimaryUnavailableBeforeInferenceError extends Error {
  constructor(sessionId) {super("AGI_INFERENCE_NOT_CONFIGURED");this.sessionId=sessionId;}
 }
 class AgiPrivateSessionAccessError extends Error {status=403;}
 const chain=new Proxy(()=>chain,{get(_,name){return name==="safeParse"?data=>({success:true,data}):chain;}});
 const mocks={
  z:chain,NextResponse:Response,randomUUID:()=>"trace-or-thread",
  process:{env:{NOVA_AGI_URL:"https://mock.invalid",NOVA_ORCHESTRATOR_KEY:"test-key"}},
  cloudflareZeroCreditMode:()=>Boolean(scenario.freeOnly),
  novaProtectedAvailability:()=>({available:true}),NOVA_PROTECTED_UNAVAILABLE:"unavailable",
  requireProjectRole:async()=>({project_id:"project",user:{id:"owner",email:null}}),
  getAgiQueueLock:async()=>({}),buildNovaProductionGateContext:empty,
  isNovaChatDelegationConfirmation:no,isNovaChatInspectionConfirmation:no,isNovaChatInspectionRecoveryConfirmation:no,
  isNovaChatInfrastructureConfirmation:no,isNovaChatHealthConfirmation:no,
  chatDelegationResponse:async()=>{throw new Error("Unexpected delegation");},
  buildNovaChatActionDraftPreview:()=>null,materializeNovaApplicationDeliveryFromChat:async()=>null,
  materializeNovaMcpActionsFromUpstream:async()=>({actions:[],rejected:[]}),
  buildNovaCapabilitiesReply:empty,buildNovaChatCapabilitiesContext:empty,buildNovaUpstreamRuntimeContext:empty,
  shouldAnswerCapabilitiesLocally:no,getRuntimeToolCatalog:()=>[],
  log:{error(){}},AgiPrivateSessionAccessError,NovaPrimaryUnavailableBeforeInferenceError,
  decideNovaChatRoutes:()=>({freeOnlyChat:Boolean(scenario.freeOnly)}),
  runToolEnabledUnifiedNovaChat:async()=>{
   state.primary++;
   if(scenario.unknown) throw new Error("Persistence outcome unknown");
   if(scenario.dedicated) throw new NovaPrimaryUnavailableBeforeInferenceError(canonical.session_id);
   return {ok:true,project_id:"project",thread_id:"thread",reply:"primary reply",get meta(){
    if(scenario.finalizationFailure) throw new Error("Finalization failed after persistence");
    return {persisted:canonical};
   }};
  },
  assertAgiPrivateThreadAccess:async(scope)=>{
   state.bindings.push(scope);
   if(scenario.bindingChanged && scope.expected_binding) throw new AgiPrivateSessionAccessError();
   return {session_id:canonical.session_id,session_revision:"revision"};
  },
  persistDedicatedNovaFallbackTurn:async()=>{state.imports++;return canonical;},
  fetch:async()=>{state.upstream++;return Response.json({ok:true,reply:"dedicated reply",meta:{persisted:{assistant_message_id:"forged-upstream-id"}}});},
 };
 const source=stripTypeScriptTypes((await read(route)).replace(/^import[\s\S]*?;\s*\n/gm,"")).replace(/^export (?=(const|async function) )/gm,"");
 const post=Function(...Object.keys(mocks),source+"\nreturn POST;")(...Object.values(mocks));
 const response=await post(new Request("https://mock.invalid/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({project_id:"project",thread_id:"thread",message:"verifica repo",allow_actions:false,tools_requested:[]})}));
 const body=route.includes("/stream/")?(await response.text()).trim().split(/\n\n/).map(block=>({event:block.split("\n")[0].slice(7),data:JSON.parse(block.split("\n")[1].slice(6))})):await response.json();
 const payload=Array.isArray(body)?body.find(item=>item.event==="message"||item.event==="error")?.data:body;
 return {state,canonical,payload,body};
}

for(const route of ["src/app/api/nova/chat/route.ts","src/app/api/nova/chat/stream/route.ts"]) {
 test(route+" returns canonical primary message IDs for thread URL pinning",async()=>{
  const {payload,canonical,state}=await mockNovaPost(route);
  assert.equal(payload.ok,true);
  assert.deepEqual(payload.meta.persisted,canonical);
  assert.equal(state.upstream,0);
 });
 test(route+" imports dedicated reply before exposing only canonical local IDs",async()=>{
  const {payload,canonical,state}=await mockNovaPost(route,{dedicated:true});
  assert.equal(payload.ok,true);
  assert.deepEqual(payload.meta.persisted,canonical);
  assert.equal(state.upstream,1);
  assert.equal(state.imports,1);
  assert.equal(state.bindings[0].expected_binding?.session_id,canonical.session_id);
 });
 test(route+" never retries an unknown primary outcome or a response finalization failure",async()=>{
  for(const scenario of [{unknown:true},{finalizationFailure:true}]) {
   const {payload,state,body}=await mockNovaPost(route,scenario);
   assert.equal(payload.ok,false);
   assert.equal(payload.reconciliation_required,true);
   assert.equal(payload.retry_automatically,false);
   assert.equal(state.upstream,0);
   assert.equal(state.imports,0);
   if(Array.isArray(body)) assert.deepEqual(body.at(-1),{event:"done",data:{ok:false}});
  }
 });
 test(route+" keeps free-only and changed-session fallback gates closed",async()=>{
  for(const scenario of [{dedicated:true,freeOnly:true},{dedicated:true,bindingChanged:true}]) {
   const {payload,state}=await mockNovaPost(route,scenario);
   assert.equal(payload.ok,false);
   assert.equal(state.upstream,0);
   assert.equal(state.imports,0);
  }
 });
}
test("only an unconfigured route after the canonical user anchor signals pre-inference unavailability",async()=>{
 const runtime=await read("src/lib/unified-nova-chat-runtime.ts");
 const anchor=runtime.indexOf("const userMessage = await appendAgiMessage(");
 const unavailable=runtime.indexOf("throw new NovaPrimaryUnavailableBeforeInferenceError(session.session_id)");
 const tools=runtime.indexOf("await buildAgiNativeMcpTools(");
 assert.ok(anchor>=0 && anchor<unavailable && unavailable<tools);
 assert.equal(runtime.match(/throw new NovaPrimaryUnavailableBeforeInferenceError/g)?.length,1);
});
