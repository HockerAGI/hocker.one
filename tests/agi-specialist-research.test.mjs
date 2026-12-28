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

import { SRE_RENEWAL_PROPOSAL_ID, reservedSreReviewDenial, isReservedSreRenewalProposal } from "../src/lib/syntia-specialist-evidence.ts";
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
