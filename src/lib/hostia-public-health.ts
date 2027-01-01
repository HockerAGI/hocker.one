import { lookup } from "node:dns/promises";
import { connect } from "node:tls";

export const SERVICE_TARGETS = {
  vercel: { url: "https://hockerone.vercel.app/api/health/ping", scope: "hostia_hocker_one_public_health", service: "hocker-one" },
  cloudflare: { url: "https://hocker-nova-coordinator.hocker-agi.workers.dev/health", scope: "hostia_coordinator_public_health", service: "hocker-nova-coordinator" },
} as const;
export type HostiaHealthTool = keyof typeof SERVICE_TARGETS;
type TlsState = {tls_state:"valid"|"expiring"|"invalid_certificate"|"unknown";certificate_expires_at:string|null};
type HealthDeps = {
  now?:()=>number;
  fetcher?:typeof fetch;
  lookup?:(hostname:string)=>Promise<number>;
  certificate?:(hostname:string, now:number)=>Promise<TlsState>;
};
export type HostiaHealthObservation = {
  tool_key:HostiaHealthTool; source_url:string; checked_at:string;
  scope:(typeof SERVICE_TARGETS)[HostiaHealthTool]["scope"];
  summary:Record<string,string|boolean|null>;
};
function record(v:unknown):Record<string,unknown> {return v && typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:{};}
function validTool(tool:HostiaHealthTool) {
  if (!(tool==="vercel" || tool==="cloudflare")) throw Error("HOSTIA_HEALTH_SCOPE_INVALID");
}
export function hostiaHealthGrant(tool:HostiaHealthTool) {
  validTool(tool);
  return {version:"hostia-public-health-v1",scope:SERVICE_TARGETS[tool].scope,enabled:true,owner_confirmation_required:true,external_writes:false};
}
export function assertHealthGrant(tool:HostiaHealthTool, assignment:unknown, env:NodeJS.ProcessEnv=process.env) {
  const expected=hostiaHealthGrant(tool),row=record(assignment),policy=record(row.policy),grant=record(policy.bounded_health_observation);
  if(env.VERCEL_ENV!=="production"||env.AGI_FREE_NOVA_HOSTIA_CHAT_HEALTH_ENABLED!=="true"||
     row.project_id!=="hocker-one"||row.agi_id!=="hostia"||row.tool_key!==tool||
     row.enabled!==false||row.permission_level!=="read_guarded"||policy.execution_enabled!==false||
     policy.owner_gate_required!==true||policy.writes_blocked_by_default!==true||
     Object.keys(grant).length!==Object.keys(expected).length||
     !Object.entries(expected).every(([key,val])=>grant[key]===val)) throw Error("HOSTIA_HEALTH_SCOPE_NOT_AUTHORIZED");
}
const LIMIT_MS=6000;
const unknownTls=():TlsState=>({tls_state:"unknown",certificate_expires_at:null});
export function classifyCertificate(authorized:boolean, expiry:unknown, now:number):TlsState {
  if (!authorized) return {tls_state:"invalid_certificate",certificate_expires_at:null};
  const expires=typeof expiry==="string"?Date.parse(expiry):NaN;
  if(!Number.isFinite(expires))return unknownTls();
  return {tls_state:expires<=now?"invalid_certificate":expires-now<=14*86400000?"expiring":"valid",
    certificate_expires_at:new Date(expires).toISOString()};
}
async function resolveCount(hostname:string):Promise<number> {
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    return await Promise.race([lookup(hostname,{all:true}).then(rows=>rows.length),
      new Promise<number>((_,reject)=>{timer=setTimeout(()=>reject(Error("DNS_TIMEOUT")),LIMIT_MS)})]);
  } finally { if(timer)clearTimeout(timer); }
}
function inspectTls(hostname:string, now:number):Promise<TlsState> {
  return new Promise(resolve=>{
    const socket=connect({host:hostname,port:443,servername:hostname,rejectUnauthorized:true,minVersion:"TLSv1.2"});
    let done=false;
    const finish=(state:TlsState)=>{if(done)return;done=true;clearTimeout(timer);socket.destroy();resolve(state);};
    const timer=setTimeout(()=>finish(unknownTls()),LIMIT_MS);
    socket.once("secureConnect",()=>{try{finish(classifyCertificate(socket.authorized,socket.getPeerCertificate().valid_to,now))}catch{finish(unknownTls())}});
    socket.on("error",(e:NodeJS.ErrnoException)=>{
      const invalid=["CERT_HAS_EXPIRED","CERT_NOT_YET_VALID","ERR_TLS_CERT_ALTNAME_INVALID","DEPTH_ZERO_SELF_SIGNED_CERT","SELF_SIGNED_CERT_IN_CHAIN","UNABLE_TO_VERIFY_LEAF_SIGNATURE","UNABLE_TO_GET_ISSUER_CERT_LOCALLY","CERT_REVOKED"].includes(e.code??"");
      finish(invalid?{tls_state:"invalid_certificate",certificate_expires_at:null}:unknownTls());
    });
  });
}
class InvalidHealthBody extends Error {}
async function readSmallJson(response:Response):Promise<unknown> {
  if(!response.body)throw new InvalidHealthBody("NO_BODY");
  const reader=response.body.getReader(),decoder=new TextDecoder();let size=0,raw="";
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>4096){void reader.cancel().catch(()=>{});throw new InvalidHealthBody("BODY_LIMIT")}raw+=decoder.decode(value,{stream:true});}try{return JSON.parse(raw+decoder.decode());}catch{throw new InvalidHealthBody("INVALID_JSON");}}
  finally{reader.releaseLock();}
}
async function httpProbe(tool:HostiaHealthTool, now:number, fetcher:typeof fetch) {
  try{
    const response=await fetcher(SERVICE_TARGETS[tool].url,{method:"GET",redirect:"manual",credentials:"omit",cache:"no-store",headers:{Accept:"application/json"},signal:AbortSignal.timeout(LIMIT_MS)});
    const status=String(response.status);
    if(response.status!==200){void response.body?.cancel().catch(()=>{});return {http_state:response.status>=300&&response.status<400?"redirected":[401,403].includes(response.status)?"restricted":"http_error",http_status:status};}
    let body:Record<string,unknown>;
    try{body=record(await readSmallJson(response));}
    catch(error){return {http_state:error instanceof InvalidHealthBody?"contract_mismatch":"unknown",http_status:status};}
    const ts=typeof body.timestamp==="string"?Date.parse(body.timestamp):NaN;
    const match=body.ok===true&&body.service===SERVICE_TARGETS[tool].service&&(tool==="vercel"?
      body.status==="online"&&Number.isFinite(ts)&&Math.abs(now-ts)<=120000:
      body.mode==="observe_only"&&body.dedicated_runtime===false&&body.task_executor===false);
    return {http_state:match?"reachable":"contract_mismatch",http_status:status};
  }catch{return {http_state:"unknown",http_status:null};}
}
/** Public DNS resolution, authenticated TLS handshake and exact HTTP contract; does not assert entire-platform uptime. */
export async function probePublicService(tool:HostiaHealthTool,deps:HealthDeps={}):Promise<HostiaHealthObservation> {
  validTool(tool);const target=SERVICE_TARGETS[tool],now=(deps.now??Date.now)(),host=new URL(target.url).hostname;
  const [http,dns,cert]=await Promise.all([
    httpProbe(tool,now,deps.fetcher??fetch),
    Promise.resolve().then(()=>(deps.lookup??resolveCount)(host)).then(n=>Number.isInteger(n)&&n>0?"resolved":"unknown").catch(()=>"unknown"),
    Promise.resolve().then(()=>(deps.certificate??inspectTls)(host,now)).catch(unknownTls),
  ]);
  return {tool_key:tool,source_url:target.url,scope:target.scope,checked_at:new Date(now).toISOString(),
    summary:{...http,dns_state:dns,...cert,uptime_verified:false,cron_verified:false,authenticated_endpoints_verified:false,authoritative_dns_config_verified:false}};
}


// A monitoring run is a point-in-time sample, never an interval of measured uptime.
// Callers obtain run/job/step metadata and the report from the actual workflow logs;
// this pure contract checks consistency, not the authenticity or completeness of that listing.
const MONITOR_INTERVAL_MS = 15 * 60_000;
type SampleServiceState = "passing" | "nonpassing" | "unknown";
const invalidSample = () => Error("HOSTIA_MONITOR_SAMPLE_INVALID");
function sampleTimestamp(value:unknown):number {
  if(typeof value!=="string")throw invalidSample();
  const ms=Date.parse(value);
  if(!Number.isFinite(ms)||new Date(ms).toISOString()!==value)throw invalidSample();
  return ms;
}
function sampleServiceState(observation:Record<string,unknown>,tool:HostiaHealthTool,reported:number):SampleServiceState {
  const target=SERVICE_TARGETS[tool],checked=sampleTimestamp(observation.checked_at),s=record(observation.summary);
  if(observation.tool_key!==tool||observation.source_url!==target.url||observation.scope!==target.scope||
     checked>reported||reported-checked>2*LIMIT_MS||
     s.uptime_verified!==false||s.cron_verified!==false||s.authenticated_endpoints_verified!==false||s.authoritative_dns_config_verified!==false)throw invalidSample();
  const http=s.http_state,dns=s.dns_state,tls=s.tls_state;
  if(typeof http!=="string"||!["reachable","redirected","restricted","http_error","contract_mismatch","unknown"].includes(http)||
     (dns!=="resolved"&&dns!=="unknown")||
     typeof tls!=="string"||!["valid","expiring","invalid_certificate","unknown"].includes(tls))throw invalidSample();
  const status=s.http_status;
  if(status!==null&&(typeof status!=="string"||!/^[1-5]\d\d$/.test(status)))throw invalidSample();
  if((http==="reachable"||http==="contract_mismatch")&&status!=="200")throw invalidSample();
  if(http==="unknown"&&status!==null&&status!=="200")throw invalidSample();
  if(http==="redirected"&&(typeof status!=="string"||!/^3\d\d$/.test(status)))throw invalidSample();
  if(http==="restricted"&&status!=="401"&&status!=="403")throw invalidSample();
  if(http==="http_error"&&(status===null||status==="200"||status==="401"||status==="403"||String(status).startsWith("3")))throw invalidSample();
  if(tls==="valid"||tls==="expiring"){
    const expires=sampleTimestamp(s.certificate_expires_at);
    if(classifyCertificate(true,new Date(expires).toISOString(),checked).tls_state!==tls)throw invalidSample();
  }else if(s.certificate_expires_at!==null){
    if(tls!=="invalid_certificate"||sampleTimestamp(s.certificate_expires_at)>checked)throw invalidSample();
  }
  if(http==="reachable"&&dns==="resolved"&&tls==="valid")return "passing";
  if((http!=="reachable"&&http!=="unknown")||(tls!=="valid"&&tls!=="unknown"))return "nonpassing";
  return "unknown";
}
export function summarizeHostiaMonitorCoverage(input:readonly unknown[],window:{start_ms:number;end_ms:number}) {
  const {start_ms:start,end_ms:end}=window;
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start||
     (end-start)%MONITOR_INTERVAL_MS!==0||end-start>31*86400000||!Array.isArray(input)||input.length>4000)
    throw Error("HOSTIA_MONITOR_WINDOW_INVALID");
  const tools:HostiaHealthTool[]=["vercel","cloudflare"],seenRuns=new Set<number>(),seenJobs=new Set<number>();
  const services={vercel:{passing:0,nonpassing:0,unknown:0},cloudflare:{passing:0,nonpassing:0,unknown:0}};
  const timestamps:number[]=[];let unconfirmed=0,passing=0;
  for(const raw of input){
    const row=record(raw),run=row.run_id,job=row.job_id;
    if(typeof run!=="number"||!Number.isSafeInteger(run)||run<=0||seenRuns.has(run)||
       typeof row.head_sha!=="string"||!/^[a-f0-9]{40}$/.test(row.head_sha)||
       (job!==null&&(typeof job!=="number"||!Number.isSafeInteger(job)||job<=0||seenJobs.has(job))))throw invalidSample();
    seenRuns.add(run);if(typeof job==="number")seenJobs.add(job);
    if(row.report===null){unconfirmed++;continue;}
    const report=record(row.report),checked=sampleTimestamp(report.checked_at);
    if(job===null||checked<start||checked>=end||report.version!=="hostia-public-health-v1"||
       report.uptime_verified!==false||report.external_writes_executed!==false||
       typeof report.all_checks_passed!=="boolean"||!Array.isArray(report.observations)||report.observations.length!==tools.length)
      throw invalidSample();
    const states=tools.map(tool=>{
      const matching=report.observations as unknown[];
      const matches=matching.filter(value=>record(value).tool_key===tool);
      if(matches.length!==1)throw invalidSample();
      return {tool,state:sampleServiceState(record(matches[0]),tool,checked)};
    });
    const allPassed=states.every(({state})=>state==="passing");
    if(report.all_checks_passed!==allPassed||row.step_conclusion!==(allPassed?"success":"failure"))throw invalidSample();
    timestamps.push(checked);if(allPassed)passing++;
    for(const {tool,state} of states)services[tool][state]++;
  }
  timestamps.sort((a,b)=>a-b);
  let largestGap=0,previous=start;
  for(const timestamp of [...timestamps,end]){largestGap=Math.max(largestGap,timestamp-previous);previous=timestamp;}
  const nominal=(end-start)/MONITOR_INTERVAL_MS;
  // A count ratio is deliberately not the percentage of time the service was available.
  return {version:"hostia-monitor-coverage-v1",start_ms:start,end_ms:end,
    nominal_interval_count:nominal,supplied_run_count:input.length,observed_sample_count:timestamps.length,
    unconfirmed_run_count:unconfirmed,passing_sample_count:passing,nonpassing_sample_count:timestamps.length-passing,
    sample_count_to_nominal_ratio:timestamps.length/nominal,largest_unobserved_gap_ms:largestGap,
    coverage_state:timestamps.length===0?"unobserved":largestGap>MONITOR_INTERVAL_MS||timestamps.length<nominal?"sparse":"sampled_at_nominal_or_better",
    services,uptime_verified:false, outage_duration_verified:false,source_listing_completeness_verified:false,
    schedule_execution_verified:false};
}
