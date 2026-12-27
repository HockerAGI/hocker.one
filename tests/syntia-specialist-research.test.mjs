import test from "node:test";
import assert from "node:assert/strict";
import { buildSpecialistStatus, buildCuratedProposals, pickUnseenProposals, specialistProposalDigest, hasSpecialistSyntiaApproval } from "../src/lib/syntia-specialist-evidence.ts";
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
