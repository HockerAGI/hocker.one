import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildSpecialistStatus, buildSyntiaSourceRefreshDrafts, describeSyntiaSourceRefresh, isReservedSreRenewalProposal, reservedSreReviewDenial, buildCuratedProposals, pickUnseenProposals, specialistProposalDigest, hasSpecialistSyntiaApproval, findSreRenewalCandidate, buildSreRenewalDraft, isReservedSreRenewalInput, verifySreRenewalReceipt, SRE_RENEWAL_PROPOSAL_ID } from "../src/lib/syntia-specialist-evidence.ts";
import { verifySreProposal } from "../src/lib/syntia-review-pilot-contract.ts";
import { HOCKER_AGI_IDS } from "../src/lib/hocker-agi-canon.ts";
const now=Date.parse("2026-12-21T18:40:00Z");
const p=buildCuratedProposals(now).find(p=>p.evidence.specialist_research.source_id==="sre-monitoring");
const event={...p,id:"event",project_id:"hocker-one",status:"approved",created_at:"2026-12-20T18:40:00Z",reviewed_at:"2026-12-21T12:00:00Z"};
const digest=specialistProposalDigest(event,now);
const review=(id,agi,role,actor,created_at,decision="approved")=>({id,project_id:"hocker-one",learning_event_id:"event",reviewer_agi_id:agi,reviewer_role:role,decision,created_at,policy_notes:{gate_actor:actor,version:"12.7H-1",reviewer_role_body_ignored:true,specialist_research_digest:digest,specialist_advisory_run_id:"fixture-run",specialist_advisory_result_hash:"a".repeat(64)}});
const syntia=review("syntia-review","syntia","reviewer","internal","2026-12-20T19:00:00Z");
const owner=review("owner-review","nova","owner","session_owner","2026-12-21T12:00:00Z");
const memory={id:"mirror",project_id:"hocker-one",learning_event_id:"event",source_url:p.source_url,source_hash:p.source_hash,summary:p.learning_summary,target_agi_ids:p.applies_to_agi_ids,active:true,safety_status:"safe",approved_by_nova:true,approved_by_syntia:true,valid_from:p.valid_from,expires_at:p.expires_at,memory_payload:{evidence:p.evidence,review_id:"owner-review",approved_by_actor:"session_owner",publication_gate_version:"12.7H-1"}};
const state=(records,at=now,agi="hostia",id="sre-monitoring")=>buildSpecialistStatus(records,at).specialists.find(x=>x.agi_id===agi).sources.find(x=>x.source_id===id).state;
const records={events:[event],reviews:[syntia,owner],memories:[memory]};
test("all canonical specialists have truthful missing state with no records",()=>{
 const status=buildSpecialistStatus({events:[],reviews:[],memories:[]},now);
 assert.deepEqual(status.specialists.map(x=>x.agi_id).sort(),[...HOCKER_AGI_IDS].sort());
 assert.equal(status.complete_specialists,0);assert.equal(status.counts.current,0);assert.ok(status.counts.missing>0);
 assert.equal(status.authorizes_actions,false);assert.equal(status.certifies_expertise,false);
});
test("requires independent SYNTIA decision plus subsequent Owner AAL2 publication tied to exact safe active memory",()=>{
 assert.equal(state(records),"current");
 assert.equal(hasSpecialistSyntiaApproval({...event,status:"pending_review"},[syntia],now),true);
 assert.equal(hasSpecialistSyntiaApproval({...event,learning_summary:"Changed after review"},[syntia],now),false);
 assert.equal(hasSpecialistSyntiaApproval(event,[owner],now),false);
 assert.equal(hasSpecialistSyntiaApproval(event,[{...syntia,policy_notes:{...syntia.policy_notes,specialist_advisory_run_id:null}}],now),false);
 assert.equal(state({...records,reviews:[syntia,{...owner,policy_notes:{...owner.policy_notes,specialist_advisory_result_hash:"b".repeat(64)}}]}),"unverified");
 assert.equal(state({...records,reviews:[owner]}),"unverified");
 assert.equal(state({...records,reviews:[syntia]}),"unverified");
 assert.equal(state({...records,reviews:[syntia,{...owner,policy_notes:{...owner.policy_notes,gate_actor:"owner"}}]}),"unverified");
 assert.equal(state({...records,memories:[{...memory,active:false}]}),"unverified");
 assert.equal(state({...records,memories:[{...memory,source_hash:"different"}]}),"unverified");
 assert.equal(state({...records,memories:[{...memory,summary:"different"}]}),"unverified");
 assert.equal(state({...records,memories:[{...memory,memory_payload:{...memory.memory_payload,evidence:{}}}]}),"unverified");
 assert.equal(state({...records,memories:[{...memory,memory_payload:{...memory.memory_payload,review_id:"different"}}]}),"unverified");
 assert.equal(state({...records,memories:[{...memory,target_agi_ids:["nova"]}]}),"unverified");
 assert.equal(state(records,Date.parse("2026-12-29T18:00:00Z")),"stale");
});
test("specialist receipts never attest unsafe or changed authorization metadata",()=>{
 const safe={...event,contains_sensitive_data:false};
 assert.ok(specialistProposalDigest(safe,now));
 for(const patch of [
  {contains_sensitive_data:true},{contains_sensitive_data:null},{contains_sensitive_data:undefined},
  {source_agi_id:"nova"},{source_agi_id:undefined},{requires_owner_approval:false},{requires_owner_approval:undefined},
  {action_scope:"execution"},{action_scope:undefined},
 ]){
  const changed={...safe,...patch};
  assert.equal(specialistProposalDigest(changed,now),null,JSON.stringify(patch));
  assert.equal(hasSpecialistSyntiaApproval({...changed,status:"pending_review"},[syntia],now),false);
  assert.equal(state({...records,events:[changed]}),"unverified");
  assert.equal(state({...records,events:[{...changed,status:"pending_review"}]}),"unverified");
 }
});
test("published specialist memory must preserve exactly the reviewed target list",()=>{
 assert.equal(state({...records,memories:[{...memory,target_agi_ids:[...memory.target_agi_ids].reverse()}]}),"current");
 for(const targets of [
  [...memory.target_agi_ids,"unapproved-target"],
  [...memory.target_agi_ids,memory.target_agi_ids[0]],
  memory.target_agi_ids.filter(x=>x!=="nova"), 
  ["hostia"],
 ]){
  if(targets.length===memory.target_agi_ids.length&&targets.every(x=>memory.target_agi_ids.includes(x)))continue;
  assert.equal(state({...records,memories:[{...memory,target_agi_ids:targets}]}),"unverified",JSON.stringify(targets));
 }
});
test("latest pending/rejected event cannot be hidden by historical approved evidence; wrong project and URL never qualify",()=>{
 const next={...event,id:"later",status:"pending_review",created_at:"2026-12-21T17:00:00Z"};
 assert.equal(state({...records,events:[event,next]}),"pending");
 assert.equal(state({...records,events:[event,{...next,status:"rejected"}]}),"rejected");
 assert.equal(state({...records,events:[{...event,source_url:"https://evil.example/"}]}),"missing");
 assert.equal(state({...records,events:[{...event,project_id:"other"}]}),"missing");
 assert.equal(state({...records,events:[{...event,evidence:{}}]}),"unverified");
 assert.equal(state({...records,reviews:[syntia,owner,{...syntia,id:"late-reject",decision:"rejected",created_at:"2026-12-21T16:00:00Z"}]}),"unverified");
});
test("curated research is real dated proposal material, covers 16 AGIs, never requeues a consumed proposal",()=>{
 const proposals=buildCuratedProposals(now);
 assert.equal(new Set(proposals.flatMap(x=>x.applies_to_agi_ids)).size,16);
 assert.equal(new Set(proposals.map(x=>x.source_hash)).size,proposals.length);
 assert.equal(new Set(proposals.map(x=>x.proposal_id)).size,proposals.length);
 assert.deepEqual(proposals.map(x=>x.proposal_id),buildCuratedProposals(now+1000).map(x=>x.proposal_id));
 assert.ok(proposals.every(x=>x.official_source&&x.requires_owner_approval&&x.action_scope==="recommendation"&&!x.evidence.specialist_research.approved));
 const selected=pickUnseenProposals(proposals,new Set([proposals[0].source_hash]),3,now);
 assert.equal(selected.length,3);assert.ok(selected.every(x=>x.source_hash!==proposals[0].source_hash));
 assert.equal(pickUnseenProposals(proposals,new Set(),3,Date.parse("2027-02-01")).length,0);
});

test("expired pending review becomes due without authorizing submission or publication",()=>{
 const pending={...event,status:"pending_review"};
 const cutoff=Date.parse(pending.expires_at);
 const data={events:[pending],reviews:[],memories:[]};
 const before=buildSpecialistStatus(data,cutoff-1);
 const at=buildSpecialistStatus(data,cutoff);
 assert.equal(state(data,cutoff-1),"pending");
 assert.equal(state(data,cutoff),"stale");
 assert.equal(before.renewal_plan.sources.length,0);
 assert.equal(at.renewal_plan.sources.length,1);
 const renewal=at.renewal_plan.sources[0];
 assert.equal(renewal.source_id,"sre-monitoring");
 assert.deepEqual(renewal.assignments.map(x=>x.agi_id).sort(),[...p.applies_to_agi_ids].sort());
 assert.ok(renewal.assignments.every(x=>x.reason==="expired_pending_review"&&x.due_at===pending.expires_at));
 assert.equal(at.renewal_plan.requires_new_observation,true);
 assert.equal(at.renewal_plan.authorizes_submission,false);
 assert.equal(at.renewal_plan.authorizes_publication,false);
 const hostia=at.specialists.find(x=>x.agi_id==="hostia").sources.find(x=>x.source_id==="sre-monitoring");
 assert.equal(hostia.ready_for_owner,false);
});
test("missing, malformed, rejected, blocked and inconsistent review never become renewal candidates",()=>{
 const cutoff=Date.parse(p.expires_at);
 const invalids=[
  {...event,status:"pending_review",evidence:{}},
  {...event,status:"pending_review",expires_at:"bad"},
  {...event,status:"pending_review",created_at:null},
  {...event,status:"pending_review",created_at:new Date(cutoff+1).toISOString()},
  {...event,status:"pending_review",source_hash:"invalid"},
  {...event,status:"pending_review",applies_to_agi_ids:["hostia","unknown"]},
  {...event,status:"rejected"},
  {...event,status:"blocked"},
 ];
 for(const candidate of invalids){
  const status=buildSpecialistStatus({events:[candidate],reviews:[],memories:[]},cutoff);
  assert.equal(status.renewal_plan.sources.length,0);
  assert.equal(status.counts.stale,0);
 }
 const conflicting={...syntia,decision:"rejected"};
 const status=buildSpecialistStatus({events:[{...event,status:"pending_review"}],reviews:[conflicting],memories:[]},cutoff);
 assert.equal(status.renewal_plan.sources.length,0);
 assert.equal(status.specialists.find(x=>x.agi_id==="hostia").sources.find(x=>x.source_id==="sre-monitoring").state,"unverified");
 assert.equal(buildSpecialistStatus({events:[],reviews:[],memories:[]},cutoff).renewal_plan.sources.length,0);
});
test("verified expired approved source renews once per source; fresh revision supersedes old evidence",()=>{
 const cutoff=Date.parse(p.expires_at);
 const status=buildSpecialistStatus(records,cutoff);
 assert.equal(status.renewal_plan.sources.length,1);
 assert.ok(status.renewal_plan.sources[0].assignments.every(x=>x.reason==="expired_approved_memory"));
 const consulted_at=new Date(cutoff+1000).toISOString();
 const expires_at=new Date(cutoff+7*86400000+1000).toISOString();
 const next={...event,id:"fresh",status:"pending_review",created_at:consulted_at,expires_at,source_hash:"c".repeat(64),
  evidence:{specialist_research:{...p.evidence.specialist_research,consulted_at,revision:"fresh document observation"}}};
 const newer=buildSpecialistStatus({...records,events:[event,next]},cutoff+2000);
 assert.equal(newer.renewal_plan.sources.length,0);
 assert.equal(state({...records,events:[event,next]},cutoff+2000),"pending");
 const rejected=buildSpecialistStatus({...records,events:[event,{...next,status:"rejected"}]},cutoff+2000);
 assert.equal(rejected.renewal_plan.sources.length,0);
 assert.equal(state({...records,events:[event,{...next,status:"rejected"}]},cutoff+2000),"rejected");
});
test("initial pilot and consumed proposal identities remain unchanged",()=>{
 const proposals=buildCuratedProposals(now);
 const ids=proposals.slice(0,3).map(x=>x.proposal_id);
 assert.deepEqual(ids,["60e726a3-95d0-522e-8005-a4260d893c0d","edf1aeb5-f239-5e82-8c47-6fe0ed8fdd52","00d9da3c-d8c6-5b5f-8592-1b28c006f509"]);
});
test("renewal plan excludes a fresher assignment and does not preserve expired owner readiness",()=>{
 const cutoff=Date.parse(p.expires_at);
 const pending={...event,status:"pending_review"};
 const ready=buildSpecialistStatus({events:[pending],reviews:[syntia],memories:[]},cutoff-1);
 assert.equal(ready.specialists.find(x=>x.agi_id==="hostia").sources.find(x=>x.source_id==="sre-monitoring").ready_for_owner,true);
 const expired=buildSpecialistStatus({events:[pending],reviews:[syntia],memories:[]},cutoff);
 assert.equal(expired.specialists.find(x=>x.agi_id==="hostia").sources.find(x=>x.source_id==="sre-monitoring").ready_for_owner,false);
 const consulted_at=new Date(cutoff+1000).toISOString();
 const newer={...pending,id:"fresh-hostia",applies_to_agi_ids:["hostia"],created_at:consulted_at,
  expires_at:new Date(cutoff+7*86400000+1000).toISOString(),source_hash:"d".repeat(64),
  evidence:{specialist_research:{...p.evidence.specialist_research,consulted_at,revision:"new Hostia observation"}}};
 const grouped=buildSpecialistStatus({events:[pending,newer],reviews:[syntia],memories:[]},cutoff+2000);
 assert.equal(grouped.renewal_plan.source_count,1);
 assert.deepEqual(grouped.renewal_plan.sources[0].assignments.map(x=>x.agi_id).sort(),p.applies_to_agi_ids.filter(x=>x!=="hostia").sort());
 assert.equal(state({events:[pending,newer],reviews:[syntia],memories:[]},cutoff+2000),"pending");
});


// Fixed first renewal: fixture timestamps/hashes model the boundary, not live evidence.
const originalSre={...p,id:p.proposal_id,status:"pending_review",created_at:"2026-12-20T18:40:00Z"};
const due=Date.parse(originalSre.expires_at);
const renewalRows={events:[originalSre],reviews:[],memories:[]};
const observation={url:p.source_url,http_status:200,observed_at:new Date(due+1000).toISOString(),
 document_sha256:"59b5a725916658fd26a0e7feff813f4854be46e878e0bf19ec7f040a71314143",
 passages:[{id:"dependencies",sha256:"d77697bd38342c38e0b99be9b86569fce5dd61c368288b1847ae5fd5b5c84be1"},{id:"resources",sha256:"1f742991a9384b482c438503252826bec9ffb5c4861abafc55bd50d3ef83f3a6"}]};
test("fixed SRE renewal waits for expiry and preserves predecessor and both pilots",()=>{
 const before=structuredClone(renewalRows);
 assert.equal(findSreRenewalCandidate(renewalRows,due-1),null);
 assert.equal(buildSreRenewalDraft(renewalRows,observation,due-1),null);
 const candidate=findSreRenewalCandidate(renewalRows,due);
 assert.ok(candidate);
 const draft=buildSreRenewalDraft(renewalRows,observation,due+2000);
 assert.ok(draft);
 assert.equal(draft.proposal_id,candidate.proposal_id);
 assert.notEqual(draft.proposal_id,originalSre.id);
 assert.notEqual(draft.canonical_memory_key,originalSre.canonical_memory_key);
 assert.notEqual(draft.source_hash,originalSre.source_hash);
 assert.equal(draft.valid_from,observation.observed_at);
 assert.ok(Date.parse(draft.expires_at)>due);
 assert.equal(Date.parse(draft.expires_at)-Date.parse(draft.valid_from),Date.parse(p.expires_at)-Date.parse(p.valid_from));
 assert.equal(draft.evidence.specialist_research.approved,false);
 assert.equal(draft.requires_owner_approval,true);
 assert.equal(draft.action_scope,"recommendation");
 assert.ok(isReservedSreRenewalInput(draft));
 assert.ok(isReservedSreRenewalInput({canonical_memory_key:"  "+draft.canonical_memory_key}));
 assert.ok(isReservedSreRenewalInput({canonical_memory_key:[draft.canonical_memory_key]}));
 assert.ok(isReservedSreRenewalInput({canonical_memory_key:[[draft.canonical_memory_key]]}));
 assert.ok(isReservedSreRenewalInput({submitted_by:[" specialist-sre-renewal-v1 "]}));
 assert.ok(isReservedSreRenewalInput({canonical_memory_key:{toString:"invalid"}}));
 assert.equal(isReservedSreRenewalInput({canonical_memory_key:["normal.proposal"],submitted_by:["operator"]}),false);
 assert.ok(isReservedSreRenewalInput({evidence:{specialist_research:{renewal:null}}}));
 assert.equal(isReservedSreRenewalInput(originalSre),false);
 assert.deepEqual(draft.applies_to_agi_ids,[...p.applies_to_agi_ids].sort());
 assert.ok(specialistProposalDigest({...draft,id:draft.proposal_id,created_at:new Date(due+2000).toISOString()},due+2000));
 assert.equal(hasSpecialistSyntiaApproval({...draft,id:draft.proposal_id,created_at:new Date(due+2000).toISOString()},[],due+2000),false);
 assert.equal(verifySreProposal({...draft,id:draft.proposal_id,status:"pending_review",created_at:new Date(due+2000).toISOString()},due+2000),null);
 assert.deepEqual(renewalRows,before);
 assert.doesNotMatch(draft.learning_summary,/cuatro|tráfico|disponibilidad/i);
 const changedObservation={...observation,observed_at:new Date(due+1500).toISOString()};
 const another=buildSreRenewalDraft(renewalRows,changedObservation,due+2000);
 assert.equal(another.proposal_id,draft.proposal_id);
 assert.equal(another.canonical_memory_key,draft.canonical_memory_key);
 assert.notEqual(another.source_hash,draft.source_hash);
});
test("renewal rejects consumed, altered, reviewed, mirrored or superseded predecessors",()=>{
 const candidate=findSreRenewalCandidate(renewalRows,due+2000);
 for(const overrides of [{id:"wrong"},{canonical_memory_key:"changed"},{source_hash:"b".repeat(64)},{learning_summary:"changed"},{status:"approved"},{status:"rejected"},{expires_at:new Date(due+5000).toISOString()},{risk_level:"low"},{action_scope:"autonomous"},{requires_owner_approval:false},{submitted_by:"changed"},{valid_from:new Date(due-5000).toISOString()},{applies_to_agi_ids:[]}]){
   assert.equal(findSreRenewalCandidate({...renewalRows,events:[{...originalSre,...overrides}]},due+2000),null);
 }
 assert.equal(findSreRenewalCandidate({...renewalRows,reviews:[{project_id:"hocker-one",learning_event_id:originalSre.id}]},due+2000),null);
 assert.equal(findSreRenewalCandidate({...renewalRows,memories:[{project_id:"hocker-one",learning_event_id:originalSre.id}]},due+2000),null);
 for(const status of ["pending_review","rejected","blocked"]){
   assert.equal(findSreRenewalCandidate({...renewalRows,events:[originalSre,{...originalSre,id:candidate.proposal_id,status,created_at:new Date(due+1000).toISOString()}]},due+2000),null);
 }
 assert.equal(findSreRenewalCandidate({...renewalRows,events:[originalSre,{...originalSre,id:"newer",created_at:new Date(due+1000).toISOString()}]},due+2000),null);
});
test("renewal requires a new exact independently reviewed revision, never a changed source by keyword alone",()=>{
 for(const change of [{url:"https://example.com/"},{http_status:302},{document_sha256:"c".repeat(64)},{observed_at:new Date(due-1).toISOString()},{observed_at:new Date(due+3000).toISOString()},{passages:[]},{passages:[observation.passages[0],observation.passages[0]]},{passages:[{...observation.passages[0],sha256:"d".repeat(64)},observation.passages[1]]}]){
   assert.equal(buildSreRenewalDraft(renewalRows,{...observation,...change},due+2000),null);
 }
 assert.equal(buildSreRenewalDraft(renewalRows,observation,due+62000),null);
});

const persistForRenewalReview=(draft,created_at)=>({...draft,id:draft.proposal_id,status:"pending_review",created_at,
 reviewed_at:null,reviewed_by:null,contains_sensitive_data:false,source_agi_name:"SYNTIA",source_module:"syntia-memory-write-gate",
 source_platform:null,client_id:null,brand_id:null,campaign_id:null,content_id:null,profile_id:null,error_pattern:null,recommended_action:null,sensitive_data_note:null,applies_to_modules:[],
 semantic_hash:createHash("sha256").update([draft.learning_title,draft.learning_summary,draft.update_type,draft.applies_to_agi_ids].map(x=>typeof x==="string"?x.trim().toLowerCase():JSON.stringify(x??null)).join("|")).digest("hex")});
const reviewPredecessor=persistForRenewalReview(p,"2026-12-21T08:48:46.110Z");
const reviewDraft=buildSreRenewalDraft({events:[reviewPredecessor],reviews:[],memories:[]},observation,due+2000);
const reviewSuccessor=persistForRenewalReview(reviewDraft,new Date(due+2000).toISOString());
const reviewRows={events:[reviewPredecessor,reviewSuccessor],reviews:[],memories:[]};
const reviewNow=due+36*60_000;
test("reconstructs only the exact unreviewed renewal at its creation, not a new observation",()=>{
 const before=structuredClone(reviewRows),receipt=verifySreRenewalReceipt(reviewRows,reviewNow);
 assert.ok(receipt);assert.equal(receipt.event.id,reviewSuccessor.id);assert.equal(receipt.event.id,SRE_RENEWAL_PROPOSAL_ID);
 assert.equal(receipt.digest,specialistProposalDigest(reviewSuccessor,reviewNow));
 assert.equal(receipt.predecessor_id,reviewPredecessor.id);
 assert.equal(receipt.predecessor_digest,specialistProposalDigest(reviewPredecessor,reviewNow));
 assert.equal(receipt.document_sha256,observation.document_sha256);
 assert.deepEqual(receipt.passages,observation.passages);assert.equal(receipt.observed_at,observation.observed_at);
 assert.match(receipt.receipt_hash,/^[a-f0-9]{64}$/);
 const reordered=JSON.parse(JSON.stringify(reviewRows,(_k,value)=>value&&typeof value==="object"&&!Array.isArray(value)?Object.fromEntries(Object.entries(value).sort(([a],[b])=>b.localeCompare(a))):value));
 assert.equal(verifySreRenewalReceipt(reordered,reviewNow).receipt_hash,receipt.receipt_hash);
 assert.deepEqual(reviewRows,before);assert.equal(verifySreProposal(reviewSuccessor,reviewNow),null);
 assert.equal(verifySreRenewalReceipt(reviewRows,Date.parse(reviewSuccessor.expires_at)),null);
 assert.equal(verifySreRenewalReceipt(reviewRows,due+999),null);
});
test("rejects a mutated receipt, predecessor, scope metadata or later/conflicting evidence",()=>{
 const mutate=f=>{const changed=structuredClone(reviewRows);f(changed.events[1],changed);assert.equal(verifySreRenewalReceipt(changed,reviewNow),null);};
 for(const key of ["learning_title","learning_summary","source_hash","semantic_hash","canonical_memory_key","source_agi_id","source_agi_name","source_module","source_type","source_name","source_url","learning_category","submitted_by","risk_level","action_scope","valid_from","expires_at","update_type","retention_tier","created_at","project_id","source_platform","client_id","brand_id","campaign_id","content_id","profile_id","error_pattern","recommended_action","sensitive_data_note"])
   mutate(e=>e[key]="tampered");
 for(const key of ["official_source","requires_owner_approval"])mutate(e=>e[key]=false);
 for(const key of ["contains_sensitive_data","prevents_error"])mutate(e=>e[key]=true);
 mutate(e=>e.status="approved");mutate(e=>e.reviewed_at=new Date(reviewNow).toISOString());mutate(e=>e.reviewed_by="reviewer");
 mutate(e=>e.applies_to_agi_ids=["hostia"]);mutate(e=>e.suggested_targets=["nova"]);mutate(e=>e.applies_to_modules=["unrelated"]);
 mutate(e=>e.confidence_score=5);mutate(e=>e.freshness_score=1);mutate(e=>e.expires_at=new Date(Date.parse(e.expires_at)+1).toISOString());
 mutate(e=>e.created_at=new Date(due+62_000).toISOString());mutate(e=>e.created_at=new Date(due+998).toISOString());
 for(const key of ["predecessor_digest","predecessor_id","scope","version","document_sha256","observed_at"])
   mutate(e=>e.evidence.specialist_research.renewal[key]="tampered");
 for(const key of ["approved","published"])mutate(e=>e.evidence.specialist_research.renewal[key]=true);
 mutate(e=>e.evidence.specialist_research.renewal.http_status=201);mutate(e=>e.evidence.specialist_research.renewal.passages.reverse());
 mutate(e=>e.evidence.specialist_research.renewal.passages[0].sha256="a".repeat(64));mutate(e=>e.evidence.specialist_research.renewal.extra="tampered");
 mutate(e=>e.evidence.specialist_research.approved=true);mutate(e=>delete e.evidence.specialist_research.renewal);
 mutate((e,x)=>x.events.push({...e}));mutate((e,x)=>x.events.push({...reviewPredecessor,id:"different",created_at:new Date(reviewNow-1).toISOString()}));
 mutate((e,x)=>x.events[0].learning_summary="tampered predecessor");mutate((e,x)=>x.events[0].evidence.specialist_research.approved=true);
 mutate((e,x)=>x.events[0].suggested_targets=["nova"]);mutate((e,x)=>x.events[0].reviewed_by="reviewer");
 mutate((e,x)=>x.reviews.push({project_id:"hocker-one",learning_event_id:x.events[0].id}));
 mutate((e,x)=>x.memories.push({project_id:"hocker-one",learning_event_id:x.events[0].id}));
 mutate((e,x)=>x.reviews.push({project_id:"hocker-one",learning_event_id:e.id}));
 mutate((e,x)=>x.memories.push({project_id:"hocker-one",learning_event_id:e.id}));
 mutate((e,x)=>x.memories.push({project_id:"hocker-one",learning_event_id:"unrelated",source_hash:e.source_hash}));
});

test("reserved SRE status cannot infer independent review, readiness or publication from generic receipts",()=>{
 const fresh=reviewSuccessor;
 const freshDigest=specialistProposalDigest(fresh,reviewNow);
 const at=new Date(reviewNow-2000).toISOString(),ownerAt=new Date(reviewNow-1000).toISOString();
 const genericSyntia={...syntia,learning_event_id:fresh.id,created_at:at,policy_notes:{...syntia.policy_notes,specialist_research_digest:freshDigest}};
 const genericOwner={...owner,learning_event_id:fresh.id,created_at:ownerAt,policy_notes:{...owner.policy_notes,specialist_research_digest:freshDigest}};
 const genericMirror={...memory,learning_event_id:fresh.id,source_hash:fresh.source_hash,canonical_memory_key:fresh.canonical_memory_key,
  summary:fresh.learning_summary,target_agi_ids:fresh.applies_to_agi_ids,valid_from:fresh.valid_from,expires_at:fresh.expires_at,
  memory_payload:{...memory.memory_payload,evidence:fresh.evidence}};
 const snapshot=(data,now=reviewNow)=>buildSpecialistStatus(data,now);
 const source=(data,now=reviewNow,agi="hostia")=>snapshot(data,now).specialists.find(x=>x.agi_id===agi).sources.find(x=>x.source_id==="sre-monitoring");
 for(const agi of fresh.applies_to_agi_ids){
   assert.equal(source(reviewRows,reviewNow,agi).state,"pending");
   assert.equal(source(reviewRows,reviewNow,agi).ready_for_owner,false);
   const expired=source(reviewRows,Date.parse(fresh.expires_at),agi);
   assert.equal(expired.state,"stale");assert.equal(expired.ready_for_owner,false);
 }
 assert.ok(freshDigest);
 assert.equal(hasSpecialistSyntiaApproval(fresh,[genericSyntia],reviewNow),false);
 const suspicious=[
  {...reviewRows,reviews:[genericSyntia]},
  {...reviewRows,reviews:[{...genericOwner,decision:"noted"}]},
  {...reviewRows,memories:[genericMirror]},
  {...reviewRows,memories:[{...genericMirror,learning_event_id:"unrelated"}]},
  {...reviewRows,memories:[{...genericMirror,learning_event_id:"unrelated",source_hash:"unrelated"}]},
  {...reviewRows,events:[reviewPredecessor,{...fresh,reviewed_at:at}]},
  {...reviewRows,events:[reviewPredecessor,{...fresh,reviewed_by:"syntia"}]},
  {...reviewRows,events:[reviewPredecessor,{...fresh,status:"approved",reviewed_at:ownerAt}],reviews:[genericSyntia,genericOwner],memories:[genericMirror]},
 ];
 for(const data of suspicious)for(const agi of fresh.applies_to_agi_ids){
   const status=source(data,reviewNow,agi);
   assert.equal(status.state,"unverified");assert.equal(status.ready_for_owner,false);
   assert.equal(snapshot(data,reviewNow).renewal_plan.sources.some(x=>x.source_id==="sre-monitoring"),false);
 }
 // Only the matching project contributes evidence. A genuine Owner stop does
 // not make the source current and must not become a renewal candidate.
 assert.equal(source({...reviewRows,reviews:[{...genericSyntia,project_id:"other"}],memories:[{...genericMirror,project_id:"other"}]}).state,"pending");
 for(const status of ["rejected","blocked"]){
   const stopped={...reviewRows,events:[reviewPredecessor,{...fresh,status,reviewed_at:ownerAt}],reviews:[{...genericOwner,decision:status}]};
   assert.equal(source(stopped).state,"rejected");assert.equal(source(stopped).ready_for_owner,false);
   assert.equal(snapshot(stopped).renewal_plan.sources.some(x=>x.source_id==="sre-monitoring"),false);
 }
});

const refreshNow=Date.parse("2026-12-28T21:07:00Z");
function refreshRows(){
 const originals=buildCuratedProposals(refreshNow).filter(p=>["nist-ai-rmf-genai","nist-privacy-framework"].includes(p.evidence.specialist_research.source_id));
 return {events:originals.map(p=>({...p,id:p.proposal_id,status:"pending_review",created_at:"2026-12-22T09:00:00Z",reviewed_at:null,reviewed_by:null})),reviews:[],memories:[]};
}
test("SYNTIA fresh source batch preserves expired predecessors and drafts only exact missing assignments",()=>{
 const rows=refreshRows(),before=structuredClone(rows),drafts=buildSyntiaSourceRefreshDrafts(rows,refreshNow);
 assert.deepEqual(drafts.map(d=>d.evidence.specialist_research.source_id),["nist-ai-rmf-genai","nist-privacy-framework","supabase-rls"]);
 assert.deepEqual(drafts.map(d=>d.applies_to_agi_ids.length),[6,6,2]);
 assert.equal(new Set(drafts.map(d=>d.proposal_id)).size,3);
 for(const d of drafts){
   assert.ok(d.applies_to_agi_ids.includes("syntia"));
   assert.ok(d.requires_owner_approval);
   assert.equal(d.action_scope,"recommendation");
   assert.equal(d.evidence.specialist_research.approved,false);
   assert.equal(d.evidence.specialist_research.syntia_refresh.authorizes_publication,false);
   assert.equal(isReservedSreRenewalInput(d),true);
   assert.equal(isReservedSreRenewalProposal({id:d.proposal_id}),true);
   assert.equal(hasSpecialistSyntiaApproval({...d,id:d.proposal_id,status:"pending_review",created_at:new Date(refreshNow).toISOString()},[],refreshNow),false);
   assert.ok(specialistProposalDigest({...d,created_at:new Date(refreshNow).toISOString()},refreshNow));
   assert.equal(reservedSreReviewDenial({...d,id:d.proposal_id},"internal","approved",false),"renewal_review_not_publication_authority");
   assert.equal(reservedSreReviewDenial({...d,id:d.proposal_id},"session_owner","blocked",false),null);
 }
 assert.deepEqual(rows,before);
 const plan=describeSyntiaSourceRefresh(rows,refreshNow);
 assert.equal(plan.note_count,3);assert.equal(plan.assignment_count,14);
 assert.equal(plan.authorizes_submission,false);assert.equal(plan.authorizes_publication,false);
 assert.ok(plan.notes.every(note=>note.url.startsWith("https://")));
 assert.deepEqual(buildSyntiaSourceRefreshDrafts(rows,refreshNow),drafts);
 const submitted={...drafts[0],id:drafts[0].proposal_id,status:"pending_review",created_at:new Date(refreshNow).toISOString()};
 assert.equal(buildSyntiaSourceRefreshDrafts({...rows,events:[...rows.events,submitted]},refreshNow).length,2);
 assert.equal(buildSyntiaSourceRefreshDrafts(rows,Date.parse("2026-12-28T21:00:00Z")).length,0);
 assert.equal(buildSyntiaSourceRefreshDrafts(rows,Date.parse("2027-01-12T00:00:00Z")).length,0);
 const all={...rows,events:[...rows.events,...drafts.map(d=>({...d,id:d.proposal_id,status:"pending_review",created_at:new Date(refreshNow).toISOString()}))]};
 assert.equal(buildSyntiaSourceRefreshDrafts(all,refreshNow).length,0);
 const sy=buildSpecialistStatus(all,refreshNow).specialists.find(s=>s.agi_id==="syntia");
 assert.deepEqual(sy.sources.map(s=>s.state),["pending","pending","pending"]);
 assert.ok(sy.sources.every(s=>!s.ready_for_owner));
 assert.equal(sy.review_complete,false);
});

test("SYNTIA refresh fails closed on reviewed changed conflicting or superseded predecessor and reserved alias",()=>{
 const rows=refreshRows(),[first,second]=rows.events;
 const drafts=buildSyntiaSourceRefreshDrafts(rows,refreshNow);
 const ids=data=>buildSyntiaSourceRefreshDrafts(data,refreshNow).map(d=>d.evidence.specialist_research.source_id);
 const assertNoFirst=data=>assert.ok(!ids(data).includes("nist-ai-rmf-genai"));
 for(const changed of [{status:"rejected"},{status:"approved"},{reviewed_at:"2026-12-25T00:00:00Z"},{reviewed_by:"syntia"},{learning_summary:"altered"},{source_hash:"a".repeat(64)},{expires_at:"2027-01-02T00:00:00Z"},{applies_to_agi_ids:["syntia"]},{suggested_targets:["syntia"]},{evidence:{specialist_research:{...first.evidence.specialist_research,approved:true}}}]){
   assertNoFirst({...rows,events:[{...first,...changed},second]});
 }
 assertNoFirst({...rows,events:[first,second,{...first,id:"other"}]});
 assertNoFirst({...rows,reviews:[{project_id:"hocker-one",learning_event_id:first.id}]});
 assertNoFirst({...rows,memories:[{project_id:"hocker-one",source_hash:first.source_hash,learning_event_id:"other"}]});
 assertNoFirst({...rows,memories:[{project_id:"hocker-one",canonical_memory_key:drafts[0].canonical_memory_key,learning_event_id:"other"}]});
 assert.ok(!ids({...rows,events:[first,second,{...drafts[2],id:"other",created_at:new Date(refreshNow).toISOString()}]}).includes("supabase-rls"));
 assert.ok(isReservedSreRenewalInput({submitted_by:["syntia-source-refresh-v1"]}));
 assert.ok(isReservedSreRenewalInput({canonical_memory_key:[drafts[0].canonical_memory_key]}));
 assert.ok(isReservedSreRenewalInput({evidence:{specialist_research:{syntia_refresh:{}}}}));
});
