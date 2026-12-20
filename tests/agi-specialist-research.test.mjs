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
