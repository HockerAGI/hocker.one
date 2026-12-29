import assert from "node:assert/strict";
import {createHash, generateKeyPairSync, randomUUID, randomBytes, sign, verify} from "node:crypto";
import {spawn, spawnSync} from "node:child_process";
import {readFile} from "node:fs/promises";
import {setTimeout as delay} from "node:timers/promises";

// ONLY the isolated Github-hosted Docker PostgreSQL service. No remote URLs,
// environment credentials, application calls, or real identities.
const container=process.env.PG_CONTAINER;
assert.equal(process.env.GITHUB_ACTIONS,"true","GitHub Actions isolated lab required");
assert.equal(process.env.RUNNER_ENVIRONMENT,"github-hosted","Hosted isolated runner required");
assert.match(container??"",/^[a-f0-9]{12,64}$/);
const image=spawnSync("docker",["inspect","--format","{{.Config.Image}}",container],{encoding:"utf8"});
assert.equal(image.status,0); assert.equal(image.stdout.trim(),"postgres:17.6");
const db="hocker_vertx_validation";
const dir="tests/fixtures/work-session-performance";
const ddl=await readFile(dir+"/vertx-durable-candidate.sql","utf8");
const genericStart=await readFile("supabase/migrations/20260803004413_start_serverless_agi_execution.sql","utf8");
const genericComplete=await readFile("supabase/migrations/20260803003709_atomic_serverless_agi_completion.sql","utf8");
function session(database=db){
  const child=spawn("docker",["exec","-i",container,"psql","-X","-qAt","-v","ON_ERROR_STOP=1","-U","postgres","-d",database],{stdio:["pipe","pipe","pipe"]});
  let out="",err="";
  child.stdout.setEncoding("utf8").on("data",v=>out+=v); child.stderr.setEncoding("utf8").on("data",v=>err+=v);
  const done=new Promise((resolve,reject)=>{
    child.on("error",reject);
    child.on("close",code=>code===0?resolve(out.trim()):reject(new Error("disposable psql exit "+code+": "+err.slice(-1200))));
    // Suppress EPIPE if an intentionally denied statement closes stdin.
    child.stdin.on("error",()=>{});
  });
  done.catch(()=>{});
  return {child,done,out:()=>out};
}
function sql(statement,database=db){const s=session(database);s.child.stdin.end("set statement_timeout='25s'; set timezone='UTC';\n"+statement+"\n");return s.done;}
const quote=s=>"'"+String(s).replaceAll("'","''")+"'";
const j=v=>quote(JSON.stringify(v))+"::jsonb";
const uuid=v=>quote(v)+"::uuid";
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==="object"?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,x])=>[k,canonical(x)])):v;
const sha=s=>createHash("sha256").update(s).digest("hex");
const hash=v=>sha(JSON.stringify(canonical(v)));
const parse=s=>JSON.parse(s);
const proposal="c5a04fea-ea01-54ae-8a4a-21c261f69fc7",predecessor="60e726a3-95d0-522e-8005-a4260d893c0d";
const syntiaTask="5e163aca-bc7f-4a3f-9994-1690abf3f871",syntiaRun="f0532101-9e2f-496a-a554-6072ed7f3e2a";
const owner="00000000-0000-4000-8000-000000000001",sourceUrl="https://sre.google/workbook/monitoring/";
const sourceDigest="516b36c75e8e5c1e2edb608b376a519dd0e98ff1226c1c9861de783ee484a32e";
const predecessorDigest="1fb7d0448aa97999296df24c526172853f9d07ebcd16e9bfc250be2bcc100dfc";
const receiptHash="b963ec42d35b3bae761b46c5ddb847eb0d72cf23a57ff12419cb19aec0746aaf";
const inputHash="07df379cf9c6152891d69bb96471bf8900720a1bfdb2dab78041176b6205d72f";
const resultHash="2ef66a1c0add3cde42e2cbc01833cecf51ed8f9785469736fb921d214077baf5";
const version="vertx-sre-durable-receipt-v1",key=version+":"+proposal+":one-time";
const oldWorker="hocker-one-unified:test:00000000-0000-4000-8000-000000000000";
// Historical fixture material already committed in tests/syntia-review-pilot.test.mjs.
// No live customer or application data. Fresh times below are synthetic
// LAB ONLY so timing tests remain reproducible after the actual source expires.
const originalInput={proposal_id:proposal,proposal_digest:sourceDigest,source_url:sourceUrl,free_only:true,no_model_tools:true,pilot_stage:"owner_renewal_review_v1",owner_authorized:true,receipt_hash:receiptHash,predecessor_id:predecessor,predecessor_digest:predecessorDigest};
const source={url:sourceUrl,observed_at:"2026-12-27T23:10:41.363Z",http_status:200,document_sha256:"59b5a725916658fd26a0e7feff813f4854be46e878e0bf19ec7f040a71314143",passages:[
  {id:"dependencies",sha256:"d77697bd38342c38e0b99be9b86569fce5dd61c368288b1847ae5fd5b5c84be1"},
  {id:"resources",sha256:"1f742991a9384b482c438503252826bec9ffb5c4861abafc55bd50d3ef83f3a6"}]};
const assessment={reason:"Los pasajes respaldan la medición de tamaño, latencia y códigos de respuesta, así como el seguimiento de uso de recursos como RAM y CPU.",assessment:"supported",references:["dependencies","resources"],limitations:"No especifican métricas adicionales como colas ni descriptores de archivo, ni detallan cómo agruparlas por método RPC o nombre de trabajo."};
const originalOutput={kind:"syntia_specialist_renewal_review_v1",proposal_id:proposal,proposal_digest:sourceDigest,receipt_hash:receiptHash,source,assessment,provider:"cloudflare-workers-ai",model:"@cf/zai-org/glm-4.7-flash",no_paid_fallback:true,model_tools_executed:0,external_writes_executed:false,published:false,approved:false,model_input_sha256:"90fdee48deb934c0bdb5fd81605f9b74e417b9094141e1be47a5f0c2e1da6228",model_response_sha256:"a3f4fe1c5673f934af664a7d522e137c702eb5175d0af68f45aeb6e2a6624ee6",usage:{tokens_in:1094,tokens_out:85,total_tokens:1179}};
assert.equal(hash(originalInput),inputHash);assert.equal(hash(originalOutput),resultHash);
const origEvidence=[{kind:"verified_syntia_specialist_renewal_review_v1",task_id:syntiaTask,run_id:syntiaRun,worker_id:oldWorker,proposal_digest:sourceDigest,receipt_hash:receiptHash,source_sha256:source.document_sha256,input_sha256:inputHash,output_sha256:resultHash,model_input_sha256:originalOutput.model_input_sha256,model_response_sha256:originalOutput.model_response_sha256}];
const predEvidence={specialist_research:{source_id:"sre-monitoring",approved:false}};
const proposalEvidence={specialist_research:{source_id:"sre-monitoring",approved:false,renewal:{version:"specialist-sre-renewal-v1",predecessor_id:predecessor,predecessor_digest:predecessorDigest,approved:false,published:false}}};
const schema=`
do $$ begin
  if current_database()<>'hocker_vertx_validation' or current_setting('server_version_num')::int<>170006 then raise exception 'isolated PostgreSQL 17.6 required'; end if;
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
end $$;
create table public.project_members(id uuid primary key default gen_random_uuid(),project_id text,user_id uuid,role text);
create table public.agi_learning_events(id uuid primary key,project_id text not null,source_agi_id text not null,source_url text,official_source boolean not null,
 learning_category text not null,status text not null,reviewed_by text,reviewed_at timestamptz,requires_owner_approval boolean not null,contains_sensitive_data boolean not null,
 submitted_by text not null,canonical_memory_key text,source_hash text,evidence jsonb not null,applies_to_agi_ids text[] not null,
 created_at timestamptz not null,valid_from timestamptz not null,expires_at timestamptz);
create table public.agi_learning_reviews(id uuid primary key default gen_random_uuid(),project_id text not null,learning_event_id uuid not null);
create table public.agi_memory_mirror(id uuid primary key default gen_random_uuid(),project_id text not null,learning_event_id uuid,source_hash text,canonical_memory_key text);
create table public.agi_tasks(id uuid primary key, project_id text not null,agi_id text,assigned_to text,title text not null,created_by uuid,task_type text not null,
 status text not null,idempotency_key text,attempt_count integer not null,max_attempts integer not null,requires_approval boolean not null default false,write_policy text not null default 'draft_only',
 payload jsonb not null default '{}',input jsonb not null default '{}',output jsonb not null default '{}',evidence jsonb not null default '[]',
 lock_owner text,created_at timestamptz not null default now(),updated_at timestamptz not null default now(),locked_at timestamptz,started_at timestamptz,last_heartbeat_at timestamptz,completed_at timestamptz,result_hash text,error text);
create unique index agi_tasks_project_idempotency_uidx on public.agi_tasks(project_id,idempotency_key) where idempotency_key is not null;
create table public.agi_runs(id uuid primary key default gen_random_uuid(),task_id uuid references public.agi_tasks(id),project_id text not null,agi_id text,tool_key text,trace_id text,
 status text not null,worker_id text,provider text,model text,attempt integer not null,input jsonb not null default '{}',
 output jsonb not null default '{}',evidence jsonb not null default '[]',created_at timestamptz not null default now(),started_at timestamptz,finished_at timestamptz,error text,result_hash text);
-- Fixture deliberately models a broad API service_role on canonical tables,
-- so the denial proves the trigger boundary, not absence of base grants.
grant all on public.agi_tasks,public.agi_runs to service_role;
`;
let created=false,roleCreated=false;
async function destroy(){
  if(!created)return;
  await sql("drop database "+db+";","postgres");created=false;
  if(roleCreated){await sql("drop role hocker_vertx_txn_lab, hocker_vertx_lock_lab;","postgres");roleCreated=false;}
}
async function setup(){
  await destroy();
  // CREATE without IF NOT EXISTS: never delete/reuse preexisting databases.
  await sql("create database "+db+";","postgres");created=true;
  await sql(schema);
  await sql(`
    insert into public.project_members(project_id,user_id,role) values ('hocker-one',${uuid(owner)},'owner');
    insert into public.agi_learning_events(id,project_id,source_agi_id,source_url,official_source,learning_category,status,requires_owner_approval,contains_sensitive_data,
       submitted_by,canonical_memory_key,source_hash,evidence,applies_to_agi_ids,created_at,valid_from,expires_at)
    values(${uuid(predecessor)},'hocker-one','syntia',${quote(sourceUrl)},true,'specialist_research','pending_review',true,false,
       'fixture','specialist.research.sre-monitoring.original',${quote(hash(predEvidence))},${j(predEvidence)},array['nova','hostia'],now()-interval '3 days',now()-interval '3 days',now()-interval '2 days'),
       (${uuid(proposal)},'hocker-one','syntia',${quote(sourceUrl)},true,'specialist_research','pending_review',true,false,
       'specialist-sre-renewal-v1','specialist.research.sre-monitoring.renewal.fixture',${quote(hash(proposalEvidence))},${j(proposalEvidence)},array['nova','hostia'],now()-interval '1 day',now()-interval '1 day',date_trunc('milliseconds',now())+interval '1 hour');
    insert into public.agi_tasks(id,project_id,agi_id,title,created_by,task_type,status,idempotency_key,attempt_count,max_attempts,input,output,evidence,result_hash)
    values(${uuid(syntiaTask)},'hocker-one','syntia','Historical fixture',${uuid(owner)},'analysis','completed','syntia-specialist-sre-renewal-review-v1:owner-once',1,1,${j(originalInput)},${j(originalOutput)},${j(origEvidence)},${quote(resultHash)});
    insert into public.agi_runs(id,task_id,project_id,agi_id,status,worker_id,provider,model,attempt,input,output,evidence,result_hash)
    values(${uuid(syntiaRun)},${uuid(syntiaTask)},'hocker-one','syntia','completed',${quote(oldWorker)},'cloudflare-workers-ai','@cf/zai-org/glm-4.7-flash',1,${j(originalInput)},${j(originalOutput)},${j(origEvidence)},${quote(resultHash)});
  `);
  // RED: there was no dedicated transaction before this exact candidate.
  await assert.rejects(sql("select 'vertx_lab.reserve(jsonb,jsonb,jsonb,text)'::regprocedure;"),/does not exist/);
  await sql(genericStart+genericComplete);
  await sql(ddl);roleCreated=true;
  assert.equal(await sql("select vertx_lab.hash_json("+j(originalInput)+");"),inputHash);
  assert.equal(await sql("select vertx_lab.hash_json("+j(originalOutput)+");"),resultHash);
}
async function snapshot(){
  return parse(await sql(`select jsonb_build_object('proposal',(select to_jsonb(e) from public.agi_learning_events e where id=${uuid(proposal)}),'predecessor',(select to_jsonb(e) from public.agi_learning_events e where id=${uuid(predecessor)}),'syntia_task',(select to_jsonb(t) from public.agi_tasks t where id=${uuid(syntiaTask)}),'syntia_run',(select to_jsonb(r) from public.agi_runs r where id=${uuid(syntiaRun)}))::text;`));
}
async function fixture(ttl=120000){
  const expected=await snapshot();
  const now=Date.parse(await sql("select clock_timestamp()::text;"));
  const {publicKey,privateKey}=generateKeyPairSync("ed25519");
  const trust={key_fingerprint:sha(publicKey.export({type:"spki",format:"der"})),signer_revision:"a".repeat(40)};
  const challenge={challenge_id:randomUUID(),nonce:randomBytes(32).toString("hex"),issued_at:new Date(now-1000).toISOString(),expires_at:new Date(now+ttl).toISOString(),reviewer_task_id:randomUUID(),reviewer_run_id:randomUUID()};
  // Matches the fixed key order of v1. Hashes for claims/correction are
  // synthetic, explicitly NOT a current semantic review; historical originals
  // retain their exact hashes. SQL cannot substitute for the #550 verifier.
  const transcript={version:"vertx-sre-independent-review-proof-v1",algorithm:"Ed25519",project_id:"hocker-one",issuer:"vertx",subject:"vertx",audience:"hocker-one",purpose:"syntia-sre-independent-review",...trust,...challenge,
    proposal_id:proposal,proposal_digest:sourceDigest,predecessor_id:predecessor,predecessor_digest:predecessorDigest,receipt_hash:receiptHash,
    syntia_task_id:syntiaTask,syntia_run_id:syntiaRun,input_sha256:inputHash,result_hash:resultHash,source_url:sourceUrl,
    receipt_observed_at:"2026-12-27T22:21:55.613Z",source_observed_at:source.observed_at,source_expires_at:new Date(expected.proposal.expires_at).toISOString(),
    document_sha256:source.document_sha256,passages_sha256:hash(source.passages),claims_sha256:hash(["LAB synthetic claim"]),correction_sha256:hash({fixture:true}),
    correction_review_receipt_url:"https://github.com/HockerAGI/hocker.one/issues/306#issuecomment-8132989756",original_semantic_quality:"not_passed",
    decision:"supported_within_scope",publication_authority:false};
  const bytes=Buffer.from(JSON.stringify(transcript),"utf8");
  const signature=sign(null,bytes,privateKey);
  assert.equal(verify(null,bytes,publicKey,signature),true);
  const changed=Buffer.from(JSON.stringify({...transcript,decision:"rejected"}),"utf8");
  assert.equal(verify(null,changed,publicKey,signature),false);
  const input={version,project_id:"hocker-one",reviewer_agi_id:"vertx",owner_id:owner,worker_id:"vertx-independent:"+randomUUID(),provider:"fixture-provider",model:"fixture-model",
    idempotency_key:key,proposal_id:proposal,proposal_digest:sourceDigest,challenge,...trust,subject_sha256:hash({...transcript,decision:null}),
    owner_aal2_required:true,no_auto_dispatch:true,no_external_actions:true,publication_authority:false};
  const payload={source:version,no_auto_dispatch:true,no_external_actions:true,transaction_gate:"dedicated_transaction_required"};
  const reservationSha=hash({input,payload});
  const receipt={kind:version,reservation_sha256:reservationSha,transcript_sha256:sha(bytes),envelope:{transcript,signature:signature.toString("base64url")},
    transaction_gate:"dedicated_transaction_required",formal_learning_review:false,owner_decision_required:true,approved:false,published:false,publication_authority:false};
  assert.equal(await sql("select vertx_lab.transcript_hash("+j(transcript)+");"),receipt.transcript_sha256);
  return {expected,input,payload,reservationSha,receipt,receiptSha:hash(receipt),challenge};
}
const reserveStmt=(f,role="")=>role+"select vertx_lab.reserve("+[j(f.expected),j(f.input),j(f.payload),quote(f.reservationSha)].join(",")+")::text;";
const consumeStmt=(f,role="")=>role+"select vertx_lab.consume("+[uuid(f.challenge.reviewer_task_id),j(f.receipt),quote(f.receiptSha)].join(",")+")::text;";
const reserve=f=>sql(reserveStmt(f)).then(parse),consume=f=>sql(consumeStmt(f)).then(parse);
async function journal(){
  return parse(await sql(`select jsonb_build_object('reservations',(select count(*) from vertx_lab.consumption),'consumed',(select count(*) from vertx_lab.consumption where consumed_at is not null),'tasks',(select count(*) from public.agi_tasks where agi_id='vertx'),'runs',(select count(*) from public.agi_runs where agi_id='vertx'),'reviews',(select count(*) from public.agi_learning_reviews),'mirrors',(select count(*) from public.agi_memory_mirror))::text;`));
}
const predicateTables=["agi_learning_events","agi_learning_reviews","agi_memory_mirror","project_members","agi_tasks","agi_runs"];
const coordinationKeys="1447384148,552001";
async function requireMarker(s,marker){
  for(let n=0;n<100&&!s.out().includes(marker);n++)await delay(30);
  assert.ok(s.out().includes(marker),"database session marker not observed: "+marker);
}
async function requireWait(event,fn){
  for(let n=0;n<75;n++){
    if(await sql("select exists(select 1 from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() and wait_event_type='Lock' and "+event+" and query like "+quote("select vertx_lab."+fn+"(%")+");")==="t")return;
    await delay(40);
  }
  assert.fail(fn+" did not wait on the expected real PostgreSQL lock");
}
async function settleSession(s,command="rollback;\n"){
  if(!s.child.stdin.writableEnded)s.child.stdin.end(command);
  await s.done;
}
const unchanged={reservations:1,consumed:0,tasks:1,runs:1,reviews:0,mirrors:0};
const empty={...unchanged,reservations:0,tasks:0,runs:0};
try {
  await setup();
  const f=await fixture();
  // No API role reaches private functions or journal. AAL2 is NOT simulated.
  for(const role of ["anon","authenticated","service_role"]){
    await assert.rejects(sql(reserveStmt(f,`set role ${role};`)),/permission denied/);
    await assert.rejects(sql(consumeStmt(f,`set role ${role};`)),/permission denied/);
    await assert.rejects(sql(`set role ${role}; select * from vertx_lab.consumption;`),/permission denied/);
  }
  assert.deepEqual(await journal(),empty);
  // Role separation: the transaction principal cannot read or mutate the
  // source/approval/membership tables directly; the lock principal can read
  // this project's rows for predicates and acquire locks, but cannot mutate
  // them under SELECT-only RLS. Neither can alter the other's authority.
  for(const table of ["agi_learning_events","agi_learning_reviews","agi_memory_mirror","project_members"]){
    await assert.rejects(sql(`set role hocker_vertx_txn_lab; select * from public.${table};`),/permission denied/);
    assert.equal(await sql(`select has_table_privilege('hocker_vertx_txn_lab','public.${table}','UPDATE');`),"f");
    assert.equal(await sql(`select has_table_privilege('hocker_vertx_lock_lab','public.${table}','UPDATE');`),"f");
    assert.equal(await sql(`select has_table_privilege('hocker_vertx_lock_lab','public.${table}','MAINTAIN');`),"f");
  }
  assert.equal(await sql(`set role hocker_vertx_lock_lab; select count(*) from public.agi_learning_events;`),"2");
  await assert.rejects(sql(`set role hocker_vertx_lock_lab; update public.agi_learning_events set status='approved' where id=${uuid(proposal)} returning id;`),/permission denied/);
  await assert.rejects(sql(`set role hocker_vertx_lock_lab; update public.project_members set role='admin' returning id;`),/permission denied/);
  await assert.rejects(sql(`set role hocker_vertx_txn_lab; update public.agi_tasks set status='failed' where id=${uuid(syntiaTask)} returning id;`),/VERTX_COORDINATION_REQUIRED/);
  // Superuser fixture explicitly holds the correct exclusive key and SET ROLE
  // to exercise the underlying data policy independently. In normal operation
  // NOLOGIN txn role is only entered by the fixed security-definer functions.
  assert.equal(await sql(`begin; do $$ begin perform pg_advisory_xact_lock(${coordinationKeys}); end $$; set role hocker_vertx_txn_lab; update public.agi_tasks set status='failed' where id=${uuid(syntiaTask)} returning id; rollback;`),"");
  await assert.rejects(sql(`set role hocker_vertx_txn_lab; update public.agi_tasks set input='{}' where id=${uuid(syntiaTask)};`),/permission denied/);
  await assert.rejects(sql(consumeStmt(f,"set role hocker_vertx_lock_lab;")),/permission denied/);
  await assert.rejects(sql("set role hocker_vertx_lock_lab; select * from vertx_lab.consumption;"),/permission denied/);
  assert.deepEqual(await snapshot(),f.expected);
  // New protocol coverage: each real fixture relation has ALWAYS statement,
  // row and truncate triggers. Lock owner needs no DML or MAINTAIN on any.
  for(const table of predicateTables){
    assert.equal(await sql(`select count(*) from pg_trigger where tgrelid='public.${table}'::regclass and tgname in ('vertx_lab_coord_statement','vertx_lab_coord_row','vertx_lab_truncate_guard') and tgenabled='A';`),"3");
    for(const privilege of ["INSERT","UPDATE","DELETE","TRUNCATE","MAINTAIN"]){
      assert.equal(await sql(`select has_table_privilege('hocker_vertx_lock_lab','public.${table}','${privilege}');`),"f");
    }
    await assert.rejects(sql(`truncate public.${table} cascade;`),/VERTX_RESERVED_TRUNCATE_DENIED/);
  }
  // A generic or externally preheld advisory lock cannot be converted into
  // dedicated authority; this also rejects a shared-to-exclusive upgrade.
  await assert.rejects(sql(reserveStmt(f,`begin; update public.agi_learning_events set status=status where id=${uuid(proposal)};`)),/VERTX_COORDINATION_PREHELD/);
  await assert.rejects(sql(reserveStmt(f,`begin; do $$ begin perform pg_advisory_lock(${coordinationKeys}); end $$;`)),/VERTX_COORDINATION_PREHELD/);
  assert.deepEqual(await journal(),empty);
  // Hold the exclusive key exactly as the fixed VERTX helper does. Every
  // ordinary predicate-table writer fails closed BEFORE DML, even zero-row
  // statements. A privileged replica-mode fixture must not bypass ALWAYS.
  const exclusive=session();
  try {
    exclusive.child.stdin.write(`set statement_timeout='25s'; begin; select pg_advisory_xact_lock(${coordinationKeys}); select 'GATE_EXCLUSIVE';\n`);
    await requireMarker(exclusive,"GATE_EXCLUSIVE");
    for(const table of predicateTables){
      await assert.rejects(sql(`delete from public.${table} where false;`),/VERTX_COORDINATION_BUSY/);
    }
    await assert.rejects(sql(`set session_replication_role='replica'; update public.agi_learning_events set status='rejected' where id=${uuid(proposal)};`),/VERTX_COORDINATION_BUSY/);
    await assert.rejects(sql(`insert into public.agi_learning_reviews(project_id,learning_event_id) values('hocker-one',${uuid(proposal)});`),/VERTX_COORDINATION_BUSY/);
    assert.deepEqual(await snapshot(),f.expected);
    assert.deepEqual(await journal(),empty);
  } finally { await settleSession(exclusive); }
  // Ordinary writers can overlap each other. A genuinely uncommitted review
  // insertion must stall VERTX; after commit its fresh snapshot sees the
  // phantom and rejects before writing. This is distinct from preexisting
  // review/alias denial; the actual wait is observed via pg_stat_activity.
  const writer=session();
  let pendingReserve;
  try {
    writer.child.stdin.write(`set statement_timeout='25s'; begin; insert into public.agi_learning_reviews(project_id,learning_event_id) values('hocker-one',${uuid(proposal)}); select 'WRITER_SHARED';\n`);
    await requireMarker(writer,"WRITER_SHARED");
    assert.equal(await sql("select count(*) from pg_locks where locktype='advisory' and classid=1447384148::oid and objid=552001::oid and objsubid=2 and mode='ShareLock' and granted;"),"1");
    assert.equal(await sql(`update public.agi_learning_events set status=status where id=${uuid(proposal)} returning status;`),"pending_review");
    assert.deepEqual(await journal(),empty);
    pendingReserve=reserve(f);pendingReserve.catch(()=>{});
    await requireWait("wait_event='advisory'","reserve");
    await settleSession(writer,"commit;\n");
    await assert.rejects(pendingReserve,/VERTX_SUBJECT_INELIGIBLE/);
    assert.deepEqual(await journal(),{...empty,reviews:1});
  } finally { await settleSession(writer).catch(()=>{}); if(pendingReserve)await pendingReserve.catch(()=>{}); }
  await sql("delete from public.agi_learning_reviews;");
  assert.deepEqual(await journal(),empty);
  assert.deepEqual(await snapshot(),f.expected);
  console.log("PASS coordinated statement/row writer gates on all six predicate tables, overlap, fresh phantom rejection, no MAINTAIN/lock upgrade/truncate/replica bypass");
  // Exact alias predicate parity: even whitespace-wrapped reserved markers
  // and contradictory SYNTIA refresh markers on another source must block.
  // None of these rows matches the source, exact hash, or key of the proposal;
  // the fixture therefore isolates the marker/ID predicate, not a duplicate.
  const variants=[
    {canonical_memory_key:"\u00a0specialist.research.sre-monitoring.renewal.alias\ufeff"},
    {canonical_memory_key:"\tspecialist.research.syntia-refresh.v1.alias"},
    {submitted_by:"\u2003syntia-source-refresh-v1\u00a0"},
    {submitted_by:"\t specialist-sre-renewal-v1 "},
    {evidence:{specialist_research:{syntia_refresh:null}}},
    {evidence:{specialist_research:{renewal:null}}},
    {id:"77564d75-fbbd-5fd0-81a3-271f0560ad5e"},
  ];
  for(const variant of variants){
    const id=variant.id??randomUUID();
    const alias={canonical_memory_key:"fixture.unrelated.key."+id,submitted_by:"fixture-unrelated",evidence:{fixture:true},...variant};
    await sql(`insert into public.agi_learning_events(id,project_id,source_agi_id,source_url,official_source,learning_category,status,requires_owner_approval,contains_sensitive_data,submitted_by,canonical_memory_key,source_hash,evidence,applies_to_agi_ids,created_at,valid_from,expires_at)
      values(${uuid(id)},'hocker-one','syntia','https://example.invalid/lab-only',true,'specialist_research','pending_review',true,false,
      ${quote(alias.submitted_by)},${quote(alias.canonical_memory_key)},${quote(hash(id))},${j(alias.evidence)},array['nova'],now()-interval '5 days',now()-interval '5 days',now()-interval '4 days');`);
    await assert.rejects(reserve(f),/VERTX_SUBJECT_INELIGIBLE/);
    assert.deepEqual(await journal(),empty);
    await sql(`delete from public.agi_learning_events where id=${uuid(id)};`);
  }
  // A caller holding a stale transaction snapshot cannot bypass predicates.
  for(const isolation of ["repeatable read","serializable"]){
    await assert.rejects(sql(reserveStmt(f,`begin isolation level ${isolation};`)),/VERTX_ISOLATION_NOT_SUPPORTED/);
  }
  assert.deepEqual(await snapshot(),f.expected);
  console.log("PASS separated NOLOGIN lock/transaction privileges, SELECT-only source RLS, reserved alias conflicts");
  // Invalid snapshot or aliased proposal fails before any reservation.
  const tampered=structuredClone(f);tampered.expected.proposal.status="approved";
  await assert.rejects(reserve(tampered),/VERTX_SNAPSHOT_CHANGED/);
  await sql(`insert into public.agi_learning_reviews(project_id,learning_event_id) values('hocker-one',${uuid(proposal)});`);
  await assert.rejects(reserve(f),/VERTX_SUBJECT_INELIGIBLE/);
  await sql("delete from public.agi_learning_reviews;");
  assert.deepEqual(await journal(),empty);
  // Concurrent reserve: different challenges, same deterministic proposal key.
  const other=await fixture();
  const results=await Promise.allSettled([reserve(f),reserve(other)]);
  assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
  assert.match(results.find(x=>x.status==="rejected").reason.message,/VERTX_CONFLICT_OR_REPLAY/);
  const active=results[0].status==="fulfilled"?f:other;
  assert.deepEqual(await journal(),unchanged);
  // Generic functions are EXACT existing migrations; generic role has direct
  // table privileges too, but its mutations must be rejected by OLD/NEW guard.
  const task=uuid(active.challenge.reviewer_task_id),run=uuid(active.challenge.reviewer_run_id),worker=quote(active.input.worker_id);
  await assert.rejects(sql(`set role service_role; select * from public.complete_serverless_agi_execution(${task},${worker},${run},'{}','[{}]',${quote(active.receiptSha)});`),/VERTX_DEDICATED_TRANSACTION_REQUIRED/);
  await assert.rejects(sql(`set role service_role; select * from public.start_serverless_agi_execution(${task},'hocker-one','vertx',${worker},'x','y','{}','fixture',1);`),/VERTX_DEDICATED_TRANSACTION_REQUIRED/);
  await assert.rejects(sql(`set role service_role; update public.agi_tasks set input='{}',payload='{}',idempotency_key=null where id=${task};`),/VERTX_DEDICATED_TRANSACTION_REQUIRED/);
  await assert.rejects(sql(`set role service_role; update public.agi_runs set status='completed' where id=${run};`),/VERTX_DEDICATED_TRANSACTION_REQUIRED/);
  await assert.rejects(sql(`set role service_role; delete from public.agi_runs where id=${run};`),/VERTX_DEDICATED_TRANSACTION_REQUIRED/);
  await assert.rejects(sql(`set session_replication_role=replica; set role service_role; update public.agi_tasks set status='failed' where id=${task};`),/VERTX_DEDICATED_TRANSACTION_REQUIRED/);
  await assert.rejects(sql(`set role service_role; truncate public.agi_runs;`),/VERTX_RESERVED_TRUNCATE_DENIED/);
  await assert.rejects(sql(consumeStmt(active,"set role service_role;")),/permission denied/);
  // No global VERTX exclusion: an unrelated ordinary task can be edited.
  await sql(`set role service_role; update public.agi_tasks set title='Historical fixture' where id=${uuid(syntiaTask)};`);
  assert.deepEqual(await journal(),unchanged);
  const invalid=structuredClone(active);invalid.receipt.envelope.transcript.decision="rejected";invalid.receiptSha=hash(invalid.receipt);
  await assert.rejects(consume(invalid),/VERTX_RECEIPT_OR_ACTIVE_ROWS_INVALID/);
  // Changed source and a competing record deny the whole transaction.
  await sql(`update public.agi_learning_events set status='rejected' where id=${uuid(proposal)};`);
  await assert.rejects(consume(active),/VERTX_SUBJECT_INELIGIBLE/);
  await sql(`update public.agi_learning_events set status='pending_review' where id=${uuid(proposal)};`);
  await sql(`insert into public.agi_memory_mirror(project_id,learning_event_id) values ('hocker-one',${uuid(proposal)});`);
  await assert.rejects(consume(active),/VERTX_SUBJECT_INELIGIBLE/);
  await sql("delete from public.agi_memory_mirror;");
  assert.deepEqual(await journal(),unchanged);
  // Force the final run update to fail AFTER journal and task CAS; all three
  // must roll back. Then allow two concurrent consumes: exactly one wins.
  await sql("alter table public.agi_runs add constraint fixture_force_terminal_failure check(agi_id<>'vertx' or status<>'completed');");
  await assert.rejects(consume(active),/fixture_force_terminal_failure/);
  assert.deepEqual(await journal(),unchanged);
  assert.equal(await sql(`select status||':'||coalesce(result_hash,'empty') from public.agi_tasks where id=${task};`),"working:empty");
  await sql("alter table public.agi_runs drop constraint fixture_force_terminal_failure;");
  const consumes=await Promise.allSettled([consume(active),consume(active)]);
  assert.equal(consumes.filter(x=>x.status==="fulfilled").length,1);
  assert.match(consumes.find(x=>x.status==="rejected").reason.message,/VERTX_CONSUMED/);
  assert.deepEqual(await journal(),{...unchanged,consumed:1});
  const stored=parse(await sql(`select jsonb_build_object('task',to_jsonb(t),'run',to_jsonb(r),'consumption',to_jsonb(c))::text from public.agi_tasks t join public.agi_runs r on r.task_id=t.id join vertx_lab.consumption c on c.task_id=t.id where t.id=${task};`));
  assert.equal(stored.task.completed_at,stored.run.finished_at);
  assert.equal(stored.task.completed_at,stored.consumption.consumed_at);
  assert.equal(stored.task.result_hash,active.receiptSha);assert.equal(stored.run.result_hash,active.receiptSha);assert.equal(stored.consumption.receipt_sha256,active.receiptSha);
  assert.deepEqual(stored.task.output,active.receipt);assert.deepEqual(stored.run.output,active.receipt);assert.deepEqual(stored.task.evidence,stored.run.evidence);
  assert.equal(stored.task.output.publication_authority,false);
  await assert.rejects(consume(active),/VERTX_CONSUMED/);
  await assert.rejects(reserve(await fixture()),/VERTX_CONFLICT_OR_REPLAY/);
  console.log("PASS lab transaction: privileges, exact input, concurrent reservation/consume, generic write denial, rollback, terminal readback");
  // Actual pre-locking writer (as used by several existing owner/inventory
  // RPCs): it owns the reserved task row before VERTX enters. Consume gets
  // the exclusive coordination gate and waits on that row; the ordinary
  // writer's subsequent DML must fail BUSY immediately rather than wait on
  // the gate while holding the required row. Its rollback lets consume finish.
  await setup();
  const prelocked=await fixture();
  await reserve(prelocked);
  const rowLocker=session();
  let pendingConsume;
  try {
    rowLocker.child.stdin.write(`set statement_timeout='25s'; begin; set role service_role; select id from public.agi_tasks where id=${uuid(prelocked.challenge.reviewer_task_id)} for update; select 'TASK_ROW_LOCKED';\n`);
    await requireMarker(rowLocker,"TASK_ROW_LOCKED");
    pendingConsume=consume(prelocked);pendingConsume.catch(()=>{});
    await requireWait("wait_event in ('transactionid','tuple')","consume");
    rowLocker.child.stdin.end(`update public.agi_tasks set status='failed' where id=${uuid(prelocked.challenge.reviewer_task_id)}; commit;\n`);
    await assert.rejects(rowLocker.done,/VERTX_COORDINATION_BUSY/);
    await pendingConsume;
    assert.deepEqual(await journal(),{...unchanged,consumed:1});
  } finally { await settleSession(rowLocker).catch(()=>{}); if(pendingConsume)await pendingConsume.catch(()=>{}); }
  console.log("PASS prelocked generic task writer fails BUSY, rolls back, VERTX consumes once without advisory-row lock cycle");
  // Delayed LOCK test: explicitly block *before* expiry, release AFTER it.
  // Rebuild a disposable DB instead of resetting or deleting reserved rows.
  await setup();
  const delayed=await fixture(8000);
  await reserve(delayed);
  const lock=session();
  try {
  lock.child.stdin.write(`set statement_timeout='25s'; begin; update public.agi_learning_events set status=status where id=${uuid(proposal)}; select 'LOCK_HELD';\n`);
  for(let n=0;n<100&&!lock.out().includes("LOCK_HELD");n++)await delay(30);
  assert.ok(lock.out().includes("LOCK_HELD"),"lock session not observed");
  const begin=Date.now();assert.ok(begin<Date.parse(delayed.challenge.expires_at),"consume must start before expiry");
  let settled=false;
  const pending=consume(delayed);pending.then(()=>settled=true,()=>settled=true);pending.catch(()=>{});
  // Observe the actual database lock wait (not an arbitrary sleep alone).
  let waiting=false;for(let n=0;n<50&&!waiting;n++){
    waiting=await sql("select exists(select 1 from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() and wait_event_type='Lock' and wait_event='advisory' and query like 'select vertx_lab.consume(%');")==="t";
    if(!waiting)await delay(40);
  }
  assert.ok(waiting,"consume did not wait on actual PostgreSQL lock");
  assert.equal(settled,false);
  const waitMs=Math.max(0,Date.parse(delayed.challenge.expires_at)-Date.now()+300);await delay(waitMs);
  lock.child.stdin.end("commit;\n");await lock.done;
  await assert.rejects(pending,/VERTX_EXPIRED_OR_CLOCK_INVALID/);
  assert.deepEqual(await journal(),unchanged);
  console.log("PASS database post-lock clock: consume started in window, actually waited, then expired with no terminal writes");
  } finally {
    if (!lock.child.stdin.writableEnded) lock.child.stdin.end("rollback;\n");
    await lock.done.catch(()=>{});
  }
} finally {
  await destroy();
}
