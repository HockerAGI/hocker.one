import test from "node:test";
import assert from "node:assert/strict";
import { SRE_URL, SRE_PILOT_KEY, verifySreProposal, extractSreEvidence, fetchSreEvidence, SYNTIA_ADVISORY_INSTRUCTIONS, inspectSyntiaAssessment, parseSyntiaAssessment, reviewHash, verifySyntiaPilotRun, pilotUncertainStatus } from "../src/lib/syntia-review-pilot-contract.ts";
import { buildCuratedProposals } from "../src/lib/syntia-specialist-evidence.ts";
const now=Date.parse("2026-12-21T18:40:00Z");
const proposal=buildCuratedProposals(now).find(x=>x.source_url===SRE_URL);
const event={...proposal,id:proposal.proposal_id,created_at:"2026-12-21T08:48:46.110Z",status:"pending_review"};
const html="<html><script><p>request and response size latency response codes</p></script><p>Fixture: export request and response size, latency and response codes for each dependency.</p><p>Fixture: monitor and track the usage of every resource of the service.</p></html>";
const mockFetch=(body=html,options={})=>async (url,init)=>{
 assert.equal(url,SRE_URL);assert.equal(init.redirect,"error");assert.equal(init.credentials,"omit");
 const response=new Response(body,{status:200,headers:{"content-type":"text/html"},...options});
 Object.defineProperty(response,"url",{value:SRE_URL});return response;
};
test("pilot reserves only the exact current curated proposal, not an altered or foreign event",()=>{
 assert.ok(verifySreProposal(event,now));
 assert.equal(verifySreProposal({...event,id:"substitute"},now),null);
 assert.equal(verifySreProposal({...event,learning_summary:"changed"},now),null);
 assert.equal(verifySreProposal({...event,project_id:"other"},now),null);
 assert.equal(verifySreProposal({...event,status:"approved"},now),null);
 assert.equal(verifySreProposal(event,Date.parse("2026-12-28")),null);
});
test("source evidence requires both relevant paragraphs and ignores script text",()=>{
 const evidence=extractSreEvidence(html);
 assert.equal(evidence.length,2);
 assert.ok(evidence.every(x=>x.text.startsWith("Fixture:")));
 assert.throws(()=>extractSreEvidence("<script><p>request and response size latency response codes</p><p>monitor and track the usage of every resource</p></script>"));
 assert.throws(()=>extractSreEvidence("<p>irrelevant</p>"));
 assert.throws(()=>extractSreEvidence("<script broken><p>request and response size latency response codes</p><p>monitor and track the usage of every resource</p>"));
 assert.throws(()=>extractSreEvidence("<!-- broken <p>request and response size latency response codes</p><p>monitor and track the usage of every resource</p>"));
 assert.deepEqual(extractSreEvidence("<!--"+html+"-->"+html),evidence);
 for(const wrapper of ["template","textarea","noscript","xmp","iframe","select","details"]){
   assert.throws(()=>extractSreEvidence("<"+wrapper+"><p>request and response size latency response codes</p><p>monitor and track the usage of every resource</p></"+wrapper+">"));
 }
 assert.throws(()=>extractSreEvidence("<template><template></template><p>request and response size latency response codes</p><p>monitor and track the usage of every resource</p></template>"));
 assert.throws(()=>extractSreEvidence("<div hidden>"+html+"</div>"));
 assert.throws(()=>extractSreEvidence("<div aria-hidden='true'>"+html+"</div>"));
 assert.throws(()=>extractSreEvidence("<div style='display:none'>"+html+"</div>"));
 assert.deepEqual(extractSreEvidence("<p><script><p>request and response size latency response codes</p><p>monitor and track the usage of every resource</p></script></p>"+html),evidence);
 assert.ok(extractSreEvidence(html.replace("Fixture: export","Fixture: &amp;lt; export"))[0].text.includes("&lt;"));
});
test("fetch reads only the fixed exact HTTPS source, with bounded body and checked type",async()=>{
 const evidence=await fetchSreEvidence(mockFetch());
 assert.equal(evidence.url,SRE_URL);
 assert.match(evidence.document_sha256,/^[a-f0-9]{64}$/);
 assert.equal(evidence.excerpts.length,2);
 await assert.rejects(fetchSreEvidence(mockFetch("not HTML",{headers:{"content-type":"application/pdf"}})));
 await assert.rejects(fetchSreEvidence(mockFetch(html+" ".repeat(1_100_000))));
 await assert.rejects(fetchSreEvidence(mockFetch(html,{status:302})));
});
const assessment={assessment:"partial",reason:"La fuente verifica métricas de dependencias.",limitations:"No prueba toda la afirmación ni disponibilidad.",references:["dependencies","resources"]};
test("only bounded structured advisory output; no invented reference or approval",()=>{
 assert.deepEqual(parseSyntiaAssessment(JSON.stringify(assessment)),assessment);
 assert.equal(parseSyntiaAssessment(JSON.stringify({...assessment,assessment:"approved"})),null);
 assert.equal(parseSyntiaAssessment(JSON.stringify({...assessment,references:["invented"]})),null);
 assert.equal(parseSyntiaAssessment(JSON.stringify({...assessment,publish:true})),null);
 assert.equal(parseSyntiaAssessment(JSON.stringify({...assessment,reason:"x".repeat(400)})),null);
 assert.equal(parseSyntiaAssessment("not json"),null);
});
test("advisory validation rejects coercion and gives fixed privacy-preserving failure codes",()=>{
 const cases=[
  ["", "SYNTIA_PILOT_ADVISORY_LENGTH"],
  ["\u0060\u0060\u0060json\n"+JSON.stringify(assessment)+"\n\u0060\u0060\u0060","SYNTIA_PILOT_ADVISORY_JSON"],
  [JSON.stringify({...assessment,publish:true}),"SYNTIA_PILOT_ADVISORY_FIELDS"],
  [JSON.stringify({...assessment,assessment:["partial"]}),"SYNTIA_PILOT_ADVISORY_ASSESSMENT"],
  [JSON.stringify({...assessment,assessment:["supported"],references:["dependencies"]}),"SYNTIA_PILOT_ADVISORY_ASSESSMENT"],
  [JSON.stringify({...assessment,assessment:{value:"partial"}}),"SYNTIA_PILOT_ADVISORY_ASSESSMENT"],
  [JSON.stringify({...assessment,reason:"private-marker\n"}),"SYNTIA_PILOT_ADVISORY_TEXT"],
  [JSON.stringify({...assessment,assessment:"supported",references:["dependencies"]}),"SYNTIA_PILOT_ADVISORY_REFERENCES"],
  [JSON.stringify({...assessment,references:["dependencies","dependencies"]}),"SYNTIA_PILOT_ADVISORY_REFERENCES"],
  [JSON.stringify({...assessment,references:["secret-unknown"]}),"SYNTIA_PILOT_ADVISORY_REFERENCES"],
  [JSON.stringify({...assessment,references:[]}),"SYNTIA_PILOT_ADVISORY_REFERENCES"],
 ];
 for(const [raw,code] of cases){
  assert.deepEqual(inspectSyntiaAssessment(raw),{ok:false,code});
  assert.equal(parseSyntiaAssessment(raw),null);
 }
 const supported={...assessment,assessment:"supported"};
 assert.deepEqual(inspectSyntiaAssessment(JSON.stringify(supported)),{ok:true,assessment:supported});
 const insufficient={...assessment,assessment:"insufficient",references:[]};
 assert.deepEqual(parseSyntiaAssessment(JSON.stringify(insufficient)),insufficient);
 const example=SYNTIA_ADVISORY_INSTRUCTIONS.slice(SYNTIA_ADVISORY_INSTRUCTIONS.indexOf('{"assessment"'));
 assert.equal(parseSyntiaAssessment(example)?.assessment,"insufficient");
 assert.match(SYNTIA_ADVISORY_INSTRUCTIONS,/ambos IDs son obligatorios/);
 assert.match(SYNTIA_ADVISORY_INSTRUCTIONS,/sin duplicados/);
});
test("verified execution binds exact task, run, proposal, source and result hashes; no approval",async()=>{
 const digest=verifySreProposal(event,now);
 const source=await fetchSreEvidence(mockFetch(),now);
 const input={proposal_id:event.id,proposal_digest:digest,source_url:SRE_URL,free_only:true,no_model_tools:true};
 const output={kind:"syntia_specialist_advisory_v1",proposal_id:event.id,proposal_digest:digest,source,assessment,provider:"cloudflare-workers-ai",model:"@cf/zai-org/glm-4.7-flash",no_paid_fallback:true,model_tools_executed:0,external_writes_executed:false,published:false,approved:false,model_response_sha256:reviewHash(JSON.stringify(assessment)),model_input_sha256:reviewHash(input),usage:{tokens_in:100,tokens_out:70,total_tokens:170}};
 const hash=reviewHash(output);
 const worker="hocker-one-unified:test:00000000-0000-4000-8000-000000000000";
 const proof={kind:"verified_syntia_specialist_advisory_v1",task_id:"task",run_id:"run",worker_id:worker,proposal_digest:digest,source_sha256:source.document_sha256,model_input_sha256:output.model_input_sha256,model_response_sha256:output.model_response_sha256,input_sha256:reviewHash(input),output_sha256:hash};
 const task={id:"task",project_id:"hocker-one",agi_id:"syntia",idempotency_key:SRE_PILOT_KEY,attempt_count:1,max_attempts:1,status:"completed",input,output,result_hash:hash};
 const run={id:"run",task_id:"task",project_id:"hocker-one",agi_id:"syntia",worker_id:worker,status:"completed",provider:output.provider,model:output.model,attempt:1,input,output,result_hash:hash,evidence:[proof]};
 assert.ok(verifySyntiaPilotRun(event,task,run,now));
 assert.equal(verifySyntiaPilotRun(event,task,run,now).current_for_review,true);
 const historical=verifySyntiaPilotRun({...event,status:"approved"},task,run,Date.parse("2026-12-29"));
 assert.equal(historical?.status,"verified_advisory");
 assert.equal(historical?.current_for_review,false);
 assert.equal(verifySyntiaPilotRun({...event,status:"approved",learning_summary:"altered"},task,run,now),null);
 assert.equal(verifySyntiaPilotRun({...event,learning_summary:"changed"},task,run,now),null);
 assert.equal(verifySyntiaPilotRun(event,{...task,result_hash:"wrong"},run,now),null);
 assert.equal(verifySyntiaPilotRun(event,task,{...run,evidence:[{...proof,source_sha256:"wrong"}]},now),null);
 assert.equal(verifySyntiaPilotRun(event,task,{...run,output:{...output,approved:true}},now),null);
});

test("start and completion uncertainty never permits failure mutation",()=>{assert.equal(pilotUncertainStatus("starting"),"start_unconfirmed");assert.equal(pilotUncertainStatus("completing"),"completion_unconfirmed");assert.equal(pilotUncertainStatus("running"),null);});
