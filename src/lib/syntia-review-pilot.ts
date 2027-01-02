import "server-only";
import { randomUUID } from "node:crypto";
import { createAdminSupabase } from "@/lib/supabase-admin";
import { assertAgiBacklogReviewed } from "@/lib/agi-stale-backlog-gate";
import { AGI_QUEUE_BLOCKING_STATUSES } from "@/lib/agi-queue-lock";
import { CF_FREE_MODEL, CF_MAX_INPUT_CHARS, cloudflareFreePilotConfigured } from "@/lib/cloudflare-zero-credit-policy";
import { cloudflareWorkersAiProvider } from "@/lib/agi-model-providers/cloudflare-workers-ai";
import { buildCanonicalProfilePrompt, requireCanonicalAgi } from "@/lib/hocker-agi-operational";
import { buildCuratedProposals, SPECIALIST_PROJECT, verifySreRenewalReceipt } from "@/lib/syntia-specialist-evidence";
import { SRE_URL, SRE_PILOT_KEY, SRE_SECOND_PILOT_KEY, SRE_PROVIDER, verifyFirstPilotFailure, secondPilotHasTime, verifySreProposal, fetchSreEvidence, SYNTIA_ADVISORY_INSTRUCTIONS, inspectSyntiaAssessment, reviewHash, verifySyntiaPilotRun, pilotUncertainStatus, SRE_RENEWAL_REVIEW_KEY, renewalReviewInput, renewalReviewSource, verifyRenewalReviewSource, verifySreRenewalReviewRun, verifySreRenewalSemanticCorrection } from "@/lib/syntia-review-pilot-contract";

const PROJECT=SPECIALIST_PROJECT;
type Row=Record<string,unknown>;
type RpcDb={rpc<T>(name:string,args:Row):PromiseLike<{data:T|null;error:{message:string}|null}>};
const scope={approved:false as const,published:false as const,external_writes:false as const};
const eventProjection="id,project_id,source_type,source_url,official_source,source_hash,applies_to_agi_ids,status,created_at,expires_at,evidence,learning_summary,learning_category,source_agi_id,contains_sensitive_data,requires_owner_approval,action_scope" as const;
const taskProjection="id,project_id,agi_id,status,idempotency_key,attempt_count,max_attempts,input,output,result_hash,error,evidence,created_by" as const;
const runProjection="id,task_id,project_id,agi_id,status,worker_id,provider,model,attempt,input,output,result_hash,evidence,error" as const;

async function currentProposal(){
  const curated=buildCuratedProposals().find(p=>p.source_url===SRE_URL);
  if(!curated)return null;
  const {data,error}=await createAdminSupabase().from("agi_learning_events").select(eventProjection)
    .eq("project_id",PROJECT).eq("id",curated.proposal_id).maybeSingle();
  if(error)throw Error("SYNTIA_PILOT_EVENT_UNAVAILABLE");
  return data;
}

async function readExistingTask(key:typeof SRE_PILOT_KEY|typeof SRE_SECOND_PILOT_KEY|typeof SRE_RENEWAL_REVIEW_KEY=SRE_PILOT_KEY){
  const {data,error}=await createAdminSupabase().from("agi_tasks").select(taskProjection)
    .eq("project_id",PROJECT).eq("idempotency_key",key).maybeSingle();
  if(error)throw Error("SYNTIA_PILOT_TASK_UNAVAILABLE");
  return data;
}

export async function readSyntiaReviewPilot(event?:Row){
  try{
    const task=await readExistingTask();
    if(!task)return {status:"not_started" as const,...scope};
    if(task.status!=="completed"&&task.status!=="failed")return {status:"unconfirmed" as const,...scope};
    const {data:runs,error,count}=await createAdminSupabase().from("agi_runs").select(runProjection,{count:"exact"})
      .eq("project_id",PROJECT).eq("task_id",task.id).limit(2);
    if(error||count!==1||runs?.length!==1||!runs[0])return {status:"unconfirmed" as const,...scope};
    if(task.status==="failed")return {status:runs[0].status==="failed"&&runs[0].agi_id==="syntia"?"failed" as const:"unconfirmed" as const,...scope};
    const proposal=event??await currentProposal();
    if(!proposal)return {status:"unconfirmed" as const,...scope};
    const verified=verifySyntiaPilotRun(proposal,task,runs[0]);
    return verified??{status:"unconfirmed" as const,...scope};
  }catch{return {status:"unavailable" as const,...scope};}
}

async function readFirstFailure(proposalId:string,digest:string){
  const first=await readExistingTask();
  if(!first)return null;
  const {data,error,count}=await createAdminSupabase().from("agi_runs").select(runProjection,{count:"exact"})
    .eq("project_id",PROJECT).eq("task_id",first.id).limit(2);
  if(error||count!==1||data?.length!==1||!data[0])return null;
  return verifyFirstPilotFailure(first,data[0],proposalId,digest);
}

/** Separate read-only advisory; never used by the existing v1 publication gate. */
export async function readSyntiaSecondReviewPilot(){
  const stopped=(status:"disabled"|"proposal_not_eligible"|"predecessor_unconfirmed"|"unavailable"|"unconfirmed"|"failed")=>({status,can_start:false as const,...scope});
  try{
    const task=await readExistingTask(SRE_SECOND_PILOT_KEY);
    const proposal=await currentProposal();
    if(!task){
      if(!configured())return stopped("disabled");
      const digest=proposal&&verifySreProposal(proposal);
      if(!proposal||!digest||!secondPilotHasTime(proposal))return stopped("proposal_not_eligible");
      const predecessor=await readFirstFailure(proposal.id,digest);
      return predecessor?{status:"not_started" as const,can_start:true as const,expires_at:proposal.expires_at,...scope}:stopped("predecessor_unconfirmed");
    }
    const {data:runs,error,count}=await createAdminSupabase().from("agi_runs").select(runProjection,{count:"exact"})
      .eq("project_id",PROJECT).eq("task_id",task.id).limit(2);
    if(error||count!==1||runs?.length!==1||!runs[0])return stopped("unconfirmed");
    const run=runs[0];
    if(task.status==="failed")return stopped(run.status==="failed"&&run.agi_id==="syntia"&&task.agi_id==="syntia"&&task.attempt_count===1&&task.max_attempts===1&&run.attempt===1?"failed":"unconfirmed");
    if(task.status!=="completed"||!proposal)return stopped("unconfirmed");
    const input=task.input as Row|null;
    const digest=input?.proposal_digest;
    if(typeof digest!=="string")return stopped("unconfirmed");
    const predecessor=await readFirstFailure(proposal.id,digest);
    if(!predecessor)return stopped("predecessor_unconfirmed");
    const verified=verifySyntiaPilotRun(proposal,task,run,Date.now(),predecessor);
    return verified?{...verified,can_start:false as const}:stopped("unconfirmed");
  }catch{return stopped("unavailable");}
}

function configured(){
  return process.env.VERCEL_ENV==="production"&&process.env.SYNTIA_SRE_REVIEW_PILOT_ENABLED==="true"&&cloudflareFreePilotConfigured();
}

/** Called only from the existing authenticated continuity cron. One fixed, draft-only
 * reservation, one public document and at most one free provider call; never reviews/publishes. */
export async function runScheduledSyntiaReviewPilot(){return runSyntiaReviewPilot();}

/** Caller must be the existing authenticated Owner AAL2 route; not reachable from cron. */
export async function runOwnerSyntiaSecondReviewPilot(ownerId:string){
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ownerId))return {status:"owner_required" as const,...scope};
  return runSyntiaReviewPilot(ownerId);
}

async function runSyntiaReviewPilot(ownerId?:string){
  const second=ownerId!==undefined;
  const key=second?SRE_SECOND_PILOT_KEY:SRE_PILOT_KEY;
  if(!configured())return {status:"disabled" as const,...scope};
  const sb=createAdminSupabase(),rpc=sb as unknown as RpcDb;
  const existing=await readExistingTask(key);
  if(existing)return {status:"already_reserved" as const,...scope};
  const proposal=await currentProposal();
  const digest=proposal&&verifySreProposal(proposal);
  if(!proposal||!digest||second&&!secondPilotHasTime(proposal))return {status:"proposal_not_eligible" as const,...scope};
  const predecessor=second?await readFirstFailure(proposal.id,digest):undefined;
  if(second&&!predecessor)return {status:"predecessor_unconfirmed" as const,...scope};
  await assertAgiBacklogReviewed(PROJECT);
  const [agents,queue,actions,reviews]=await Promise.all([
    sb.from("agi_agents").select("agi_id,allow_actions",{count:"exact"}).eq("project_id",PROJECT).limit(17),
    sb.from("agi_tasks").select("id",{count:"exact",head:true}).eq("project_id",PROJECT).in("status",["queued","pending","working"]),
    sb.from("agi_action_queue").select("id",{count:"exact",head:true}).eq("project_id",PROJECT).in("status",[...AGI_QUEUE_BLOCKING_STATUSES]),
    sb.from("agi_learning_reviews").select("id",{count:"exact",head:true}).eq("project_id",PROJECT).eq("learning_event_id",proposal.id),
  ]);
  if(agents.error||queue.error||actions.error||reviews.error||agents.count!==16||agents.data?.length!==16||
    agents.data.some(a=>a.allow_actions!==false)||!agents.data.some(a=>a.agi_id==="syntia")||
    queue.count!==0||actions.count!==0||reviews.count!==0)return {status:"preflight_blocked" as const,...scope};
  const workerId="hocker-one-unified:"+(process.env.VERCEL_REGION||"unknown")+":"+randomUUID();
  const input={proposal_id:proposal.id,proposal_digest:digest,source_url:SRE_URL,free_only:true,no_model_tools:true,
    ...(predecessor?{pilot_stage:"owner_second_v2",owner_authorized:true,...predecessor}:{})};
  const now=new Date().toISOString();
  // The original scheduled system task has no Owner actor; the second records the actual
  // authenticated Owner. Distinct unique project+key consumes each one-shot attempt.
  if(second&&!secondPilotHasTime(proposal))return {status:"proposal_not_eligible" as const,...scope};
  const {data:task,error:reserveError}=await sb.from("agi_tasks").insert({
    project_id:PROJECT,agi_id:"syntia",assigned_to:"syntia",
    title:second?"SYNTIA · segunda prueba controlada Google SRE":"SYNTIA · contraste de fuente oficial Google SRE",details:"Evaluación orientativa de una propuesta fija contra pasajes públicos; sin aprobar ni publicar.",
    task_type:"analysis",priority:"normal",status:"working",input,
    payload:{source:second?"syntia-specialist-advisory-v2":"syntia-specialist-advisory-v1",trigger:second?"owner_aal2_second_pilot":"existing_continuity_cron",no_auto_dispatch:true,no_external_actions:true},
    output:{},evidence:[],created_by:ownerId??null,requires_approval:false,write_policy:"draft_only",
    attempt_count:1,max_attempts:1,idempotency_key:key,locked_at:now,lock_owner:workerId,started_at:now,last_heartbeat_at:now,
  }).select("id").single();
  if(reserveError||!task)return {status:reserveError?.code==="23505"?"already_reserved" as const:"reservation_unconfirmed" as const,...scope};
  let runId:string|null=null;
  let phase:"starting"|"running"|"completing"="starting";
  let source:Awaited<ReturnType<typeof fetchSreEvidence>>|null=null;
  try{
    const started=await rpc.rpc<Array<{run_id:string}>>("start_serverless_agi_execution",{
      p_task_id:task.id,p_project_id:PROJECT,p_agi_id:"syntia",p_worker_id:workerId,p_provider:SRE_PROVIDER,p_model:CF_FREE_MODEL,
      p_input:input,p_trace_id:randomUUID(),p_attempt:1,
    });
    runId=started.data?.[0]?.run_id??null;
    if(started.error||!runId)return {status:"start_unconfirmed" as const,...scope};
    phase="running";
    source=await fetchSreEvidence();
    const latest=await currentProposal();
    if(!latest||verifySreProposal(latest)!==digest||!configured()||second&&!secondPilotHasTime(latest))throw Error("SYNTIA_PILOT_PROPOSAL_CHANGED");
    const system=buildCanonicalProfilePrompt(requireCanonicalAgi("syntia"))+SYNTIA_ADVISORY_INSTRUCTIONS;
    const modelInput=JSON.stringify({proposal:latest.learning_summary,excerpts:source.excerpts});
    if(system.length+modelInput.length>CF_MAX_INPUT_CHARS)throw Error("SYNTIA_PILOT_INPUT_TOO_LARGE");
    const messages=[{role:"system" as const,content:system},{role:"user" as const,content:modelInput}];
    const result=await cloudflareWorkersAiProvider.complete({messages,timeout_ms:20_000,free_only:true,tools:[],web_search:false});
    if(result.provider!==SRE_PROVIDER||result.route!==SRE_PROVIDER||result.model!==CF_FREE_MODEL||
      (result.tool_calls??[]).length!==0)throw Error("SYNTIA_PILOT_ADVISORY_ROUTE");
    const inspected=inspectSyntiaAssessment(result.text);
    if(!inspected.ok)throw Error(inspected.code);
    const assessment=inspected.assessment;
    const output={kind:second?"syntia_specialist_advisory_v2":"syntia_specialist_advisory_v1",proposal_id:proposal.id,proposal_digest:digest,
      source,assessment,provider:result.provider,model:result.model,usage:result.usage,
      model_response_sha256:reviewHash(result.text),model_input_sha256:reviewHash(messages),
      no_paid_fallback:true,model_tools_executed:0,external_writes_executed:false,published:false,approved:false};
    const resultHash=reviewHash(output);
    const evidence=[{kind:second?"verified_syntia_specialist_advisory_v2":"verified_syntia_specialist_advisory_v1",task_id:task.id,run_id:runId,worker_id:workerId,
      proposal_digest:digest,source_sha256:source.document_sha256,input_sha256:reviewHash(input),output_sha256:resultHash,
      model_input_sha256:output.model_input_sha256,model_response_sha256:output.model_response_sha256}];
    // Verify the full proof and usage contract before handing it to the atomic existing finalizer.
    const finalProposal=second?await currentProposal():latest;
    if(!finalProposal||second&&(!configured()||verifySreProposal(finalProposal)!==digest||!predecessor||reviewHash(await readFirstFailure(finalProposal.id,digest))!==reviewHash(predecessor)))throw Error("SYNTIA_PILOT_PROPOSAL_CHANGED");
    if(!verifySyntiaPilotRun(finalProposal,{id:task.id,project_id:PROJECT,agi_id:"syntia",status:"completed",idempotency_key:key,created_by:ownerId??null,
      attempt_count:1,max_attempts:1,input,output,result_hash:resultHash},{id:runId,task_id:task.id,project_id:PROJECT,agi_id:"syntia",status:"completed",
      worker_id:workerId,provider:SRE_PROVIDER,model:CF_FREE_MODEL,attempt:1,input,output,result_hash:resultHash,evidence},Date.now(),predecessor??undefined))
      throw Error("SYNTIA_PILOT_EVIDENCE_INVALID");
    // An uncertain finalizer is NOT retried and must not be overwritten by a failure.
    phase="completing";
    const ended=await rpc.rpc<Array<{run_id:string;result_hash:string}>>("complete_serverless_agi_execution",{
      p_task_id:task.id,p_worker_id:workerId,p_run_id:runId,p_output:output,p_evidence:evidence,p_result_hash:resultHash,
    });
    const completed=ended.data?.[0];
    if(ended.error||!completed||completed.run_id!==runId||completed.result_hash!==resultHash)
      return {status:"completion_unconfirmed" as const,...scope};
    const persisted=second?await readSyntiaSecondReviewPilot():await readSyntiaReviewPilot();
    return {status:persisted.status,...scope};
  }catch(error){
    const uncertain=pilotUncertainStatus(phase);
    if(uncertain)return {status:uncertain,...scope};
    const reason=error instanceof Error&&/^SYNTIA_[A-Z_]+$/.test(error.message)?error.message:"SYNTIA_PILOT_FAILED";
    try{
      const failureProof=[{kind:second?"syntia_specialist_advisory_v2_failure":"syntia_specialist_advisory_failure",task_id:task.id,run_id:runId,worker_id:workerId,
        proposal_digest:digest,source_sha256:source?.document_sha256??null}];
      const failed=await rpc.rpc("fail_agi_task",{p_task_id:task.id,p_worker_id:workerId,p_error:reason,p_evidence:failureProof});
      if(failed.error)return {status:"failure_unconfirmed" as const,...scope};
      if(runId){
        const {error:runError}=await sb.from("agi_runs").update({status:"failed",output:{ok:false,approved:false,published:false},error:reason,
          result_hash:null,finished_at:new Date().toISOString()}).eq("id",runId).eq("status","running").eq("worker_id",workerId);
        if(runError)return {status:"failure_unconfirmed" as const,...scope};
      }
      const recordedTask=await readExistingTask(key);
      const recordedRun=runId?await sb.from("agi_runs").select("id,status,worker_id").eq("project_id",PROJECT).eq("id",runId).maybeSingle():null;
      if(!recordedTask||recordedTask.id!==task.id||recordedTask.status!=="failed"||!recordedRun||recordedRun.error||!recordedRun.data||recordedRun.data.status!=="failed"||
        recordedRun.data.worker_id!==workerId)return {status:"failure_unconfirmed" as const,...scope};
      return {status:"failed" as const,...scope};
    }catch{return {status:"failure_unconfirmed" as const,...scope};}
  }
}


// Independent review of the *renewed* draft only, never a third attempt of either
// historical pilot. Reuse the same bounded source acquisition, free provider,
// durable task/run and atomic finalizer; no learning review or publication writes.
// Lazy import avoids a runtime import cycle with the existing continuity monitor.
async function renewalRows(){
  const {readSpecialistRows}=await import("@/lib/syntia-specialist-research");
  const rows=await readSpecialistRows();
  const candidate=rows&&verifySreRenewalReceipt(rows);
  if(!rows||!candidate)return rows;
  // The official-source snapshot alone cannot reveal a conflicting nonofficial
  // event or an unrelated mirror. Check the fixed, verified identity/hash/key
  // across the project without exposing contents or relaxing existing boundaries.
  const db=createAdminSupabase();
  const identity="source_hash.eq."+String(candidate.event.source_hash)+",canonical_memory_key.eq."+String(candidate.event.canonical_memory_key);
  const [events,mirrors]=await Promise.all([
    db.from("agi_learning_events").select("id",{count:"exact"}).eq("project_id",PROJECT).or(identity).limit(2),
    db.from("agi_memory_mirror").select("id",{count:"exact",head:true}).eq("project_id",PROJECT).or(identity),
  ]);
  if(events.error||mirrors.error||events.count!==1||events.data?.length!==1||events.data[0]?.id!==candidate.event.id||mirrors.count!==0)return null;
  return rows;
}
type RenewalCandidate=NonNullable<ReturnType<typeof verifySreRenewalReceipt>>;
const renewalHasTime=(candidate:RenewalCandidate,now=Date.now())=>Date.parse(String(candidate.event.expires_at))>now+60_000;

export async function readSreRenewalReview(){
  const stopped=(status:"disabled"|"proposal_not_eligible"|"unavailable"|"unconfirmed"|"failed"|"not_started",can_start=false)=>({status,can_start,...scope});
  try{
    const task=await readExistingTask(SRE_RENEWAL_REVIEW_KEY);
    if(!task){
      if(!configured())return stopped("disabled");
      const rows=await renewalRows();
      if(!rows)return stopped("unavailable");
      const candidate=verifySreRenewalReceipt(rows);
      return candidate&&renewalHasTime(candidate)?stopped("not_started",true):stopped("proposal_not_eligible");
    }
    const {data:runs,error,count}=await createAdminSupabase().from("agi_runs").select(runProjection,{count:"exact"})
      .eq("project_id",PROJECT).eq("task_id",task.id).limit(2);
    if(error||count!==1||runs?.length!==1||!runs[0])return stopped("unconfirmed");
    const run=runs[0];
    if(task.status==="failed")return stopped(run.status==="failed"&&
      task.agi_id==="syntia"&&run.agi_id==="syntia"&&task.attempt_count===1&&task.max_attempts===1&&run.attempt===1?"failed":"unconfirmed");
    if(task.status!=="completed")return stopped("unconfirmed");
    const rows=await renewalRows();
    if(!rows)return stopped("unconfirmed");
    const now=Date.now(),verified=verifySreRenewalReviewRun(rows,task,run,now);
    if(!verified)return stopped("unconfirmed");
    // Read-only contrast of the exact observed evidence: no new execution or source observation.
    const semantic_correction=verifySreRenewalSemanticCorrection(rows,task,run,now);
    return {...verified,can_start:false as const,semantic_correction};
  }catch{return stopped("unavailable");}
}

/** Only the fixed same-origin Owner AAL2 route can call this; never the Cron. */
export async function runOwnerSreRenewalReview(ownerId:string){
  const stopped=(status:string)=>({status,can_start:false as const,...scope});
  if(!configured())return stopped("disabled");
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ownerId))return stopped("owner_required");
  const sb=createAdminSupabase(),rpc=sb as unknown as RpcDb;
  const existing=await readExistingTask(SRE_RENEWAL_REVIEW_KEY);
  if(existing)return stopped("already_reserved");
  const rows=await renewalRows();
  const candidate=rows&&verifySreRenewalReceipt(rows);
  if(!candidate||!renewalHasTime(candidate))return stopped("proposal_not_eligible");
  const proposalId=String(candidate.event.id),input=renewalReviewInput(candidate);
  const current=async()=>{
    const latestRows=await renewalRows();
    const latest=latestRows&&verifySreRenewalReceipt(latestRows);
    if(!latestRows||!latest||!configured()||!renewalHasTime(latest)||
      reviewHash(renewalReviewInput(latest))!==reviewHash(input))return null;
    return {rows:latestRows,candidate:latest};
  };
  await assertAgiBacklogReviewed(PROJECT);
  const [agents,queue,actions]=await Promise.all([
    sb.from("agi_agents").select("agi_id,allow_actions",{count:"exact"}).eq("project_id",PROJECT).limit(17),
    sb.from("agi_tasks").select("id",{count:"exact",head:true}).eq("project_id",PROJECT).in("status",["queued","pending","working"]),
    sb.from("agi_action_queue").select("id",{count:"exact",head:true}).eq("project_id",PROJECT).in("status",[...AGI_QUEUE_BLOCKING_STATUSES]),
  ]);
  if(agents.error||queue.error||actions.error||agents.count!==16||agents.data?.length!==16||
    agents.data.some(a=>a.allow_actions!==false)||!agents.data.some(a=>a.agi_id==="syntia")||
    queue.count!==0||actions.count!==0||!await current())return stopped("preflight_blocked");
  const workerId="hocker-one-unified:"+(process.env.VERCEL_REGION||"unknown")+":"+randomUUID(),now=new Date().toISOString();
  const {data:task,error:reserveError}=await sb.from("agi_tasks").insert({
    project_id:PROJECT,agi_id:"syntia",assigned_to:"syntia",
    title:"SYNTIA · revisión independiente de la renovación Google SRE",details:"Contraste orientativo de la propuesta renovada con el documento y pasajes exactos; no aprueba ni publica.",
    task_type:"analysis",priority:"normal",status:"working",input,
    payload:{source:"syntia-specialist-renewal-review-v1",trigger:"owner_aal2_renewal_review",no_auto_dispatch:true,no_external_actions:true},
    output:{},evidence:[],created_by:ownerId,requires_approval:false,write_policy:"draft_only",
    attempt_count:1,max_attempts:1,idempotency_key:SRE_RENEWAL_REVIEW_KEY,locked_at:now,lock_owner:workerId,started_at:now,last_heartbeat_at:now,
  }).select("id").single();
  if(reserveError||!task)return stopped(reserveError?.code==="23505"?"already_reserved":"reservation_unconfirmed");
  let runId:string|null=null,phase:"starting"|"running"|"completing"="starting";
  let source:ReturnType<typeof renewalReviewSource>|null=null;
  try{
    const started=await rpc.rpc<Array<{run_id:string}>>("start_serverless_agi_execution",{
      p_task_id:task.id,p_project_id:PROJECT,p_agi_id:"syntia",p_worker_id:workerId,p_provider:SRE_PROVIDER,p_model:CF_FREE_MODEL,
      p_input:input,p_trace_id:randomUUID(),p_attempt:1,
    });
    runId=started.data?.[0]?.run_id??null;
    if(started.error||!runId)return stopped("start_unconfirmed");
    phase="running";
    const fetched=await fetchSreEvidence();
    source=renewalReviewSource(fetched);
    const latest=await current();
    if(!latest||!verifyRenewalReviewSource(latest.candidate,source))throw Error("SYNTIA_RENEWAL_SOURCE_OR_STATE_UNVERIFIED");
    const system=buildCanonicalProfilePrompt(requireCanonicalAgi("syntia"))+SYNTIA_ADVISORY_INSTRUCTIONS;
    const modelInput=JSON.stringify({proposal:latest.candidate.event.learning_summary,excerpts:fetched.excerpts});
    if(system.length+modelInput.length>CF_MAX_INPUT_CHARS)throw Error("SYNTIA_PILOT_INPUT_TOO_LARGE");
    const messages=[{role:"system" as const,content:system},{role:"user" as const,content:modelInput}];
    const result=await cloudflareWorkersAiProvider.complete({messages,timeout_ms:20_000,free_only:true,tools:[],web_search:false});
    if(result.provider!==SRE_PROVIDER||result.route!==SRE_PROVIDER||result.model!==CF_FREE_MODEL||
      (result.tool_calls??[]).length!==0)throw Error("SYNTIA_PILOT_ADVISORY_ROUTE");
    const inspected=inspectSyntiaAssessment(result.text);
    if(!inspected.ok)throw Error(inspected.code);
    const output={kind:"syntia_specialist_renewal_review_v1",proposal_id:proposalId,proposal_digest:candidate.digest,receipt_hash:candidate.receipt_hash,
      source,assessment:inspected.assessment,provider:result.provider,model:result.model,usage:result.usage,
      model_response_sha256:reviewHash(result.text),model_input_sha256:reviewHash(messages),
      no_paid_fallback:true,model_tools_executed:0,external_writes_executed:false,published:false,approved:false};
    const resultHash=reviewHash(output);
    const evidence=[{kind:"verified_syntia_specialist_renewal_review_v1",task_id:task.id,run_id:runId,worker_id:workerId,
      proposal_digest:candidate.digest,receipt_hash:candidate.receipt_hash,source_sha256:source.document_sha256,input_sha256:reviewHash(input),output_sha256:resultHash,
      model_input_sha256:output.model_input_sha256,model_response_sha256:output.model_response_sha256}];
    const final=await current();
    if(!final||!verifySreRenewalReviewRun(final.rows,{id:task.id,project_id:PROJECT,agi_id:"syntia",status:"completed",idempotency_key:SRE_RENEWAL_REVIEW_KEY,created_by:ownerId,
      attempt_count:1,max_attempts:1,input,output,result_hash:resultHash,evidence},{id:runId,task_id:task.id,project_id:PROJECT,agi_id:"syntia",status:"completed",
      worker_id:workerId,provider:SRE_PROVIDER,model:CF_FREE_MODEL,attempt:1,input,output,result_hash:resultHash,evidence},Date.now()))
      throw Error("SYNTIA_RENEWAL_REVIEW_EVIDENCE_INVALID");
    phase="completing";
    const ended=await rpc.rpc<Array<{run_id:string;result_hash:string}>>("complete_serverless_agi_execution",{
      p_task_id:task.id,p_worker_id:workerId,p_run_id:runId,p_output:output,p_evidence:evidence,p_result_hash:resultHash,
    });
    const completed=ended.data?.[0];
    if(ended.error||!completed||completed.run_id!==runId||completed.result_hash!==resultHash)return stopped("completion_unconfirmed");
    const persisted=await readSreRenewalReview();
    return stopped(persisted.status);
  }catch(error){
    const uncertain=pilotUncertainStatus(phase);
    if(uncertain)return stopped(uncertain);
    const reason=error instanceof Error&&/^SYNTIA_[A-Z_]+$/.test(error.message)?error.message:"SYNTIA_RENEWAL_REVIEW_FAILED";
    try{
      const failureProof=[{kind:"syntia_specialist_renewal_review_failure",task_id:task.id,run_id:runId,worker_id:workerId,
        proposal_digest:candidate.digest,receipt_hash:candidate.receipt_hash,source_sha256:source?.document_sha256??null}];
      const failed=await rpc.rpc("fail_agi_task",{p_task_id:task.id,p_worker_id:workerId,p_error:reason,p_evidence:failureProof});
      if(failed.error)return stopped("failure_unconfirmed");
      if(runId){
        const {error:runError}=await sb.from("agi_runs").update({status:"failed",output:{ok:false,approved:false,published:false},error:reason,
          result_hash:null,finished_at:new Date().toISOString()}).eq("id",runId).eq("status","running").eq("worker_id",workerId);
        if(runError)return stopped("failure_unconfirmed");
      }
      const recordedTask=await readExistingTask(SRE_RENEWAL_REVIEW_KEY);
      const recordedRun=runId?await sb.from("agi_runs").select("id,status,worker_id").eq("project_id",PROJECT).eq("id",runId).maybeSingle():null;
      if(!recordedTask||recordedTask.id!==task.id||recordedTask.status!=="failed"||!recordedRun||recordedRun.error||!recordedRun.data||recordedRun.data.status!=="failed"||recordedRun.data.worker_id!==workerId)return stopped("failure_unconfirmed");
      return stopped("failed");
    }catch{return stopped("failure_unconfirmed");}
  }
}
