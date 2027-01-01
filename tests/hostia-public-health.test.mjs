import test from "node:test";
import assert from "node:assert/strict";
import { probePublicService, classifyCertificate, SERVICE_TARGETS, assertHealthGrant, hostiaHealthGrant, summarizeHostiaMonitorCoverage } from "../src/lib/hostia-public-health.ts";
const now=Date.parse("2026-12-20T07:30:00Z");
const calls=[];
const fixture=(body,status=200)=>({now:()=>now,lookup:async hostname=>{calls.push(["dns",hostname]);return 2},certificate:async hostname=>{calls.push(["tls",hostname]);return {tls_state:"valid",certificate_expires_at:"2027-02-01T00:00:00.000Z"}},fetcher:async(url,init)=>{calls.push(["http",String(url),init.method,init.redirect,init.credentials]);return Response.json(body,{status})}});
const hocker={ok:true,status:"online",service:"hocker-one",timestamp:new Date(now).toISOString()};
const worker={ok:true,service:"hocker-nova-coordinator",mode:"observe_only",dedicated_runtime:false,task_executor:false};
test("fixed HTTPS destinations; evidence from exact public route only, no claims of uptime",async()=>{
 calls.length=0;
 const a=await probePublicService("vercel",fixture(hocker)); const b=await probePublicService("cloudflare",fixture(worker));
 assert.equal(a.summary.http_state,"reachable");assert.equal(b.summary.http_state,"reachable");assert.equal(a.summary.dns_state,"resolved");assert.equal(b.summary.tls_state,"valid");
 assert.equal(a.summary.uptime_verified,false);assert.equal(b.summary.cron_verified,false);assert.equal(b.summary.authenticated_endpoints_verified,false);
 for(const tool of ["vercel","cloudflare"]){const url=SERVICE_TARGETS[tool].url;assert.ok(calls.some(x=>x[0]==="http"&&x[1]===url&&x[2]==="GET"&&x[3]==="manual"&&x[4]==="omit"))}
 await assert.rejects(probePublicService("https://example.com",fixture({})));
});
test("non-200, redirects, stale or wrong contract, denied/network observations are not healthy",async()=>{
 for (const [body,status,expected] of [[hocker,503,"http_error"],[hocker,302,"redirected"],[hocker,403,"restricted"],[{...hocker,service:"foreign"},200,"contract_mismatch"],[{...hocker,timestamp:"2025-01-01T00:00:00Z"},200,"contract_mismatch"]]){
  const a=await probePublicService("vercel",fixture(body,status));assert.equal(a.summary.http_state,expected);
 }
 const a=await probePublicService("cloudflare",{...fixture(worker),fetcher:async()=>{throw Error("secret not logged")},lookup:async()=>{throw Error("DNS")},certificate:async()=>{throw Error("TLS")}});
 assert.equal(a.summary.http_state,"unknown");assert.equal(a.summary.dns_state,"unknown");assert.equal(a.summary.tls_state,"unknown");assert.doesNotMatch(JSON.stringify(a),/secret/);
});
test("certificate warning is based on expiry, authorization and bounded date",()=>{
 assert.equal(classifyCertificate(true,"2026-12-20T08:00:00Z",now).tls_state,"expiring");
 assert.equal(classifyCertificate(true,"2026-12-19T08:00:00Z",now).tls_state,"invalid_certificate");
 assert.equal(classifyCertificate(false,"2027-02-01T00:00:00Z",now).tls_state,"invalid_certificate");
 assert.equal(classifyCertificate(true,"bad",now).tls_state,"unknown");
});
test("new production scope is not previous grant or broad execution",()=>{
 const env={VERCEL_ENV:"production",AGI_FREE_NOVA_HOSTIA_CHAT_HEALTH_ENABLED:"true"};
 const row={project_id:"hocker-one",agi_id:"hostia",tool_key:"vercel",enabled:false,permission_level:"read_guarded",policy:{execution_enabled:false,owner_gate_required:true,writes_blocked_by_default:true,bounded_health_observation:hostiaHealthGrant("vercel")}};
 assert.doesNotThrow(()=>assertHealthGrant("vercel",row,env));
 for(const bad of [{...row,enabled:true},{...row,agi_id:"nova"},{...row,policy:{...row.policy,bounded_health_observation:null}},{...row,tool_key:"cloudflare"}])assert.throws(()=>assertHealthGrant("vercel",bad,env));
 assert.throws(()=>assertHealthGrant("vercel",row,{...env,VERCEL_ENV:"preview"}));
});


test("200 body transport failures remain unknown; invalid JSON and oversized body are contract mismatches",async()=>{
 const broken=await probePublicService("vercel",{...fixture(hocker),fetcher:async()=>new Response(new ReadableStream({start(controller){controller.error(new DOMException("transport failure","TimeoutError"))}}),{status:200})});
 assert.equal(broken.summary.http_state,"unknown");assert.equal(broken.summary.http_status,"200");
 for(const body of ["not json","x".repeat(4097)]){
  const mismatch=await probePublicService("vercel",{...fixture(hocker),fetcher:async()=>new Response(body,{status:200})});
  assert.equal(mismatch.summary.http_state,"contract_mismatch");assert.equal(mismatch.summary.http_status,"200");
 }
});

test("monitor sample coverage separates sparse confirmed checks, non-passing or missing evidence from uptime",async()=>{
 const start=now,end=now+60*60000;
 const obs1=await probePublicService("vercel",fixture(hocker));
 const obs2=await probePublicService("cloudflare",fixture(worker));
 const at=(o,t)=>({...o,checked_at:new Date(t).toISOString()});
 const sample=(id,t,observations,pass)=>({run_id:id,job_id:id+100,head_sha:"a".repeat(40),
  step_conclusion:pass?"success":"failure",report:{version:"hostia-public-health-v1",checked_at:new Date(t+1000).toISOString(),observations:observations.map(o=>at(o,t)),all_checks_passed:pass,uptime_verified:false,external_writes_executed:false}});
 const a=sample(1,start+5*60000,[obs1,obs2],true);
 const b=sample(2,start+35*60000,[obs1,{...obs2,summary:{...obs2.summary,http_state:"unknown",http_status:null}}],false);
 const missing={run_id:3,job_id:103,head_sha:"b".repeat(40),step_conclusion:"skipped",report:null};
 const result=summarizeHostiaMonitorCoverage([b,missing,a],{start_ms:start,end_ms:end});
 assert.equal(result.nominal_interval_count,4);
 assert.equal(result.supplied_run_count,3);
 assert.equal(result.observed_sample_count,2);
 assert.equal(result.unconfirmed_run_count,1);
 assert.equal(result.passing_sample_count,1);
 assert.equal(result.nonpassing_sample_count,1);
 assert.equal(result.sample_count_to_nominal_ratio,0.5);
 assert.equal(result.largest_unobserved_gap_ms,30*60000);
 assert.equal(result.coverage_state,"sparse");
 assert.equal(result.uptime_verified,false);
 assert.equal(result.outage_duration_verified,false);
 assert.equal(result.source_listing_completeness_verified,false);
 assert.equal(result.services.vercel.passing,2);
 assert.equal(result.services.cloudflare.passing,1);
 assert.equal(result.services.cloudflare.unknown,1);
 assert.throws(()=>summarizeHostiaMonitorCoverage([a,a],{start_ms:start,end_ms:end}),/HOSTIA_MONITOR_SAMPLE_INVALID/);
 assert.throws(()=>summarizeHostiaMonitorCoverage([{...a,report:{...a.report,all_checks_passed:false}}],{start_ms:start,end_ms:end}),/HOSTIA_MONITOR_SAMPLE_INVALID/);
 assert.throws(()=>summarizeHostiaMonitorCoverage([{...a,report:{...a.report,observations:[obs1,obs1]}}],{start_ms:start,end_ms:end}),/HOSTIA_MONITOR_SAMPLE_INVALID/);
 assert.throws(()=>summarizeHostiaMonitorCoverage([{...a,report:{...a.report,checked_at:new Date(end+1000).toISOString()}}],{start_ms:start,end_ms:end}),/HOSTIA_MONITOR_SAMPLE_INVALID/);
 for(const code of ["503","403","302"]){
  const inconsistent=sample(4,start+45*60000,[obs1,{...obs2,summary:{...obs2.summary,http_state:"unknown",http_status:code}}],false);
  assert.throws(()=>summarizeHostiaMonitorCoverage([inconsistent],{start_ms:start,end_ms:end}),/HOSTIA_MONITOR_SAMPLE_INVALID/);
 }
 const interrupted=sample(5,start+50*60000,[obs1,{...obs2,summary:{...obs2.summary,http_state:"unknown",http_status:"200"}}],false);
 assert.equal(summarizeHostiaMonitorCoverage([interrupted],{start_ms:start,end_ms:end}).services.cloudflare.unknown,1);
 const empty=summarizeHostiaMonitorCoverage([],{start_ms:start,end_ms:end});
 assert.equal(empty.coverage_state,"unobserved");assert.equal(empty.largest_unobserved_gap_ms,end-start);
});
