import test from "node:test";
import assert from "node:assert/strict";
import {HOCKER_AGI_IDS} from "../src/lib/hocker-agi-canon.ts";
import {AGI_SPECIALIST_REVIEW_PLAN,AGI_SPECIALIST_SOURCES,AGI_RESEARCH_GATE_SOURCES,assessSpecialistResearch} from "../src/lib/agi-research-gate.ts";
const now=Date.parse("2026-12-20T07:30:00Z");
test("all 16 canonical specialists have primary sources and explicit freshness targets",()=>{
 assert.deepEqual(Object.keys(AGI_SPECIALIST_REVIEW_PLAN).sort(),[...HOCKER_AGI_IDS].sort());
 const ids=new Set([...AGI_SPECIALIST_SOURCES,...AGI_RESEARCH_GATE_SOURCES].map(s=>s.id));
 for(const id of HOCKER_AGI_IDS){const p=AGI_SPECIALIST_REVIEW_PLAN[id];assert.ok(p.maximum_age_days>=7&&p.maximum_age_days<=30);assert.ok(p.sources.length>=3&&p.sources.every(s=>ids.has(s)));const a=assessSpecialistResearch(id,[],now);assert.equal(a.review_complete,false);assert.equal(a.authorizes_actions,false);assert.equal(a.certifies_expertise,false);}
});
test("only complete exact-source approved review evidence is current; stale/unknown not current",()=>{
 const a=assessSpecialistResearch("hostia",[],now);
 const rows=a.sources.map(s=>({source_id:s.source_id,source_url:s.url,reviewed_at:new Date(now).toISOString(),revision:"fixture revision",source_summary:"fixture",risk_note:"fixture",review_reference:"fixture",decision:"approved"}));
 assert.equal(assessSpecialistResearch("hostia",rows,now).review_complete,true);
 assert.equal(assessSpecialistResearch("hostia",rows,now+8*86400000).sources.every(x=>x.state==="stale"),true);
 for(const bad of [{...rows[0],decision:"pending"},{...rows[0],source_url:"https://example.invalid"},{...rows[0],reviewed_at:new Date(now+1000).toISOString()},{...rows[0],review_reference:""}]){
   assert.equal(assessSpecialistResearch("hostia",[bad,...rows.slice(1)],now).review_complete,false);
 }
 assert.equal(assessSpecialistResearch("hostia",[...rows,{...rows[0],reviewed_at:new Date(now+1).toISOString(),decision:"rejected"}],now+1).review_complete,false);
 assert.throws(()=>assessSpecialistResearch("__proto__",[],now));
});

import { SRE_RENEWAL_PROPOSAL_ID, reservedSreReviewDenial, isReservedSreRenewalProposal, isReservedSreRenewalInput, buildCuratedProposals, buildSyntiaSourceRefreshDrafts, describeSyntiaSourceRefresh, buildSpecialistStatus, specialistProposalDigest, hasSpecialistSyntiaApproval } from "../src/lib/syntia-specialist-evidence.ts";
test("reserved renewal accepts no generic reviewer, preserves explicit authenticated Owner stop only",()=>{
 const marker={id:"different",canonical_memory_key:"specialist.research.sre-monitoring.renewal.fixture"};
 const exact={id:SRE_RENEWAL_PROPOSAL_ID,learning_category:"general"};
 for(const row of [exact,marker,{submitted_by:"specialist-sre-renewal-v1"},{evidence:{specialist_research:{renewal:null}}}]){
   assert.equal(isReservedSreRenewalProposal(row),true);
   for(const actor of ["internal","owner","session_owner","session_admin","unknown"]){
     for(const decision of ["approved","rejected","blocked","needs_changes","noted","unrecognized"]){
       assert.equal(reservedSreReviewDenial(row,actor,decision,true),"renewal_review_not_publication_authority");
       const expected=decision==="approved"?"renewal_review_not_publication_authority":
         actor==="session_owner"&&["rejected","blocked"].includes(decision)?null:"renewal_independent_reviewer_required";
       assert.equal(reservedSreReviewDenial(row,actor,decision,false),expected);
     }
   }
 }
 assert.equal(isReservedSreRenewalProposal({id:"unrelated",canonical_memory_key:"normal.proposal"}),false);
 assert.equal(reservedSreReviewDenial({id:"unrelated"},"internal","noted",false),null);
});

const hostiaObserved=Date.parse("2026-12-29T00:40:08.201Z");
const hostiaMissing={events:[],reviews:[],memories:[]};
const hostiaDrafts=(rows=hostiaMissing,now=hostiaObserved)=>buildSyntiaSourceRefreshDrafts(rows,now).filter(d=>d.evidence.specialist_research.source_id==="vercel-observability");
test("HOSTIA's prepared Vercel source is fixed, read-only, scoped and expires without auto-renewal",()=>{
 const before=structuredClone(hostiaMissing);
 assert.deepEqual(hostiaDrafts(hostiaMissing,hostiaObserved-1),[]);
 const drafts=hostiaDrafts();
 assert.equal(drafts.length,1);
 const d=drafts[0];
 const evidence=d.evidence.specialist_research;
 assert.equal(d.source_url,"https://vercel.com/docs/observability");
 assert.equal(d.proposal_id,"77564d75-fbbd-5fd0-81a3-271f0560ad5e");
 assert.equal(d.source_hash,"77564d75fbbd9fd071a3271f0560ad5ee5bfcc9797eda2c9e37aced1eb6441f5");
 assert.equal(d.source_agi_id,"syntia");
 assert.deepEqual(d.applies_to_agi_ids,["hostia"]);
 assert.deepEqual(d.suggested_targets,["hostia"]);
 assert.equal(d.requires_owner_approval,true);
 assert.equal(d.action_scope,"recommendation");
 assert.equal(evidence.approved,false);
 assert.equal(evidence.syntia_refresh.authorizes_publication,false);
 assert.equal(evidence.syntia_refresh.predecessor_id,null);
 assert.equal(evidence.consulted_at,new Date(hostiaObserved).toISOString());
 assert.equal(Date.parse(d.expires_at),hostiaObserved+7*86400000);
 assert.match(d.learning_summary,/12 horas/);
 assert.match(d.learning_summary,/una hora/);
 assert.match(d.learning_summary,/no demuestra/);
 assert.match(evidence.risk_note,/No activar/);
 assert.equal(isReservedSreRenewalInput(d),true);
 assert.equal(isReservedSreRenewalProposal({id:d.proposal_id}),true);
 assert.equal(reservedSreReviewDenial({id:d.proposal_id},"internal","approved",false),"renewal_review_not_publication_authority");
 assert.equal(reservedSreReviewDenial({id:d.proposal_id},"session_owner","approved",true),"renewal_review_not_publication_authority");
 const persisted={...d,id:d.proposal_id,status:"pending_review",created_at:new Date(hostiaObserved).toISOString()};
 assert.ok(specialistProposalDigest(persisted,hostiaObserved));
 assert.equal(hasSpecialistSyntiaApproval(persisted,[],hostiaObserved),false);
 assert.deepEqual(hostiaDrafts(hostiaMissing,hostiaObserved+1000),drafts);
 assert.deepEqual(hostiaDrafts(hostiaMissing,Date.parse(d.expires_at)),[]);
 assert.deepEqual(hostiaDrafts({events:[persisted],reviews:[],memories:[]}),[]);
 const status=buildSpecialistStatus(hostiaMissing,hostiaObserved).specialists.find(x=>x.agi_id==="hostia");
 assert.equal(status.sources.find(x=>x.source_id==="vercel-observability").state,"missing");
 const plan=describeSyntiaSourceRefresh(hostiaMissing,hostiaObserved);
 assert.equal(plan.notes.find(x=>x.source_id==="vercel-observability").target_count,1);
 assert.equal(plan.authorizes_submission,false);
 assert.equal(plan.authorizes_publication,false);
 assert.deepEqual(hostiaMissing,before);
 assert.ok(!buildCuratedProposals(hostiaObserved).some(x=>x.evidence.specialist_research.source_id==="vercel-observability"));
});
test("HOSTIA's missing-source candidate fails closed on same-project source, key, hash and ID conflicts",()=>{
 const d=hostiaDrafts()[0],scope={project_id:"hocker-one"};
 for(const events of [[{...scope,id:"other",source_url:d.source_url,status:"rejected"}],[{...scope,id:d.proposal_id}],[{...scope,canonical_memory_key:d.canonical_memory_key}],[{...scope,source_hash:d.source_hash}],[{...scope,source_url:"https://example.invalid",evidence:d.evidence}]])
   assert.deepEqual(hostiaDrafts({events,reviews:[],memories:[]}),[]);
 for(const memories of [[{...scope,source_url:d.source_url}],[{...scope,learning_event_id:d.proposal_id}],[{...scope,canonical_memory_key:d.canonical_memory_key}],[{...scope,source_hash:d.source_hash}],[{...scope,source_url:"https://example.invalid",memory_payload:{evidence:d.evidence}}]])
   assert.deepEqual(hostiaDrafts({events:[],reviews:[],memories}),[]);
 assert.deepEqual(hostiaDrafts({events:[],reviews:[{...scope,learning_event_id:d.proposal_id}],memories:[]}),[]);
});

test("the HOSTIA addition leaves earlier three reserved source notes unchanged",()=>{
 const previous=Date.parse("2026-12-28T21:07:00Z");
 const originals=buildCuratedProposals(previous).filter(p=>["nist-ai-rmf-genai","nist-privacy-framework"].includes(p.evidence.specialist_research.source_id));
 const rows={events:originals.map(p=>({...p,id:p.proposal_id,status:"pending_review",created_at:"2026-12-22T09:00:00Z",reviewed_at:null,reviewed_by:null})),reviews:[],memories:[]};
 const oldDrafts=buildSyntiaSourceRefreshDrafts(rows,previous);
 assert.equal(oldDrafts.length,3);
 assert.deepEqual(new Set(oldDrafts.map(d=>d.proposal_id)),new Set(["ef0e68f9-565c-54b6-80b2-b8997fb34357","9ffcb0b5-3608-535c-86c0-415d397bc6a7","290f262b-fbdd-5510-8788-cb87878d7c3c"]));
 assert.deepEqual(buildSyntiaSourceRefreshDrafts(rows,hostiaObserved).filter(d=>d.evidence.specialist_research.source_id!=="vercel-observability"),oldDrafts);
 const combined=describeSyntiaSourceRefresh(rows,hostiaObserved);
 assert.equal(combined.note_count,4);
 assert.equal(combined.assignment_count,15);
 assert.equal(buildSyntiaSourceRefreshDrafts(rows,Date.parse(oldDrafts[0].expires_at)).length,1);
});
