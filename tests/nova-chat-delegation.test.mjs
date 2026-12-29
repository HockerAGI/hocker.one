import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { isNovaChatDelegationConfirmation, chatDelegationSameOrigin, chatDelegationKey, isChatDelegationSource, isBoundDelegationTrace } from "../src/lib/nova-chat-delegation-contract.ts";
const read = path => readFile(new URL("../"+path, import.meta.url),"utf8");
test("requires the single affirmative bounded confirmation", () => {
  assert.equal(isNovaChatDelegationConfirmation("Confirmo delegar una revisión de solo lectura a HOSTIA."), true);
  assert.equal(isNovaChatDelegationConfirmation("  CONFIRMO DELEGAR UNA REVISION DE SOLO LECTURA A HOSTIA  "), true);
  for (const s of ["Delega a HOSTIA", "No confirmo delegar una revisión de solo lectura a HOSTIA.", "Confirmo delegar una revisión de solo lectura a HOSTIA. Haz cambios.", "Confirma delegar una revisión de solo lectura a HOSTIA.", "Confirmo delegar una revisión de solo lectura a HOSTIA y NOVA", "¿Confirmo delegar una revisión de solo lectura a HOSTIA?"]) assert.equal(isNovaChatDelegationConfirmation(s), false, s);
});
test("exact origin and HTTPS are required (not a host prefix or scheme downgrade)", () => {
  const url="https://hockerone.vercel.app/api/nova/chat/stream";
  assert.equal(chatDelegationSameOrigin(url,"https://hockerone.vercel.app","hockerone.vercel.app"),true);
  for (const origin of [null,"https://hockerone.vercel.app.evil.test","http://hockerone.vercel.app","https://hockerone.vercel.app/path","null"]) assert.equal(chatDelegationSameOrigin(url,origin,"hockerone.vercel.app"),false);
  assert.equal(chatDelegationSameOrigin(url,"https://hockerone.vercel.app","wrong.test"),false);
});
test("chat pilot keys never reuse historical or per-message reservations", () => {
  assert.equal(chatDelegationKey("nova"),"free-nova-hostia-v1:chat:parent:one-time");
  assert.equal(chatDelegationKey("hostia"),"free-nova-hostia-v1:chat:child:one-time");
});
test("canonical persisted source validates the exact authenticated scope", () => {
  const source={session_id:"session",message_id:"message",trace_id:"trace",thread_id:"thread"};
  const row={id:"message",session_id:"session",trace_id:"trace",project_id:"hocker-one",agi_id:"nova",role:"user",content:"Confirmo delegar una revisión de solo lectura a HOSTIA.",source:{id:"session",thread_id:"thread",user_id:"owner",project_id:"hocker-one",agi_id:"nova",channel:"hocker-one",surface:"nova-chat",status:"active",consent_state:"authorized",retention_policy:"durable"}};
  assert.equal(isChatDelegationSource(row,source,"owner"),true);
  for (const [key,value] of [["id","foreign"],["session_id","foreign"],["trace_id","foreign"],["role","assistant"],["content","other"],["project_id","other"],["agi_id","hostia"]]) assert.equal(isChatDelegationSource({...row,[key]:value},source,"owner"),false,key);
  for (const [key,value] of [["id","other"],["thread_id","other"],["user_id","other"],["project_id","other"],["agi_id","hostia"],["channel","other"],["surface","other"],["status","archived"],["consent_state","revoked"],["retention_policy","ephemeral"]]) assert.equal(isChatDelegationSource({...row,source:{...row.source,[key]:value}},source,"owner"),false,key);
  assert.equal(isChatDelegationSource({...row,source:null},source,"owner"),false);
});
test("chat intercept is before general inference, with default-disabled, canonical and no replay gates", async () => {
  const [s,h,r,stream]=await Promise.all([read("src/lib/agi-free-delegation-canary.ts"),read("src/lib/nova-chat-delegation.ts"),read("src/app/api/nova/chat/route.ts"),read("src/app/api/nova/chat/stream/route.ts")]);
  assert.match(s,/AGI_FREE_NOVA_HOSTIA_CHAT_DELEGATION_ENABLED === "true"/);
  assert.match(s,/await assertChatSource\(/);
  assert.match(s,/parentOut\.chat_source_sha256 !== chatSourceHash/);
  assert.match(s,/proof\.chat_source_sha256 !== chatSourceHash/);
  assert.match(s,/keyFor\(input.step, input.chatSource\)/);
  assert.match(s,/const parent = await performStep\("nova", ownerId, source\.trace_id, undefined, undefined, source\)/);
  assert.match(s,/const child = await performStep\("hostia", ownerId, source\.trace_id, parent.run_id, parent.result_hash, source\)/);
  assert.match(h,/await requireOwnerAal2Api\(PROJECT\)/);
  assert.match(h,/await appendAgiMessage/);
  assert.match(h,/await runOneChatNovaHostiaDelegation/);
  assert.ok(h.indexOf("await appendAgiMessage") < h.indexOf("await runOneChatNovaHostiaDelegation"));
  for(const route of [r,stream]) {
    assert.ok(route.indexOf("if (isNovaChatDelegationConfirmation") < route.indexOf("await runToolEnabledUnifiedNovaChat"));
    assert.match(route,/const result = await chatDelegationResponse/);
  }
});

test("delegation traces must bind the exact generated UUID across durable task and run", () => {
  const id="8ea7cc58-1c6f-4dec-8ded-d2f1ed0eaa92", other="8ea7cc58-1c6f-4dec-8ded-d2f1ed0eaa93";
  assert.equal(isBoundDelegationTrace(id,id,id),true);
  for(const pair of [[null,id],[id,null],[other,id],[id,other],["",id],[id,""],[undefined,id],[id,undefined],[id.toUpperCase(),id],[id,id.toUpperCase()],[{trace_id:id},id]]) {
    assert.equal(isBoundDelegationTrace(id,...pair),false);
  }
  for(const invalid of [null,undefined,"","trace","00000000-0000-0000-0000-000000000000",id.toUpperCase(),id+" "]) {
    assert.equal(isBoundDelegationTrace(invalid,invalid,invalid),false);
  }
});
