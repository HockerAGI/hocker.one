import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("unified AGI session store is deny-by-default and service_role is least-privilege", async () => {
  const base = await read("supabase/migrations/20260816215830_unified_agi_sessions.sql");
  const deny = await read("supabase/migrations/20260816215914_unified_agi_session_explicit_deny_policies.sql");
  const hardening = await read("supabase/migrations/20260816220145_unified_agi_sessions_service_role_least_privilege.sql");

  assert.match(base, /alter table public\.agi_sessions enable row level security/i);
  assert.match(base, /alter table public\.agi_messages enable row level security/i);
  assert.match(base, /revoke all on function public\.ensure_agi_session/i);
  assert.match(base, /revoke all on function public\.append_agi_message/i);
  assert.match(base, /revoke all on function public\.sync_agi_turn_to_legacy_nova/i);

  assert.match(deny, /agi_sessions_deny_direct_access/i);
  assert.match(deny, /agi_messages_deny_direct_access/i);
  assert.match(deny, /using \(false\)/i);
  assert.match(deny, /with check \(false\)/i);

  for (const table of ["agi_sessions", "agi_messages"]) {
    assert.match(hardening, new RegExp(`revoke all on table public\\.${table} from service_role`, "i"));
    assert.match(hardening, new RegExp(`grant select, insert, update, delete on table public\\.${table} to service_role`, "i"));
  }

  assert.doesNotMatch(hardening, /grant\s+all/i);
  assert.doesNotMatch(hardening, /\btruncate\b[^\n]*to\s+service_role/i);
  assert.doesNotMatch(hardening, /\breferences\b[^\n]*to\s+service_role/i);
  assert.doesNotMatch(hardening, /\btrigger\b[^\n]*to\s+service_role/i);
});

// Dynamic tests call the real TypeScript store with a query-shaped transport.
// No production rows, credentials, provider calls or shared-memory writes.
import { registerHooks } from "node:module";

const transportKey = Symbol.for("hocker.syntia.session.security.test");
const preferenceUrl = new URL("../src/lib/nova-private-continuity.ts", import.meta.url).href;
async function loadExactStore() {
  const hooks = registerHooks({resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/supabase-admin") return {url: "data:text/javascript,export const createAdminSupabase=()=>globalThis[Symbol.for('hocker.syntia.session.security.test')];", shortCircuit: true};
    if (specifier === "@/lib/nova-private-continuity") return {url: preferenceUrl, shortCircuit: true};
    return nextResolve(specifier, context);
  }});
  try {
    return await import(new URL("../src/lib/agi-session-store.ts", import.meta.url).href);
  } finally {
    hooks.deregister();
  }
}

const sid = "00000000-0000-4000-8000-000000000001";
const priorSid = "00000000-0000-4000-8000-000000000002";
const priorId = "00000000-0000-4000-8000-000000000003";
const uid = "00000000-0000-4000-8000-000000000004";
const project_id = "hocker-one";
const scope = {session_id:sid, project_id, agi_id:"nova", user_id:uid};
function session(id=sid, patch={}) {
  return {id, thread_id:id, project_id, agi_id:"nova", user_id:uid, tenant_id:null,
    channel:"hocker-one", surface:"nova-chat", status:"active", consent_state:"authorized",
    retention_policy:"durable", summary:"PRIVATE SESSION SUMMARY", meta:{}, updated_at:"2026-12-29T00:00:00Z", ...patch};
}
function message(id=priorId, session_id=priorSid, patch={}) {
  return {id,session_id,project_id,agi_id:"nova",role:"user",content:"Prefiero respuestas breves.",created_at:"2026-12-29T00:00:00Z",meta:{},...patch};
}
function fixture(sessions=[session()], messages=[message("00000000-0000-4000-8000-000000000005",sid)]) {
  const state={agi_sessions:sessions,agi_messages:messages,project_members:[{project_id,user_id:uid,role:"owner"}], afterRead:null, calls:[]};
  const client={from(table) {
    const filters=[];
    let limit=Infinity, columns="", single=false;
    const q={
      select(c) { columns=c; return q; },
      eq(k,v) { filters.push(x=>value(x,k)===v); return q; },
      neq(k,v) { filters.push(x=>value(x,k)!==v); return q; },
      is(k,v) { filters.push(x=>value(x,k)===v); return q; },
      in(k,v) { filters.push(x=>v.includes(value(x,k))); return q; },
      order() { return q; },
      limit(n) { limit=n; return q; },
      maybeSingle() { single=true; return q; },
      then(ok,bad) { return Promise.resolve().then(() => {
        state.calls.push({table,columns});
        let rows=state[table];
        if (table==="agi_messages" && columns.includes("source:agi_sessions!inner")) {
          rows=rows.flatMap(row=>{
            const source=state.agi_sessions.find(s=>s.id===row.session_id);
            return source ? [{...row,source}] : [];
          });
        }
        rows=structuredClone(rows.filter(row=>filters.every(f=>f(row))).slice(0,limit));
        const result=single ? {data:rows[0]??null,error:rows.length>1?{message:"ambiguous"}:null} : {data:rows,error:null};
        state.afterRead?.({table,columns,rows});
        return result;
      }).then(ok,bad); },
    };
    const value=(row,key)=>key.split(".").reduce((obj,k)=>obj?.[k],row);
    return q;
  }};
  globalThis[transportKey]=client;
  return state;
}

test("private context refuses revoked or unbound ownership and missing membership before returning raw conversation",async()=>{
  const {loadAgiConversationContext:load}=await loadExactStore();
  for(const patch of [{user_id:null},{consent_state:"revoked"},{status:"archived"},{retention_policy:"ephemeral"},{tenant_id:"unverified-tenant"}]) {
    fixture([session(sid,patch)]);
    await assert.rejects(load(scope),/AGI_PRIVATE_SESSION_ACCESS/);
  }
  fixture();
  await assert.rejects(load({...scope,user_id:null}),/AGI_PRIVATE_SESSION_ACCESS/);
  const state=fixture();
  state.project_members=[];
  await assert.rejects(load(scope),/AGI_PRIVATE_SESSION_ACCESS/);
});

test("private context isolates malformed message scope and rechecks revocation at return boundary",async()=>{
  const {loadAgiConversationContext:load}=await loadExactStore();
  const good=message("00000000-0000-4000-8000-000000000006",sid);
  fixture([session()],[good,message("bad-project",sid,{project_id:"other"}),message("bad-agent",sid,{agi_id:"other"})]);
  const result=await load(scope);
  assert.equal(result.recent_messages.length,1);
  assert.equal(result.recent_messages[0].id,good.id);
  assert.equal(result.summary,"PRIVATE SESSION SUMMARY");
  for(const revoke of [state=>state.agi_sessions[0].consent_state="revoked",state=>state.project_members=[]]) {
    const state=fixture();
    state.afterRead=({table})=>{if(table==="agi_messages") revoke(state);};
    await assert.rejects(load(scope),/AGI_PRIVATE_SESSION_ACCESS/);
  }
});

test("explicit prior preference fails closed if destination, source, or membership changes during lookup",async()=>{
  const {readPriorNovaPrivatePreference:read}=await loadExactStore();
  const makeFixture=()=>fixture([session(),session(priorSid,{meta:{nova_private_preference_refs_v1:{style:priorId}}})],[message()]);
  const input={...scope,kind:"style"};
  makeFixture();
  assert.equal((await read(input)).sourceId,priorId);
  const initial=makeFixture();
  initial.project_members=[];
  assert.equal((await read(input)).status,"unverified");
  for(const revoke of [
    state=>state.agi_sessions[0].consent_state="revoked",
    state=>state.agi_sessions[1].consent_state="revoked",
    state=>state.project_members=[],
    state=>state.agi_sessions[1].meta={},
  ]) {
    const state=makeFixture();
    state.afterRead=({table})=>{if(table==="agi_messages") revoke(state);};
    const result=await read(input);
    assert.equal(result.status,"unverified");
    assert.equal(result.sourceId,null);
  }
});

test("explicit prior recall reply remains visible to the user but is not reintroduced in ordinary inference",async()=>{
  const {loadAgiConversationContext:load}=await loadExactStore();
  const direct=message("direct",sid);
  const echo=message("echo",sid,{role:"assistant",content:"A PRIVATE PRIOR RECALL",meta:{private_preference_scope:"explicit_request_only"}});
  fixture([session()],[direct,echo]);
  assert.deepEqual((await load(scope)).recent_messages.map(x=>x.id),["direct"]);
  assert.equal((await load({...scope,include_prior_recall_replies:true})).recent_messages.length,2);
});

test("private denial stops both dedicated fallback paths and must precede inference",async()=>{
  const [chat,stream,runtime]=await Promise.all([read("src/app/api/nova/chat/route.ts"),read("src/app/api/nova/chat/stream/route.ts"),read("src/lib/unified-nova-chat-runtime.ts")]);
  for(const source of [chat,stream]) {
    assert.match(source,/instanceof AgiPrivateSessionAccessError/);
    const check=source.lastIndexOf("await assertAgiPrivateThreadAccess(");
    assert.ok(check>0 && check<source.lastIndexOf("await fetch("));
  }
  assert.ok(runtime.indexOf("await assertContextStillEligible();")<runtime.indexOf("const first = await completeAgi"));
  assert.match(runtime,/await assertContextStillEligible\(\);\s*finalCompletion = await completeAgi/);
});
