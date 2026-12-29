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
  const state={agi_sessions:sessions,agi_messages:messages,project_members:[{project_id,user_id:uid,role:"owner"}], afterRead:null, calls:[], writes:[], afterWrite:null};
  const client={async rpc(name,args) {
    assert.equal(name,"append_agi_message","fallback import must not ensure, create or rebind a session");
    const id="fixture-"+args.p_role;
    state.writes.push({name,args});
    const current=state.agi_sessions.find(s=>s.id===args.p_session_id);
    if(current) current.updated_at="fixture-revision-"+state.writes.length;
    state.afterWrite?.({name,args});
    return {data:[{message_id:id,usage_id:null}],error:null};
  },from(table) {
    const filters=[];
    let limit=Infinity, columns="", single=false, update=null;
    const q={
      select(c) { columns=c; return q; },
      update(patch) { update=patch; return q; },
      eq(k,v) { filters.push(x=>value(x,k)===v); return q; },
      neq(k,v) { filters.push(x=>value(x,k)!==v); return q; },
      is(k,v) { filters.push(x=>value(x,k)===v); return q; },
      in(k,v) { filters.push(x=>v.includes(value(x,k))); return q; },
      order() { return q; },
      limit(n) { limit=n; return q; },
      maybeSingle() { single=true; return q; },
      then(ok,bad) { return Promise.resolve().then(() => {
        state.calls.push({table,columns});
        if(update) {
          state.writes.push({name:"update",table,patch:update});
          state.afterWrite?.({name:"update",table,patch:update});
          return {data:null,error:null};
        }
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

test("dedicated fallback binding cannot follow revoked, rebound, or changed canonical thread",async()=>{
  const {assertAgiPrivateThreadAccess:check}=await loadExactStore();
  const input={thread_id:sid,project_id,user_id:uid};
  const initial=fixture();
  const binding=await check(input);
  assert.deepEqual(binding,{session_id:sid,session_revision:session().updated_at});
  assert.deepEqual(await check({...input,expected_binding:binding}),binding);
  for(const change of [
    state=>{state.agi_sessions=[];},
    state=>{state.project_members=[];},
    state=>{state.agi_sessions[0].consent_state="revoked";},
    state=>{state.agi_sessions[0].tenant_id="other-tenant";},
    state=>{state.agi_sessions[0].updated_at="changed";},
    state=>{state.agi_sessions[0]={...session(priorSid),thread_id:sid};},
    state=>{state.agi_sessions.push({...session(priorSid),thread_id:sid});},
  ]) {
    const state=fixture();
    change(state);
    await assert.rejects(check({...input,expected_binding:binding}),/AGI_PRIVATE_SESSION_ACCESS/);
    assert.equal(state.writes.length,0);
  }
  assert.equal(initial.writes.length,0);
});

test("dedicated fallback import refuses stale or revoked binding before writes and rechecks after each append",async()=>{
  const {assertAgiPrivateThreadAccess:check,persistDedicatedNovaFallbackTurn:persist}=await loadExactStore();
  const input={thread_id:sid,project_id,user_id:uid,user_message:"fixture user",assistant_message:"fixture assistant",
    request_trace_id:"fixture-trace",meta:{dedicated_trace_id:"fixture-dedicated"}};
  let state=fixture();
  const binding=await check(input);
  await assert.rejects(persist(input),/AGI_PRIVATE_SESSION_ACCESS/);
  assert.equal(state.writes.length,0);

  for(const change of [
    state=>state.agi_sessions[0].updated_at="other-revision",
    state=>state.agi_sessions[0].consent_state="revoked",
    state=>state.project_members=[],
    state=>state.agi_sessions[0]={...session(priorSid),thread_id:sid},
  ]) {
    state=fixture();
    change(state);
    await assert.rejects(persist({...input,binding}),/AGI_PRIVATE_SESSION_ACCESS/);
    assert.equal(state.writes.length,0);
  }

  state=fixture();
  state.afterWrite=({args})=>{if(args?.p_role==="user") state.project_members=[];};
  await assert.rejects(persist({...input,binding}),/AGI_PRIVATE_SESSION_ACCESS/);
  assert.deepEqual(state.writes.map(w=>w.args?.p_role),["user"]);

  state=fixture();
  state.afterWrite=({args})=>{if(args?.p_role==="assistant") state.agi_sessions[0].consent_state="revoked";};
  await assert.rejects(persist({...input,binding}),/AGI_PRIVATE_SESSION_ACCESS/);
  assert.deepEqual(state.writes.map(w=>w.args?.p_role),["user","assistant"]);

  state=fixture();
  const result=await persist({...input,binding});
  assert.equal(result.session_id,sid);
  assert.deepEqual(state.writes.map(w=>w.name),["append_agi_message","append_agi_message","update"]);
  assert.deepEqual(state.writes.slice(0,2).map(w=>w.args.p_session_id),[sid,sid]);
  assert.deepEqual(state.writes.slice(0,2).map(w=>w.args.p_message_key),["fixture-trace:user","fixture-trace:assistant"]);
  assert.ok(state.writes.slice(0,2).every(w=>w.args.p_provider===null && w.args.p_model===null));
});

test("private denial stops both dedicated fallback paths and must precede inference",async()=>{
  const [chat,stream,runtime]=await Promise.all([read("src/app/api/nova/chat/route.ts"),read("src/app/api/nova/chat/stream/route.ts"),read("src/lib/unified-nova-chat-runtime.ts")]);
  for(const source of [chat,stream]) {
    assert.match(source,/instanceof AgiPrivateSessionAccessError/);
    const check=source.indexOf("fallbackBinding = await assertAgiPrivateThreadAccess(");
    const fetch=source.lastIndexOf('await fetch(`${baseUrl}/api/v1/chat`');
    const recheck=source.indexOf("expected_binding:fallbackBinding",fetch);
    const persist=source.indexOf("await persistDedicatedNovaFallbackTurn",recheck);
    assert.ok(check>0 && check<fetch && fetch<recheck && recheck<persist);
    assert.match(source.slice(persist),/expected_binding:(sameSession|\{session_id:fallbackBinding\.session_id\})/);
  }
  assert.equal((stream.match(/await fetch\(/g)??[]).length,1);
  assert.doesNotMatch(stream,/api\/v1\/chat\/stream|controller\.enqueue\(chunk\)/);
  assert.match(stream,/user_id: scope\.user_id/);
  assert.match(stream,/request_trace_id: scope\.trace_id/);
  assert.ok(runtime.indexOf("await assertContextStillEligible();")<runtime.indexOf("const first = await completeAgi"));
  assert.match(runtime,/await assertContextStillEligible\(\);\s*finalCompletion = await completeAgi/);
});

test("dedicated JSON fallback refuses non-string replies and reports uncertain remote outcomes without encouraging replay",async()=>{
  const chat=await read("src/app/api/nova/chat/route.ts");
  const fallback=chat.slice(chat.indexOf("const fallbackScope ="));
  assert.match(fallback,/typeof responseJson\.reply !== "string" \|\| !responseJson\.reply\.trim\(\)/);
  assert.match(fallback,/assistant_message: responseJson\.reply,/);
  assert.doesNotMatch(fallback,/String\(responseJson\.reply|Reintenta la solicitud/i);
  const memoryCatch=fallback.slice(fallback.indexOf("} catch (memoryError)"),fallback.indexOf("const sameSession ="));
  assert.match(memoryCatch,/memoryError instanceof AgiPrivateSessionAccessError\) throw memoryError/);
  assert.doesNotMatch(memoryCatch,/memoryError\.message/);
  assert.match(memoryCatch,/Consulta su estado.*no se repetirá automáticamente/);
  assert.match(memoryCatch,/retry_automatically: false/);
  assert.match(memoryCatch,/reconciliation_required: true/);
  const outerCatch=fallback.slice(fallback.lastIndexOf("} catch (error)"));
  assert.match(outerCatch,/AgiPrivateSessionAccessError[\s\S]*retry_automatically:false,reconciliation_required:true/);
});
