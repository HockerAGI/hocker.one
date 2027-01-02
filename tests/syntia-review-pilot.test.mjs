import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { SRE_URL, SRE_PILOT_KEY, SRE_SECOND_PILOT_KEY, SRE_RENEWAL_REVIEW_KEY, renewalReviewInput, renewalReviewSource, verifyRenewalReviewSource, verifySreRenewalReviewRun, verifySreRenewalSemanticCorrection, buildVertxReviewTranscript, verifyVertxReviewSignature, VERTX_REVIEW_PREPARATION, buildVertxDurableReservation, proposeVertxDurableReceipt, verifyVertxDurableReadback, verifyFirstPilotFailure, secondPilotHasTime, verifySreProposal, extractSreEvidence, fetchSreEvidence, SYNTIA_ADVISORY_INSTRUCTIONS, inspectSyntiaAssessment, parseSyntiaAssessment, reviewHash, verifySyntiaPilotRun, pilotUncertainStatus } from "../src/lib/syntia-review-pilot-contract.ts";
import { buildCuratedProposals, buildSreRenewalDraft, verifySreRenewalReceipt } from "../src/lib/syntia-specialist-evidence.ts";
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

test("a second pilot requires the exact failed v1 task, unique run, first-attempt proof and live proposal",()=>{
 const digest=verifySreProposal(event,now);
 const input={proposal_id:event.id,proposal_digest:digest,source_url:SRE_URL,free_only:true,no_model_tools:true};
 const worker="hocker-one-unified:test:00000000-0000-4000-8000-000000000000";
 const failure={kind:"syntia_specialist_advisory_failure",task_id:"first-task",run_id:"first-run",worker_id:worker,proposal_digest:digest,source_sha256:"b".repeat(64)};
 const task={id:"first-task",project_id:"hocker-one",agi_id:"syntia",idempotency_key:SRE_PILOT_KEY,status:"failed",attempt_count:1,max_attempts:1,error:"SYNTIA_PILOT_ADVISORY_INVALID",result_hash:null,input,evidence:[failure]};
 const run={id:"first-run",project_id:"hocker-one",agi_id:"syntia",task_id:task.id,worker_id:worker,status:"failed",attempt:1,error:task.error,result_hash:null,provider:"cloudflare-workers-ai",model:"@cf/zai-org/glm-4.7-flash",input};
 const predecessor=verifyFirstPilotFailure(task,run,event.id,digest);
 assert.deepEqual(predecessor,{first_task_id:task.id,first_run_id:run.id,first_failure_sha256:reviewHash(failure)});
 assert.notEqual(SRE_SECOND_PILOT_KEY,SRE_PILOT_KEY);
 for(const altered of [{status:"completed"},{attempt_count:2},{max_attempts:2},{error:"OTHER"},{idempotency_key:SRE_SECOND_PILOT_KEY},{result_hash:"a".repeat(64)},{evidence:[{...failure,source_sha256:null}]}])
   assert.equal(verifyFirstPilotFailure({...task,...altered},run,event.id,digest),null);
 for(const altered of [{status:"running"},{attempt:2},{task_id:"different"},{provider:"other"},{worker_id:"different"},{input:{...input,free_only:false}}])
   assert.equal(verifyFirstPilotFailure(task,{...run,...altered},event.id,digest),null);
 assert.equal(verifyFirstPilotFailure(task,run,event.id,"c".repeat(64)),null);
 assert.ok(secondPilotHasTime(event,now));
 assert.equal(secondPilotHasTime(event,Date.parse(event.expires_at)-60_000),false);
 assert.equal(secondPilotHasTime(event,Date.parse(event.expires_at)),false);
});

test("second trial proof is separate, bound to the verified first failure, and cannot satisfy the v1 approval gate",async()=>{
 const digest=verifySreProposal(event,now),source=await fetchSreEvidence(mockFetch(),now);
 const predecessor={first_task_id:"first-task",first_run_id:"first-run",first_failure_sha256:"a".repeat(64)};
 const input={proposal_id:event.id,proposal_digest:digest,source_url:SRE_URL,free_only:true,no_model_tools:true,pilot_stage:"owner_second_v2",owner_authorized:true,...predecessor};
 const output={kind:"syntia_specialist_advisory_v2",proposal_id:event.id,proposal_digest:digest,source,assessment,provider:"cloudflare-workers-ai",model:"@cf/zai-org/glm-4.7-flash",no_paid_fallback:true,model_tools_executed:0,external_writes_executed:false,published:false,approved:false,model_response_sha256:reviewHash(JSON.stringify(assessment)),model_input_sha256:reviewHash(input),usage:{tokens_in:100,tokens_out:70,total_tokens:170}};
 const hash=reviewHash(output),worker="hocker-one-unified:test:00000000-0000-4000-8000-000000000000";
 const proof={kind:"verified_syntia_specialist_advisory_v2",task_id:"second-task",run_id:"second-run",worker_id:worker,proposal_digest:digest,source_sha256:source.document_sha256,model_input_sha256:output.model_input_sha256,model_response_sha256:output.model_response_sha256,input_sha256:reviewHash(input),output_sha256:hash};
 const task={id:"second-task",project_id:"hocker-one",agi_id:"syntia",idempotency_key:SRE_SECOND_PILOT_KEY,created_by:"00000000-0000-4000-8000-000000000001",attempt_count:1,max_attempts:1,status:"completed",input,output,result_hash:hash};
 const run={id:"second-run",task_id:task.id,project_id:"hocker-one",agi_id:"syntia",worker_id:worker,status:"completed",provider:output.provider,model:output.model,attempt:1,input,output,result_hash:hash,evidence:[proof]};
 assert.equal(verifySyntiaPilotRun(event,task,run,now),null);
 assert.equal(verifySyntiaPilotRun(event,task,run,now,predecessor)?.status,"verified_advisory");
 assert.equal(verifySyntiaPilotRun(event,task,run,now,{...predecessor,first_run_id:"wrong"}),null);
 assert.equal(verifySyntiaPilotRun(event,{...task,created_by:null},run,now,predecessor),null);
 assert.equal(verifySyntiaPilotRun(event,{...task,idempotency_key:SRE_PILOT_KEY},run,now,predecessor),null);
 assert.equal(verifySyntiaPilotRun(event,task,run,Date.parse("2026-12-29"),predecessor)?.current_for_review,false);
});

const renewalObservedAt="2026-12-27T22:21:55.613Z";
const renewalCreatedAt="2026-12-27T22:21:56.673Z";
const reviewObservedAt="2026-12-27T22:22:01.000Z";
const renewalNow=Date.parse("2026-12-27T22:22:03Z");
// Exact digests from the independently reviewed revision; no official raw paragraphs
// are embedded in this fixture or in the durable renewal advisory.
const receiptObservation={url:SRE_URL,observed_at:renewalObservedAt,http_status:200,
  document_sha256:"59b5a725916658fd26a0e7feff813f4854be46e878e0bf19ec7f040a71314143",
  passages:[
    {id:"dependencies",sha256:"d77697bd38342c38e0b99be9b86569fce5dd61c368288b1847ae5fd5b5c84be1"},
    {id:"resources",sha256:"1f742991a9384b482c438503252826bec9ffb5c4861abafc55bd50d3ef83f3a6"},
  ]};
function persistedRenewalRow(draft,created_at){
  const semantic_hash=createHash("sha256").update([draft.learning_title,draft.learning_summary,draft.update_type,draft.applies_to_agi_ids]
    .map(x=>typeof x==="string"?x.trim().toLowerCase():JSON.stringify(x??null)).join("|")).digest("hex");
  return {...draft,id:draft.proposal_id,status:"pending_review",created_at,source_agi_name:"SYNTIA",source_module:"syntia-memory-write-gate",
    contains_sensitive_data:false,reviewed_at:null,reviewed_by:null,source_platform:null,client_id:null,brand_id:null,campaign_id:null,
    content_id:null,profile_id:null,error_pattern:null,recommended_action:null,sensitive_data_note:null,applies_to_modules:[],semantic_hash};
}
function renewalFixture(){
  const predecessor=persistedRenewalRow(proposal,"2026-12-21T08:48:46.110Z");
  const predecessorRows={events:[predecessor],reviews:[],memories:[]};
  const draft=buildSreRenewalDraft(predecessorRows,receiptObservation,Date.parse(renewalCreatedAt));
  assert.ok(draft);
  const renewed=persistedRenewalRow(draft,renewalCreatedAt);
  const rows={...predecessorRows,events:[predecessor,renewed]};
  const candidate=verifySreRenewalReceipt(rows,renewalNow);
  assert.ok(candidate);
  const observation={...receiptObservation,observed_at:reviewObservedAt};
  return {predecessor,renewed,rows,candidate,observation};
}

test("independent renewal source stores only hashes; it must be a later exact observation",()=>{
 const source={url:SRE_URL,observed_at:new Date(renewalNow).toISOString(),http_status:200,document_sha256:"a".repeat(64),
   excerpts:[{id:"dependencies",text:"Fixture: dependency metrics"},{id:"resources",text:"Fixture: resource usage"}]};
 const hashed=renewalReviewSource(source);
 assert.deepEqual(Object.keys(hashed).sort(),["document_sha256","http_status","observed_at","passages","url"]);
 assert.deepEqual(hashed.passages,source.excerpts.map(p=>({id:p.id,sha256:createHash("sha256").update(p.text).digest("hex")})));
 assert.ok(!JSON.stringify(hashed).includes("Fixture:"));
 const {candidate,renewed,observation}=renewalFixture();
 assert.equal(verifyRenewalReviewSource(candidate,observation,renewalNow),true);
 for(const altered of [
   {document_sha256:"b".repeat(64)},
   {passages:[observation.passages[0],{...observation.passages[1],sha256:"c".repeat(64)}]},
   {passages:[...observation.passages].reverse()},{passages:[observation.passages[0],observation.passages[0]]},
   {url:"https://example.invalid/"},{http_status:302},{observed_at:renewalObservedAt},{observed_at:renewalCreatedAt},
   {observed_at:new Date(renewalNow+1).toISOString()},{observed_at:"invalid"},{excerpts:[]},
   {passages:[observation.passages[0],{...observation.passages[1],text:"do not persist"}]},
 ])assert.equal(verifyRenewalReviewSource(candidate,{...observation,...altered},renewalNow),false);
 assert.equal(verifyRenewalReviewSource(candidate,observation,Date.parse(renewed.expires_at)),false);
});

test("verified independent renewal proof is scoped, one-shot and does not establish publication authority",()=>{
 const {candidate,rows,renewed,observation}=renewalFixture();
 const input=renewalReviewInput(candidate);
 assert.deepEqual(input,{proposal_id:renewed.id,proposal_digest:candidate.digest,source_url:SRE_URL,free_only:true,no_model_tools:true,
   pilot_stage:"owner_renewal_review_v1",owner_authorized:true,receipt_hash:candidate.receipt_hash,predecessor_id:candidate.predecessor_id,
   predecessor_digest:candidate.predecessor_digest});
 assert.notEqual(SRE_RENEWAL_REVIEW_KEY,SRE_PILOT_KEY);
 assert.notEqual(SRE_RENEWAL_REVIEW_KEY,SRE_SECOND_PILOT_KEY);
 const worker_id="hocker-one-unified:test:00000000-0000-4000-8000-000000000000";
 const output={kind:"syntia_specialist_renewal_review_v1",proposal_id:renewed.id,proposal_digest:candidate.digest,receipt_hash:candidate.receipt_hash,
   source:observation,assessment,provider:"cloudflare-workers-ai",model:"@cf/zai-org/glm-4.7-flash",no_paid_fallback:true,model_tools_executed:0,
   external_writes_executed:false,published:false,approved:false,model_input_sha256:reviewHash(input),model_response_sha256:reviewHash(JSON.stringify(assessment)),
   usage:{tokens_in:100,tokens_out:70,total_tokens:170}};
 function pair(out=output,taskInput=input){
   const result_hash=reviewHash(out);
   const evidence=[{kind:"verified_syntia_specialist_renewal_review_v1",task_id:"renewal-task",run_id:"renewal-run",worker_id,proposal_digest:out.proposal_digest,
     receipt_hash:out.receipt_hash,source_sha256:out.source.document_sha256,input_sha256:reviewHash(taskInput),output_sha256:result_hash,
     model_input_sha256:out.model_input_sha256,model_response_sha256:out.model_response_sha256}];
   const task={id:"renewal-task",project_id:"hocker-one",agi_id:"syntia",idempotency_key:SRE_RENEWAL_REVIEW_KEY,created_by:"00000000-0000-4000-8000-000000000001",
     attempt_count:1,max_attempts:1,status:"completed",input:taskInput,output:out,result_hash,evidence,error:null};
   const run={id:"renewal-run",task_id:task.id,project_id:"hocker-one",agi_id:"syntia",worker_id,status:"completed",provider:out.provider,model:out.model,attempt:1,
     input:taskInput,output:out,result_hash,evidence,error:null};
   return {task,run};
 }
 const {task,run}=pair();
 const result=verifySreRenewalReviewRun(rows,task,run,renewalNow);
 assert.equal(result?.status,"verified_renewal_review");
 assert.equal(result?.current_for_review,true);
 assert.equal(result?.approved,false);assert.equal(result?.published,false);
 assert.equal(verifySyntiaPilotRun(renewed,task,run,renewalNow),null);
 assert.equal(verifySyntiaPilotRun(renewed,task,run,renewalNow,{first_task_id:"first",first_run_id:"run",first_failure_sha256:"a".repeat(64)}),null);
 assert.equal(verifySreRenewalReviewRun(rows,task,run,Date.parse(renewed.expires_at)),null);
 for(const altered of [{idempotency_key:SRE_PILOT_KEY},{idempotency_key:SRE_SECOND_PILOT_KEY},{created_by:null},{created_by:"owner"},{attempt_count:2},
   {max_attempts:2},{status:"failed"},{project_id:"other"},{error:"contradiction"},{result_hash:"b".repeat(64)},{evidence:[]}])
   assert.equal(verifySreRenewalReviewRun(rows,{...task,...altered},run,renewalNow),null);
 for(const altered of [{attempt:2},{task_id:"other"},{worker_id:"other"},{status:"failed"},{model:"paid"},{provider:"other"},{project_id:"other"},
   {evidence:[{...run.evidence[0],receipt_hash:"a".repeat(64)}]}])
   assert.equal(verifySreRenewalReviewRun(rows,task,{...run,...altered},renewalNow),null);
 for(const altered of [{kind:"syntia_specialist_advisory_v2"},{proposal_id:"wrong"},{receipt_hash:"a".repeat(64)},{approved:true},{published:true},
   {model_tools_executed:1},{external_writes_executed:true},{no_paid_fallback:false},{provider:"other"},{model:"paid"},
   {usage:{tokens_in:100,tokens_out:70,total_tokens:171}},{model_input_sha256:"invalid"},
   {source:{...observation,document_sha256:"a".repeat(64)}},{source:{...observation,excerpts:[]}},{assessment:{...assessment,approval:true}},{approval_authority:true}]){
   const invalid=pair({...output,...altered});
   assert.equal(verifySreRenewalReviewRun(rows,invalid.task,invalid.run,renewalNow),null);
 }
 for(const altered of [{receipt_hash:"a".repeat(64)},{predecessor_id:"wrong"},{owner_authorized:false},{free_only:false},{no_model_tools:false},{extra:true}]){
   const invalid=pair(output,{...input,...altered});
   assert.equal(verifySreRenewalReviewRun(rows,invalid.task,invalid.run,renewalNow),null);
 }
 const tampered=structuredClone(rows);
 tampered.events[1].evidence.specialist_research.renewal.scope="changed";
 assert.equal(verifySreRenewalReviewRun(tampered,task,run,renewalNow),null);
 assert.equal(verifySreRenewalReviewRun({...rows,reviews:[{project_id:"hocker-one",learning_event_id:renewed.id}]},task,run,renewalNow),null);
});


// Frozen, already-consumed #540 advisory. The source passages are represented
// by their reviewed hashes, never their raw text. Identity/worker are synthetic
// fixtures; the task/run identifiers and output are the public receipt proof.
const semanticNow=Date.parse("2026-12-27T23:15:00Z");
const semanticTaskId="5e163aca-bc7f-4a3f-9994-1690abf3f871";
const semanticRunId="f0532101-9e2f-496a-a554-6072ed7f3e2a";
const semanticResultHash="2ef66a1c0add3cde42e2cbc01833cecf51ed8f9785469736fb921d214077baf5";
const semanticInputHash="07df379cf9c6152891d69bb96471bf8900720a1bfdb2dab78041176b6205d72f";
const semanticObservation={...receiptObservation,observed_at:"2026-12-27T23:10:41.363Z"};
const semanticAssessment={
  "reason": "Los pasajes respaldan la medición de tamaño, latencia y códigos de respuesta, así como el seguimiento de uso de recursos como RAM y CPU.",
  "assessment": "supported",
  "references": [
    "dependencies",
    "resources"
  ],
  "limitations": "No especifican métricas adicionales como colas ni descriptores de archivo, ni detallan cómo agruparlas por método RPC o nombre de trabajo."
};
function semanticFixture(){
 const {rows,candidate,renewed}=renewalFixture();
 const input=renewalReviewInput(candidate);
 const output={kind:"syntia_specialist_renewal_review_v1",proposal_id:renewed.id,proposal_digest:candidate.digest,receipt_hash:candidate.receipt_hash,
   source:semanticObservation,assessment:semanticAssessment,provider:"cloudflare-workers-ai",model:"@cf/zai-org/glm-4.7-flash",
   no_paid_fallback:true,model_tools_executed:0,external_writes_executed:false,published:false,approved:false,
   model_input_sha256:"90fdee48deb934c0bdb5fd81605f9b74e417b9094141e1be47a5f0c2e1da6228",model_response_sha256:"a3f4fe1c5673f934af664a7d522e137c702eb5175d0af68f45aeb6e2a6624ee6",
   usage:{tokens_in:1094,tokens_out:85,total_tokens:1179}};
 assert.equal(candidate.digest,"516b36c75e8e5c1e2edb608b376a519dd0e98ff1226c1c9861de783ee484a32e");
 assert.equal(candidate.receipt_hash,"b963ec42d35b3bae761b46c5ddb847eb0d72cf23a57ff12419cb19aec0746aaf");
 assert.equal(reviewHash(input),semanticInputHash);
 assert.equal(reviewHash(output),semanticResultHash);
 function pair(out=output,taskInput=input,taskId=semanticTaskId,runId=semanticRunId){
   const result_hash=reviewHash(out),worker_id="hocker-one-unified:test:00000000-0000-4000-8000-000000000000";
   const evidence=[{kind:"verified_syntia_specialist_renewal_review_v1",task_id:taskId,run_id:runId,worker_id,proposal_digest:out.proposal_digest,
     receipt_hash:out.receipt_hash,source_sha256:out.source.document_sha256,input_sha256:reviewHash(taskInput),output_sha256:result_hash,
     model_input_sha256:out.model_input_sha256,model_response_sha256:out.model_response_sha256}];
   const task={id:taskId,project_id:"hocker-one",agi_id:"syntia",idempotency_key:SRE_RENEWAL_REVIEW_KEY,created_by:"00000000-0000-4000-8000-000000000001",
     attempt_count:1,max_attempts:1,status:"completed",input:taskInput,output:out,result_hash,evidence,error:null};
   const run={id:runId,task_id:task.id,project_id:"hocker-one",agi_id:"syntia",worker_id,status:"completed",provider:out.provider,model:out.model,
     attempt:1,input:taskInput,output:out,result_hash,evidence,error:null};
   return {task,run};
 }
 return {rows,renewed,input,output,pair,...pair()};
}

test("semantic correction binds the precise consumed renewal review and reviewed claims without granting publication",()=>{
 const {rows,task,run}=semanticFixture();
 assert.equal(verifySreRenewalReviewRun(rows,task,run,semanticNow)?.status,"verified_renewal_review");
 const before=structuredClone({rows,task,run});
 const correction=verifySreRenewalSemanticCorrection(rows,task,run,semanticNow);
 assert.ok(correction);
 assert.equal(correction.status,"verified_renewal_semantic_correction");
 assert.equal(correction.proposal_id,task.input.proposal_id);
 assert.equal(correction.task_id,semanticTaskId);
 assert.equal(correction.run_id,semanticRunId);
 assert.equal(correction.result_hash,semanticResultHash);
 assert.equal(correction.source_url,SRE_URL);
 assert.equal(correction.observed_at,semanticObservation.observed_at);
 assert.equal(correction.original_assessment_defect,true);
 assert.equal(correction.proposal_support,"supported");
 assert.equal(correction.original_semantic_quality,"not_passed");
 assert.equal(correction.approved,false);
 assert.equal(correction.published,false);
 assert.equal(correction.publication_authority,false);
 assert.equal(correction.model_calls,0);
 assert.deepEqual(correction.claims.map(({id,passage_id,passage_sha256,support})=>({id,passage_id,passage_sha256,support})),[
   ...["dependency_response_size","dependency_latency","dependency_response_codes","dependency_rpc_method","dependency_peer_job"].map(id=>({id,passage_id:"dependencies",passage_sha256:receiptObservation.passages[0].sha256,support:"supported"})),
   ...["resource_tracking","resource_open_file_descriptors","resource_queue_wait_times"].map(id=>({id,passage_id:"resources",passage_sha256:receiptObservation.passages[1].sha256,support:"supported"})),
 ]);
 assert.ok(correction.claims.every(claim=>typeof claim.finding_es==="string"&&claim.finding_es.trim().length>0));
 assert.ok(Array.isArray(correction.corrected_limitations)&&correction.corrected_limitations.length>0);
 assert.equal(correction.provenance.kind,"reviewed_exact_passage_manifest");
 assert.equal(correction.provenance.document_sha256,receiptObservation.document_sha256);
 assert.equal(correction.provenance.proposal_digest,task.input.proposal_digest);
 assert.equal(correction.provenance.receipt_hash,task.input.receipt_hash);
 assert.deepEqual(correction.provenance.source_passages,receiptObservation.passages);
 assert.equal(correction.provenance.review_receipt_url,"https://github.com/HockerAGI/hocker.one/issues/306#issuecomment-8132989756");
 assert.deepEqual(verifySreRenewalSemanticCorrection(rows,task,run,semanticNow),correction);
 assert.deepEqual({rows,task,run},before);
 assert.ok(!JSON.stringify(correction).includes("excerpts"));
});

test("semantic correction rejects other coherent advisory runs and rehashed but unreviewed claims",()=>{
 const {rows,input,output,pair}=semanticFixture();
 const cases=[
   pair(output,input,"other-task",semanticRunId),
   pair(output,input,semanticTaskId,"other-run"),
   pair({...output,assessment:{...output.assessment,limitations:"Distinta limitación."}}),
   pair({...output,assessment:{...output.assessment,assessment:"partial"}}),
   pair({...output,source:{...output.source,observed_at:"2026-12-27T23:10:42.000Z"}}),
   pair({...output,model_input_sha256:"a".repeat(64)}),
   pair({...output,model_response_sha256:"b".repeat(64)}),
   pair({...output,usage:{tokens_in:1095,tokens_out:85,total_tokens:1180}}),
 ];
 for(const {task,run} of cases){
   assert.equal(verifySreRenewalReviewRun(rows,task,run,semanticNow)?.status,"verified_renewal_review");
   assert.equal(verifySreRenewalSemanticCorrection(rows,task,run,semanticNow),null);
 }
});

test("semantic correction fails closed for stale evidence, tampering, or implicit approval",()=>{
 const {rows,renewed,input,output,pair,task,run}=semanticFixture();
 for(const altered of [{approved:true},{published:true},{external_writes_executed:true},{model_tools_executed:1},{no_paid_fallback:false},
   {source:{...output.source,document_sha256:"a".repeat(64)}},
   {source:{...output.source,passages:[output.source.passages[0],{...output.source.passages[1],sha256:"b".repeat(64)}]}},
   {receipt_hash:"a".repeat(64)},{proposal_digest:"a".repeat(64)}]){
   const invalid=pair({...output,...altered});
   assert.equal(verifySreRenewalSemanticCorrection(rows,invalid.task,invalid.run,semanticNow),null);
 }
 for(const altered of [{owner_authorized:false},{free_only:false},{no_model_tools:false}]){
   const invalid=pair(output,{...input,...altered});
   assert.equal(verifySreRenewalSemanticCorrection(rows,invalid.task,invalid.run,semanticNow),null);
 }
 assert.equal(verifySreRenewalSemanticCorrection(rows,{...task,evidence:[]},run,semanticNow),null);
 assert.equal(verifySreRenewalSemanticCorrection(rows,task,{...run,evidence:[]},semanticNow),null);
 assert.equal(verifySreRenewalSemanticCorrection(rows,{...task,status:"running"},run,semanticNow),null);
 assert.equal(verifySreRenewalSemanticCorrection(rows,task,{...run,attempt:2},semanticNow),null);
 assert.equal(verifySreRenewalSemanticCorrection(rows,task,run,Date.parse(renewed.expires_at)),null);
 assert.equal(verifySreRenewalSemanticCorrection(rows,task,run,Date.parse(semanticObservation.observed_at)-1),null);
 const tampered=structuredClone(rows);
 tampered.events[1].evidence.specialist_research.renewal.scope="changed";
 assert.equal(verifySreRenewalSemanticCorrection(tampered,task,run,semanticNow),null);
 assert.equal(verifySreRenewalSemanticCorrection({...rows,reviews:[{project_id:"hocker-one",learning_event_id:renewed.id}]},task,run,semanticNow),null);
});

/** Ephemeral test-only Ed25519 keys; never use or provision a real identity here. */
function vertxProofFixture(){
 const {rows,task,run,renewed}=semanticFixture();
 const {publicKey,privateKey}=generateKeyPairSync("ed25519");
 const der=publicKey.export({type:"spki",format:"der"});
 const trust={public_key_spki:der.toString("base64url"),key_fingerprint:createHash("sha256").update(der).digest("hex"),signer_revision:"a".repeat(40)};
 const challenge={challenge_id:"b2f82263-a111-4ece-80d8-23de37b59222",nonce:"b".repeat(64),
   issued_at:new Date(semanticNow-60_000).toISOString(),expires_at:new Date(semanticNow+60_000).toISOString(),
   reviewer_task_id:"ab96992f-edd2-4b78-9360-3d03a9d9cf7b",reviewer_run_id:"09deb4cd-94db-4dce-9465-ae3615a4346a"};
 const transcript=buildVertxReviewTranscript(rows,task,run,trust,challenge,"supported_within_scope",semanticNow);
 assert.ok(transcript);
 const signed=value=>({transcript:value,signature:sign(null,Buffer.from(JSON.stringify(value),"utf8"),privateKey).toString("base64url")});
 return {rows,task,run,renewed,trust,challenge,transcript,signed,envelope:signed(transcript)};
}

test("VERTX proof verifies only the exact corrected evidence and trusted identity, never approval or replay consumption",()=>{
 const {rows,task,run,trust,challenge,transcript,envelope,signed}=vertxProofFixture();
 const before=structuredClone({rows,task,run,trust,challenge,envelope});
 const proof=verifyVertxReviewSignature(rows,task,run,trust,challenge,envelope,semanticNow);
 assert.ok(proof);
 assert.equal(proof.status,"verified_vertx_review_signature");
 assert.equal(proof.identity_signature_verified,true);
 assert.equal(proof.decision,"supported_within_scope");
 assert.equal(proof.key_fingerprint,trust.key_fingerprint);
 assert.equal(proof.challenge_id,challenge.challenge_id);
 assert.match(proof.transcript_sha256,/^[a-f0-9]{64}$/);
 assert.equal(proof.challenge_consumed,false);
 assert.equal(proof.replay_protection,"not_persisted");
 assert.equal(proof.formal_learning_review,false);
 assert.equal(proof.owner_decision_required,true);
 assert.equal(proof.approved,false);
 assert.equal(proof.published,false);
 assert.equal(proof.publication_authority,false);
 assert.deepEqual(verifyVertxReviewSignature(rows,task,run,trust,challenge,envelope,semanticNow),proof);
 assert.deepEqual({rows,task,run,trust,challenge,envelope},before);
 for(const decision of ["needs_changes","rejected"]){
   const alternate=buildVertxReviewTranscript(rows,task,run,trust,challenge,decision,semanticNow);
   assert.equal(verifyVertxReviewSignature(rows,task,run,trust,challenge,signed(alternate),semanticNow)?.decision,decision);
 }
 assert.equal(buildVertxReviewTranscript(rows,task,run,trust,challenge,"approved",semanticNow),null);
 assert.equal(transcript.project_id,"hocker-one");
 assert.equal(transcript.issuer,"vertx");
 assert.equal(transcript.subject,"vertx");
 assert.equal(transcript.audience,"hocker-one");
});

test("VERTX proof rejects an untrusted key, malformed encoding, and every altered signed binding",()=>{
 const {rows,task,run,trust,challenge,transcript,envelope,signed}=vertxProofFixture();
 const verify=(candidate= envelope,t=trust,c=challenge)=>verifyVertxReviewSignature(rows,task,run,t,c,candidate,semanticNow);
 const {publicKey,privateKey}=generateKeyPairSync("ed25519");
 const wrongDer=publicKey.export({type:"spki",format:"der"});
 const wrongTrust={...trust,public_key_spki:wrongDer.toString("base64url"),key_fingerprint:createHash("sha256").update(wrongDer).digest("hex")};
 assert.equal(verify(envelope,wrongTrust),null);
 assert.equal(verify({...envelope,signature:sign(null,Buffer.from(JSON.stringify(transcript)),privateKey).toString("base64url")}),null);
 for(const invalid of ["",envelope.signature+"=",envelope.signature.slice(1),"*".repeat(86),Buffer.alloc(64).toString("base64url")]){
   assert.equal(verify({...envelope,signature:invalid}),null);
 }
 assert.equal(verify(envelope,{...trust,public_key_spki:trust.public_key_spki+"="}),null);
 assert.equal(verify(envelope,{...trust,key_fingerprint:"f".repeat(64)}),null);
 assert.equal(verify(envelope,{...trust,signer_revision:"c".repeat(40)}),null);
 for(const [field,value] of Object.entries(transcript)){
   if(field==="decision")continue;
   const altered={...transcript,[field]:typeof value==="string"?value+"-changed":null};
   assert.equal(verify(signed(altered)),null,field);
 }
 assert.equal(verify(signed({...transcript,approved:true})),null);
 assert.equal(verify({...envelope,extra:true}),null);
 assert.equal(verify(envelope,{...trust,algorithm:"none"}),null);
});

test("VERTX proof fails closed for expired or mismatched challenges, evidence alteration and missing trust",()=>{
 const {rows,task,run,renewed,trust,challenge,envelope}=vertxProofFixture();
 const verify=(r=rows,t=task,u=run,k=trust,c=challenge,now=semanticNow)=>verifyVertxReviewSignature(r,t,u,k,c,envelope,now);
 assert.equal(verify(rows,task,run,null),null);
 assert.equal(verify(rows,task,run,trust,null),null);
 assert.equal(verify(rows,task,run,trust,challenge,Date.parse(challenge.issued_at)-1),null);
 assert.equal(verify(rows,task,run,trust,challenge,Date.parse(challenge.expires_at)),null);
 assert.equal(verify(rows,task,run,trust,challenge,Date.parse(renewed.expires_at)),null);
 for(const changed of [{nonce:"c".repeat(64)},{challenge_id:"2d55fd60-3306-405d-b0f4-ccbf225ac587"},{reviewer_task_id:task.id},{reviewer_run_id:run.id},
   {issued_at:new Date(semanticNow+1000).toISOString()},{expires_at:new Date(semanticNow+360_000).toISOString()},{extra:true}]){
   assert.equal(verify(rows,task,run,trust,{...challenge,...changed}),null);
 }
 assert.equal(verify({...rows,reviews:[{project_id:"hocker-one",learning_event_id:renewed.id}]}),null);
 assert.equal(verify(rows,{...task,result_hash:"c".repeat(64)}),null);
 assert.equal(verify(rows,task,{...run,agi_id:"vertx"}),null);
 const altered=structuredClone(rows);
 altered.events[1].evidence.specialist_research.renewal.scope="other";
 assert.equal(verify(altered),null);
});

test("VERTX proof preparation status does not claim a live or authorized reviewer",()=>{
 assert.deepEqual(VERTX_REVIEW_PREPARATION,{status:"signature_verifier_prepared",identity_provisioned:false,reviewer_activated:false,
  replay_protection:"not_persisted",formal_learning_review:false,owner_decision_required:true,approved:false,published:false});
 assert.ok(Object.isFrozen(VERTX_REVIEW_PREPARATION));
});

// Generated disposable keys and projected rows exercise the pure contract.
// No actual challenge issuance, transaction, signer or review is activated.
function vertxDurableFixture(){
 const base=vertxProofFixture(),{rows,task,run,trust,challenge,envelope}=base;
 const context={owner_id:task.created_by,worker_id:"vertx-independent:9c2f1021-f20d-4c85-b8ab-6532dccc7654",
   provider:"fixture-provider",model:"fixture-review-model"};
 const reservation=buildVertxDurableReservation(rows,task,run,trust,challenge,context,semanticNow);
 assert.ok(reservation);
 const timestamp=new Date(semanticNow-10000).toISOString(),runTimestamp=timestamp;
 const active={observed_at:new Date(semanticNow).toISOString(),tasks:[{id:challenge.reviewer_task_id,project_id:"hocker-one",
   agi_id:"vertx",assigned_to:"vertx",created_by:context.owner_id,task_type:"analysis",status:"working",idempotency_key:reservation.idempotency_key,
   attempt_count:1,max_attempts:1,requires_approval:false,write_policy:"draft_only",payload:reservation.payload,input:reservation.input,
   output:{},evidence:[],result_hash:null,error:null,lock_owner:context.worker_id,created_at:timestamp,locked_at:timestamp,started_at:timestamp,completed_at:null}],
  runs:[{id:challenge.reviewer_run_id,task_id:challenge.reviewer_task_id,project_id:"hocker-one",agi_id:"vertx",status:"running",
   worker_id:context.worker_id,provider:context.provider,model:context.model,attempt:1,input:reservation.input,output:{},evidence:[],
   result_hash:null,error:null,created_at:runTimestamp,started_at:runTimestamp,finished_at:null}]};
 const proposed=proposeVertxDurableReceipt(rows,task,run,trust,challenge,context,active,envelope);
 assert.ok(proposed);
 const completed=new Date(semanticNow+1000).toISOString(),terminal=structuredClone(active);
 terminal.observed_at=new Date(semanticNow+2000).toISOString();
 const evidence=[{kind:"vertx-durable-receipt-link-v1",task_id:challenge.reviewer_task_id,run_id:challenge.reviewer_run_id,
   reservation_sha256:reservation.reservation_sha256,receipt_sha256:proposed.receipt_sha256}];
 Object.assign(terminal.tasks[0],{status:"completed",output:structuredClone(proposed.receipt),evidence:structuredClone(evidence),
   result_hash:proposed.receipt_sha256,completed_at:completed});
 Object.assign(terminal.runs[0],{status:"completed",output:structuredClone(proposed.receipt),evidence:structuredClone(evidence),
   result_hash:proposed.receipt_sha256,finished_at:completed});
 return {...base,context,reservation,active,proposed,terminal};
}

test("VERTX durable contract binds one immutable proposal key and exact projected reviewer reservation without writes",()=>{
 const {rows,task,run,trust,challenge,context,reservation,active,proposed,envelope}=vertxDurableFixture();
 const before=structuredClone({rows,task,run,trust,challenge,context,active,envelope});
 assert.equal(reservation.idempotency_key,"vertx-sre-durable-receipt-v1:"+active.tasks[0].input.proposal_id+":one-time");
 assert.equal(reservation.status,"vertx_reservation_contract_prepared");
 assert.equal(reservation.database_reservation_created,false);
 assert.equal(reservation.input.owner_aal2_required,true);
 assert.equal(reservation.input.no_auto_dispatch,true);
 assert.equal(reservation.input.no_external_actions,true);
 assert.equal(reservation.transaction_gate,"dedicated_transaction_required");
 assert.equal(reservation.challenge_consumed,false);
 assert.equal(proposed.status,"vertx_receipt_proposed");
 assert.equal(proposed.persistence_verified,false);
 assert.equal(proposed.challenge_consumed,false);
 assert.equal(proposed.formal_learning_review,false);
 assert.equal(proposed.approved,false);
 assert.equal(proposed.published,false);
 assert.equal(proposed.receipt_sha256,reviewHash(proposed.receipt));
 assert.equal(proposed.receipt.reservation_sha256,reservation.reservation_sha256);
 assert.deepEqual(proposed.receipt.envelope,envelope);
 const alternative=buildVertxDurableReservation(rows,task,run,trust,{...challenge,nonce:"e".repeat(64)},context,semanticNow);
 assert.ok(alternative);
 assert.equal(alternative.idempotency_key,reservation.idempotency_key,"another nonce may not reserve another task for this proposal");
 assert.notEqual(alternative.reservation_sha256,reservation.reservation_sha256);
 assert.deepEqual(proposeVertxDurableReceipt(rows,task,run,trust,challenge,context,active,envelope),proposed);
 assert.deepEqual({rows,task,run,trust,challenge,context,active,envelope},before);
 for(const altered of [{owner_id:"00000000-0000-4000-8000-000000000002"},{worker_id:run.worker_id},
   {worker_id:"vertx-independent:"+challenge.reviewer_run_id},{provider:""},{model:""},{allow_actions:true}]){
   assert.equal(buildVertxDurableReservation(rows,task,run,trust,challenge,{...context,...altered},semanticNow),null);
 }
 assert.equal(buildVertxDurableReservation(rows,task,run,trust,challenge,context,Date.parse(challenge.expires_at)),null);
});

test("VERTX durable contract rejects active snapshot tampering, generic worker, duplicate rows, expired clock and receipt replay",()=>{
 const {rows,task,run,trust,challenge,context,active,envelope,terminal}=vertxDurableFixture();
 const propose=(s=active,k=trust,c=challenge,p=context,e=envelope)=>proposeVertxDurableReceipt(rows,task,run,k,c,p,s,e);
 const mutate=(kind,field,value)=>{const clone=structuredClone(active);clone[kind][0][field]=value;return clone;};
 for(const [field,value] of Object.entries({id:challenge.challenge_id,project_id:"foreign-project",agi_id:"syntia",assigned_to:"nova",
   created_by:"2c2d7509-942d-4978-91ff-b9cba0de4659",task_type:"action",status:"queued",idempotency_key:"other",attempt_count:2,
   max_attempts:2,requires_approval:true,write_policy:"allow",payload:{},input:{},output:{fake:true},evidence:[{}],
   result_hash:"a".repeat(64),error:"failed",lock_owner:run.worker_id,created_at:"invalid",locked_at:challenge.expires_at,
   started_at:challenge.expires_at,completed_at:active.observed_at})){
   assert.equal(propose(mutate("tasks",field,value)),null,"task "+field);
 }
 for(const [field,value] of Object.entries({id:challenge.challenge_id,task_id:task.id,project_id:"foreign-project",agi_id:"syntia",
   status:"completed",worker_id:run.worker_id,provider:"other",model:"other",attempt:2,input:{},output:{fake:true},evidence:[{}],
   result_hash:"a".repeat(64),error:"failed",created_at:"invalid",started_at:challenge.expires_at,finished_at:active.observed_at})){
   assert.equal(propose(mutate("runs",field,value)),null,"run "+field);
 }
 for(const altered of [{tasks:[]},{runs:[]},{tasks:[active.tasks[0],active.tasks[0]]},{runs:[active.runs[0],active.runs[0]]},
   {observed_at:challenge.expires_at},{observed_at:challenge.issued_at},{observed_at:"2026-02-30T00:00:00Z"},{observed_at:semanticNow},
   {new_authority:true}]){
   assert.equal(propose({...active,...altered}),null);
 }
 const accessorRows=[];
 Object.defineProperty(accessorRows,"0",{enumerable:true,get(){throw Error("must not invoke row accessor")}});
 assert.equal(propose({...active,tasks:accessorRows}),null);
 const hiddenRows=[active.tasks[0]];
 Object.defineProperty(hiddenRows,"hidden",{value:true});
 assert.equal(propose({...active,tasks:hiddenRows}),null);
 assert.equal(propose(terminal),null,"a completed pair cannot provide a second proposed receipt");
 assert.equal(propose(active,{...trust,signer_revision:"c".repeat(40)}),null);
 assert.equal(propose(active,trust,{...challenge,nonce:"f".repeat(64)}),null);
 assert.equal(propose(active,trust,challenge,{...context,model:"other"}),null);
 assert.equal(propose(active,trust,challenge,context,{...envelope,signature:"x".repeat(86)}),null);
 // Valid exact DB timestamp at the final microsecond before expiry; equal
 // to the deadline is not accepted, even on different UTC serialization.
 const expires=Date.parse(challenge.expires_at);
 const before=new Date(expires-1).toISOString().replace("999Z","999999+00:00");
 assert.ok(propose({...active,observed_at:before}));
 assert.equal(propose({...active,observed_at:challenge.expires_at.replace(".000Z",".000000+00:00")}),null);
});

test("VERTX durable readback verifies exact terminal signed receipt and transaction clock shape, never single-use consumption or approval",()=>{
 const {rows,task,run,trust,challenge,context,active,terminal,proposed}=vertxDurableFixture();
 const read=(s=terminal,k=trust,c=challenge,p=context)=>verifyVertxDurableReadback(rows,task,run,k,c,p,s);
 const result=read();
 assert.ok(result);
 assert.equal(result.status,"vertx_receipt_readback_content_verified");
 assert.equal(result.receipt_sha256,proposed.receipt_sha256);
 assert.equal(result.signature_verified,true);
 assert.equal(result.stored_content_verified,true);
 assert.equal(result.atomic_persistence_verified,false);
 assert.equal(result.replay_protection_verified,false);
 assert.equal(result.challenge_consumed,false);
 assert.equal(result.formal_learning_review,false);
 assert.equal(result.owner_decision_required,true);
 assert.equal(result.approved,false);
 assert.equal(result.published,false);
 assert.equal(result.publication_authority,false);
 assert.equal(result.transaction_gate,"dedicated_transaction_required");
 assert.deepEqual(read(),result,"readback may repeat, never a second consume");
 assert.ok(read({...terminal,observed_at:new Date(Date.parse(challenge.expires_at)+1000).toISOString()}),
   "valid historical completion can be read after challenge expiry without authorizing further action");
 assert.equal(read(active),null);
 for(const kind of ["tasks","runs"])for(const [field,value] of Object.entries({
   status:"working",project_id:"foreign",agi_id:"syntia",input:{},output:{},evidence:[],result_hash:"e".repeat(64),error:"changed"})){
   const clone=structuredClone(terminal);clone[kind][0][field]=value;
   assert.equal(read(clone),null,kind+" "+field);
 }
 const tampered=structuredClone(terminal);
 for(const row of [...tampered.tasks,...tampered.runs]){
   row.output.envelope.signature="q".repeat(86);
   row.result_hash=reviewHash(row.output);
   row.evidence[0].receipt_sha256=row.result_hash;
 }
 assert.equal(read(tampered),null,"consistent rehash cannot substitute for the actual signature");
 const changedEvidence=structuredClone(terminal);
 changedEvidence.runs[0].evidence[0].task_id=task.id;
 assert.equal(read(changedEvidence),null);
 assert.equal(read({...terminal,tasks:[...terminal.tasks,...terminal.tasks]}),null);
 assert.equal(read({...terminal,runs:[...terminal.runs,...terminal.runs]}),null);
 assert.equal(read(terminal,{...trust,signer_revision:"c".repeat(40)}),null);
 assert.equal(read(terminal,trust,{...challenge,nonce:"f".repeat(64)}),null);
 assert.equal(read(terminal,trust,challenge,{...context,worker_id:"vertx-independent:8aff8e61-6bf0-49d9-af5c-3352506e51e5"}),null);
 const changedClock=structuredClone(terminal);
 changedClock.tasks[0].completed_at=changedClock.runs[0].finished_at=challenge.expires_at;
 changedClock.observed_at=new Date(Date.parse(challenge.expires_at)+1000).toISOString();
 assert.equal(read(changedClock),null,"deadline is exclusive");
 changedClock.tasks[0].completed_at=changedClock.runs[0].finished_at=new Date(semanticNow-11000).toISOString();
 assert.equal(read(changedClock),null,"completion before run start");
 const mismatched=structuredClone(terminal);
 mismatched.runs[0].finished_at=mismatched.tasks[0].completed_at.replace(".000Z",".000001+00:00");
 assert.equal(read(mismatched),null,"same millisecond but different transaction instant");
 assert.equal(read({...terminal,observed_at:active.observed_at}),null,"readback clock before terminal clock");
});


test("VERTX requires all five active and terminal reservation clocks to match the single trusted DB sample",()=>{
 const {rows,task,run,trust,challenge,context,active,terminal,envelope}=vertxDurableFixture();
 const propose=s=>proposeVertxDurableReceipt(rows,task,run,trust,challenge,context,s,envelope);
 const read=s=>verifyVertxDurableReadback(rows,task,run,trust,challenge,context,s);
 assert.ok(propose(active));
 assert.ok(read(terminal));
 const reserved=active.tasks[0].created_at;
 const next=new Date(Date.parse(reserved)+1).toISOString();
 for(const [kind,field] of [["tasks","created_at"],["tasks","locked_at"],["tasks","started_at"],["runs","created_at"],["runs","started_at"]]){
   for(const [original,check] of [[active,propose],[terminal,read]]){
     for(const changed of [next,reserved.replace(".000Z",".000001+00:00")]){
       const copy=structuredClone(original);
       copy[kind][0][field]=changed;
       assert.notEqual(changed,reserved);
       assert.equal(check(copy),null,kind+" "+field+" differs from reservation clock");
     }
   }
 }
 // Equivalent UTC formatting is allowed, but matching only milliseconds is not.
 for(const [original,check] of [[active,propose],[terminal,read]]){
   const copy=structuredClone(original);
   copy.runs[0].created_at=reserved.replace(".000Z",".000000+00:00");
   assert.ok(check(copy));
 }
});
