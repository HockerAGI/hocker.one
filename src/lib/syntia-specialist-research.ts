import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { createAdminSupabase } from "@/lib/supabase-admin";
import { runScheduledSyntiaReviewPilot } from "@/lib/syntia-review-pilot";
import { submitSyntiaMemoryProposal } from "@/lib/syntia-memory-write-gate";
import { fetchSreEvidence, reviewHash } from "@/lib/syntia-review-pilot-contract";
import { buildSpecialistStatus, buildCuratedProposals, pickUnseenProposals, findSreRenewalCandidate, buildSreRenewalDraft, describeSyntiaSourceRefresh, SPECIALIST_PROJECT } from "@/lib/syntia-specialist-evidence";

const EVENT_CAP=200;
const RELATED_CAP=400;
type Row=Record<string,unknown>;
type Snapshot=ReturnType<typeof buildSpecialistStatus>&{sre_renewal_ready:boolean;source_refresh:ReturnType<typeof describeSyntiaSourceRefresh>};
type ResearchRows=Parameters<typeof buildSpecialistStatus>[0];
type Unavailable={ok:false;reason:"unavailable"|"unsupported_project";authorizes_actions:false;certifies_expertise:false};
const unavailable=(reason:Unavailable["reason"]):Unavailable=>({ok:false,reason,authorizes_actions:false,certifies_expertise:false});

/** Same project-scoped existing records, never a second memory store. No partial snapshot is called current. */
export async function readSpecialistRows():Promise<ResearchRows|null>{
  try{
    const db=createAdminSupabase();
    const {data:events,error,count}=await db.from("agi_learning_events")
      .select("id,project_id,source_agi_id,source_agi_name,source_module,source_type,source_name,source_url,official_source,source_hash,semantic_hash,canonical_memory_key,risk_level,action_scope,requires_owner_approval,valid_from,learning_title,submitted_by,applies_to_agi_ids,suggested_targets,contains_sensitive_data,status,created_at,reviewed_at,reviewed_by,expires_at,evidence,learning_summary,learning_category,update_type,confidence_score,freshness_score,prevents_error,retention_tier,source_platform,client_id,brand_id,campaign_id,content_id,profile_id,error_pattern,recommended_action,sensitive_data_note,applies_to_modules",{count:"exact"})
      .eq("project_id",SPECIALIST_PROJECT).eq("official_source",true).limit(EVENT_CAP+1);
    if(error||!events||count!==events.length||events.length>EVENT_CAP)return null;
    const ids=events.map(row=>row.id);
    if(ids.some(id=>typeof id!=="string"))return null;
    const reviews:Row[]=[],memories:Row[]=[];
    for(let i=0;i<ids.length;i+=40){
      const group=ids.slice(i,i+40);
      const [r,m]=await Promise.all([
        db.from("agi_learning_reviews").select("id,project_id,learning_event_id,reviewer_agi_id,reviewer_role,decision,created_at,policy_notes",{count:"exact"})
          .eq("project_id",SPECIALIST_PROJECT).in("learning_event_id",group).limit(RELATED_CAP+1),
        db.from("agi_memory_mirror").select("id,project_id,learning_event_id,source_url,source_hash,canonical_memory_key,summary,target_agi_ids,active,safety_status,approved_by_nova,approved_by_syntia,valid_from,expires_at,memory_payload",{count:"exact"})
          .eq("project_id",SPECIALIST_PROJECT).in("learning_event_id",group).limit(RELATED_CAP+1),
      ]);
      if(r.error||m.error||!r.data||!m.data||r.count!==r.data.length||m.count!==m.data.length||r.data.length>RELATED_CAP||m.data.length>RELATED_CAP)return null;
      reviews.push(...r.data);memories.push(...m.data);
    }
    return {events,reviews,memories};
  }catch{return null;}
}
function renewalEnabled(){
  return process.env.VERCEL_ENV==="production"&&process.env.SYNTIA_CURATED_RESEARCH_INTAKE_ENABLED==="true";
}
export async function readSpecialistResearchStatus(projectId= SPECIALIST_PROJECT):Promise<Snapshot|Unavailable>{
  if(projectId!==SPECIALIST_PROJECT)return unavailable("unsupported_project");
  const rows=await readSpecialistRows();
  if(!rows)return unavailable("unavailable");
  const now=Date.now();
  try{
    return {...buildSpecialistStatus(rows,now),source_refresh:describeSyntiaSourceRefresh(rows,now),sre_renewal_ready:renewalEnabled()&&Boolean(findSreRenewalCandidate(rows,now))};
  }catch{return unavailable("unavailable");}
}

/** Owner AAL2 route only. One fixed predecessor, one official HTTPS observation,
 * one immutable successor draft. No model, task replay, cron or publication. */
export async function queueSreSpecialistRenewal(projectId= SPECIALIST_PROJECT){
  const scope={proposed:0,published:0,actions:0,external_writes:false,model_calls:0};
  const stopped=(reason:string)=>({ok:false,reason,...scope});
  if(projectId!==SPECIALIST_PROJECT)return stopped("unsupported_project");
  if(!renewalEnabled())return stopped("renewal_disabled");
  try{
    const before=await readSpecialistRows();
    if(!before)return stopped("renewal_status_unavailable");
    const candidate=findSreRenewalCandidate(before);
    if(!candidate)return stopped("renewal_not_eligible");
    const db=createAdminSupabase();
    // Check the fixed identity even if a conflicting row is not official.
    const existing=async()=>{
      const {data,error}=await db.from("agi_learning_events").select("id")
        .eq("project_id",SPECIALIST_PROJECT).eq("id",candidate.proposal_id).maybeSingle();
      if(error)throw Error("RENEWAL_STATUS_UNAVAILABLE");
      return Boolean(data);
    };
    if(await existing())return stopped("renewal_already_reserved");
    const source=await fetchSreEvidence();
    const observation={url:source.url,http_status:source.http_status,observed_at:source.observed_at,
      document_sha256:source.document_sha256,passages:source.excerpts.map(p=>({id:p.id,sha256:createHash("sha256").update(p.text).digest("hex")}))};
    // Re-read after the network request. If review/newer evidence intervened,
    // stop. The deterministic primary key prevents concurrent duplicate inserts.
    const after=await readSpecialistRows();
    if(!after)return stopped("renewal_status_unavailable");
    if(await existing())return stopped("renewal_already_reserved");
    const draft=buildSreRenewalDraft(after,observation);
    if(!draft||draft.proposal_id!==candidate.proposal_id)return stopped("renewal_source_or_state_unverified");
    const {proposal_id,...input}=draft;
    const result=await submitSyntiaMemoryProposal(input,randomUUID(),{fixedLearningEventId:proposal_id,immutableFixedId:true});
    if(result.ok!==true||result.status!=="pending_review"||"deduplicated" in result&&result.deduplicated)
      return stopped("renewal_result_unconfirmed");
    // Verify the exact persisted identity and receipt. No automatic repeat if
    // submission or its acknowledgement is uncertain.
    const {data:saved,error}=await db.from("agi_learning_events")
      .select("id,status,source_hash,canonical_memory_key,learning_title,learning_summary,expires_at,evidence")
      .eq("project_id",SPECIALIST_PROJECT).eq("id",proposal_id).maybeSingle();
    if(error||!saved||saved.status!=="pending_review"||saved.source_hash!==input.source_hash||
      saved.canonical_memory_key!==input.canonical_memory_key||saved.learning_title!==input.learning_title||saved.learning_summary!==input.learning_summary||
      Date.parse(saved.expires_at??"")!==Date.parse(input.expires_at)||
      reviewHash(saved.evidence)!==reviewHash(input.evidence))
      return stopped("renewal_result_unconfirmed");
    return {ok:true,...scope,proposed:1,proposal_id};
  }catch{return stopped("renewal_result_unconfirmed");}
}

/** Bounded initial curated research intake. Existing gate owns all inserts/audits.
 * No external fetch, model call, automatic review, publication, trigger or execution.
 * Treat any previously submitted event (including rejected/blocked) as consumed. */
export async function queueCuratedSpecialistResearch(projectId= SPECIALIST_PROJECT){
  const scope={published:0,actions:0,external_writes:false};
  if(projectId!==SPECIALIST_PROJECT)return {ok:false,reason:"unsupported_project",proposed:0,...scope};
  if(process.env.VERCEL_ENV!=="production"||process.env.SYNTIA_CURATED_RESEARCH_INTAKE_ENABLED!=="true")
    return {ok:false,reason:"intake_disabled",proposed:0,...scope};
  const now=Date.now(),proposals=buildCuratedProposals(now);
  if(!proposals.length)return {ok:true,proposed:0,remaining:0,...scope};
  const db=createAdminSupabase();
  const hashes=proposals.map(p=>p.source_hash),keys=proposals.map(p=>p.canonical_memory_key);
  const matchFixedSources=`source_hash.in.(${hashes.join(",")}),canonical_memory_key.in.(${keys.join(",")})`;
  const [events,memories]=await Promise.all([
    db.from("agi_learning_events").select("source_hash,canonical_memory_key",{count:"exact"}).eq("project_id",SPECIALIST_PROJECT)
      .or(matchFixedSources).limit(100),
    db.from("agi_memory_mirror").select("source_hash,canonical_memory_key",{count:"exact"}).eq("project_id",SPECIALIST_PROJECT)
      .or(matchFixedSources).limit(100),
  ]);
  if(events.error||memories.error||!events.data||!memories.data||events.count!==events.data.length||memories.count!==memories.data.length||events.data.length>=100||memories.data.length>=100)
    return {ok:false,reason:"deduplication_unavailable",proposed:0,...scope};
  const seen=new Set<string>();
  for(const row of [...events.data,...memories.data]){
    for(const p of proposals)if(row.source_hash===p.source_hash||row.canonical_memory_key===p.canonical_memory_key)seen.add(p.source_hash);
  }
  const selected=pickUnseenProposals(proposals,seen,3,now);
  let proposed=0,blocked=0,deduplicated=0;
  for(const item of selected){
    const {proposal_id,...draft}=item;
    const result=await submitSyntiaMemoryProposal(draft,randomUUID(),{fixedLearningEventId:proposal_id});
    if(result.ok===true&&result.status==="pending_review"&&!("deduplicated" in result&&result.deduplicated))proposed++;
    else if("deduplicated" in result&&result.deduplicated)deduplicated++;
    else blocked++;
  }
  return {ok:blocked===0,proposed,blocked,deduplicated,previously_seen:seen.size,
    remaining:proposals.filter(p=>!seen.has(p.source_hash)&&Date.parse(p.expires_at)>now).length-proposed-deduplicated,...scope};
}

export async function monitorSpecialistResearch(){
  const status=await readSpecialistResearchStatus();
  // Only public aggregate counts, not source notes, user content or credentials, in the existing cron's logs.
  console.info("SYNTIA_SPECIALIST_RESEARCH",JSON.stringify(status.ok?{checked_at:status.checked_at,attention_required:status.attention_required,counts:status.counts,complete_specialists:status.complete_specialists}:{ok:false,reason:status.reason}));
  const intake=process.env.SYNTIA_CURATED_RESEARCH_INTAKE_ENABLED==="true"&&status.ok
    ?await queueCuratedSpecialistResearch():{ok:false,reason:"intake_disabled_or_status_unavailable",proposed:0,actions:0,published:0};
  const advisory=status.ok&&intake.ok
    ?await runScheduledSyntiaReviewPilot().catch(()=>({status:"unavailable",approved:false,published:false}))
    :{status:"not_attempted",approved:false,published:false};
  console.info("SYNTIA_SPECIALIST_ADVISORY",JSON.stringify(advisory));
  return {advisory,status:status.ok?{ok:true,checked_at:status.checked_at,counts:status.counts,complete_specialists:status.complete_specialists,attention_required:status.attention_required}:status,intake};
}

