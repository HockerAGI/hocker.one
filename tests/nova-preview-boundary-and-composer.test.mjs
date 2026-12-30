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
