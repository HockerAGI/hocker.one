import { createHash } from "node:crypto";
import { buildCuratedProposals, specialistProposalDigest, SPECIALIST_PROJECT } from "./syntia-specialist-evidence.ts";
import { CF_FREE_MODEL } from "./cloudflare-zero-credit-policy.ts";

export const SRE_URL="https://sre.google/workbook/monitoring/";
export const SRE_PILOT_KEY="syntia-specialist-sre-advisory-v1:one-time";
export const SRE_PROVIDER="cloudflare-workers-ai";
const MAX_BODY=1_000_000;
const MAX_EXCERPT=450;
const MAX_REASON=360;
const HEX=/^[a-f0-9]{64}$/;
type Row=Record<string,unknown>;
function row(x:unknown):Row{return x&&typeof x==="object"&&!Array.isArray(x)?x as Row:{};}
function canonical(x:unknown):unknown{
  if(Array.isArray(x))return x.map(canonical);
  if(x&&typeof x==="object")return Object.fromEntries(Object.entries(x).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>[k,canonical(v)]));
  return x;
}
export function reviewHash(x:unknown){return createHash("sha256").update((JSON.stringify(canonical(x))??"null")).digest("hex");}
const at=(x:unknown)=>typeof x==="string"?Date.parse(x):NaN;
const hash=(x:unknown)=>typeof x==="string"&&HEX.test(x);

export function verifySreProposal(event:Row,now=Date.now()):string|null{
  const curated=buildCuratedProposals(now).find(p=>p.source_url===SRE_URL);
  if(!curated||event.id!==curated.proposal_id||event.status!=="pending_review"||
    event.project_id!==SPECIALIST_PROJECT||at(event.expires_at)<=now)return null;
  const digest=specialistProposalDigest(event,now);
  const expected=specialistProposalDigest({...curated,created_at:event.created_at},now);
  return digest&&digest===expected?digest:null;
}

type Excerpt={id:"dependencies"|"resources";text:string};
const EXCERPT_RULES=[
  {id:"dependencies",terms:["request and response size","latency","response codes"]},
  {id:"resources",terms:["monitor and track the usage","resource"]},
] as const;

// These are limited passages, not a general HTML parser or proof about the entire document.
// Do not follow links, scripts or embedded instructions. Changed/missing passages fail closed.
export function extractSreEvidence(html:string):Excerpt[]{
  // Scan tokens without rewriting the document: never join fragments of markup
  // or double-decode entities. Only text from complete, ordinary paragraphs
  // qualifies; unsupported markup inside a paragraph fails that candidate.
  const tokens=/<(?:!--[\s\S]*?-->|(script|style|template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>|[^>]*>)|[^<]+|</gi;
  const paragraphs:string[]=[];
  let parts:string[]|null=null,valid=false;
  for(const match of html.matchAll(tokens)){
    const token=match[0];
    if(token.startsWith("<!--")){
      if(!token.endsWith("-->"))throw Error("SYNTIA_SOURCE_MARKUP_UNVERIFIED");
      if(parts)valid=false;
    }else if(match[1]){
      if(parts)valid=false;
    }else if(/^<(?:script|style|template|noscript)\b/i.test(token)){
      throw Error("SYNTIA_SOURCE_MARKUP_UNVERIFIED");
    }else if(/^<p(?:\s[^<>]*)?>$/i.test(token)){
      if(parts)throw Error("SYNTIA_SOURCE_MARKUP_UNVERIFIED");
      parts=[];valid=true;
    }else if(/^<\/p\s*>$/i.test(token)){
      if(parts&&valid){
        const paragraph=parts.join(" ").replace(/\s+/g," ").trim();
        if(!/[<>]/.test(paragraph))paragraphs.push(paragraph);
      }
      parts=null;valid=false;
    }else if(parts){
      if(token.startsWith("<")){
        if(!/^<\/?(?:a|em|strong|b|i|code|span|sup|sub|br)\b[^<>]*>$/i.test(token))valid=false;
      }else parts.push(token);
    }
  }
  return EXCERPT_RULES.map(rule=>{
    const matches=paragraphs.filter(p=>rule.terms.every(t=>p.toLowerCase().includes(t)));
    if(matches.length!==1||!matches[0]||matches[0].length>MAX_EXCERPT)throw Error("SYNTIA_SOURCE_PASSAGES_UNVERIFIED");
    return {id:rule.id,text:matches[0]};
  });
}
export async function fetchSreEvidence(fetcher:typeof fetch=fetch,clock?:number){
  const signal=AbortSignal.timeout(7_000);
  const response=await fetcher(SRE_URL,{method:"GET",redirect:"error",credentials:"omit",cache:"no-store",headers:{Accept:"text/html"},signal});
  if(response.status!==200||response.url!==SRE_URL||!/^text\/html(?:;|$)/i.test(response.headers.get("content-type")??"")||
    !response.body||Number(response.headers.get("content-length")??0)>MAX_BODY)throw Error("SYNTIA_SOURCE_RESPONSE_UNVERIFIED");
  const reader=response.body.getReader();
  const chunks:Uint8Array[]=[];let size=0;
  try{
    for(;;){
      const part=await reader.read();
      if(part.done)break;
      size+=part.value.byteLength;
      if(size>MAX_BODY)throw Error("SYNTIA_SOURCE_TOO_LARGE");
      chunks.push(part.value);
    }
  }finally{
    await reader.cancel().catch(()=>undefined);
    reader.releaseLock();
  }
  const bytes=Buffer.concat(chunks);
  const excerpts=extractSreEvidence(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
  return {url:SRE_URL,observed_at:new Date(clock??Date.now()).toISOString(),http_status:200,
    document_sha256:createHash("sha256").update(bytes).digest("hex"),excerpts};
}

type Assessment={assessment:"supported"|"partial"|"unsupported"|"insufficient";reason:string;limitations:string;references:Excerpt["id"][]};
const validReason=(x:unknown)=>typeof x==="string"&&x===x.trim()&&x.length>0&&x.length<=MAX_REASON&&!/[\u0000-\u001f\u007f]/.test(x);
export function parseSyntiaAssessment(raw:string):Assessment|null{
  if(typeof raw!=="string"||raw.length>1200)return null;
  try{
    const a=row(JSON.parse(raw));
    if(Object.keys(a).sort().join(",")!=="assessment,limitations,reason,references"||
      !["supported","partial","unsupported","insufficient"].includes(String(a.assessment))||
      !validReason(a.reason)||!validReason(a.limitations)||!Array.isArray(a.references)||
      a.references.length>2||new Set(a.references).size!==a.references.length||
      a.references.some(x=>x!=="dependencies"&&x!=="resources")||
      (a.assessment==="supported"&&a.references.length!==2)||
      (a.assessment!=="insufficient"&&a.references.length===0))return null;
    return a as Assessment;
  }catch{return null;}
}

export function pilotUncertainStatus(phase:"starting"|"running"|"completing"){
  return phase==="starting"?"start_unconfirmed" as const:phase==="completing"?"completion_unconfirmed" as const:null;
}

export function verifySyntiaPilotRun(event:Row,task:Row,run:Row,now=Date.now()){
  const input=row(task.input),out=row(run.output),source=row(out.source),usage=row(out.usage);
  // Historical verification is tied to the actual observation time, not today's
  // proposal state. Eligibility for a new approval is checked separately.
  const observed=at(source.observed_at);
  const digest=["pending_review","approved","rejected","blocked"].includes(String(event.status))&&Number.isFinite(observed)&&observed<=now
    ?verifySreProposal({...event,status:"pending_review"},observed):null;
  const proof=Array.isArray(run.evidence)&&run.evidence.length===1?row(run.evidence[0]):{};
  const assessment=parseSyntiaAssessment(JSON.stringify(out.assessment??null));
  if(!digest||!assessment||task.project_id!==SPECIALIST_PROJECT||run.project_id!==SPECIALIST_PROJECT||
    task.agi_id!=="syntia"||run.agi_id!=="syntia"||task.idempotency_key!==SRE_PILOT_KEY||
    task.status!=="completed"||run.status!=="completed"||task.attempt_count!==1||task.max_attempts!==1||run.attempt!==1||
    typeof task.id!=="string"||typeof run.id!=="string"||run.task_id!==task.id||
    typeof run.worker_id!=="string"||!run.worker_id.startsWith("hocker-one-unified:")||run.provider!==SRE_PROVIDER||run.model!==CF_FREE_MODEL||
    input.proposal_id!==event.id||input.proposal_digest!==digest||input.source_url!==SRE_URL||input.free_only!==true||input.no_model_tools!==true||
    reviewHash(run.input)!==reviewHash(input)||out.kind!=="syntia_specialist_advisory_v1"||out.proposal_id!==event.id||
    out.proposal_digest!==digest||out.provider!==SRE_PROVIDER||out.model!==CF_FREE_MODEL||
    out.no_paid_fallback!==true||out.model_tools_executed!==0||out.external_writes_executed!==false||out.published!==false||out.approved!==false||
    !hash(out.model_response_sha256)||!hash(out.model_input_sha256)||source.url!==SRE_URL||source.http_status!==200||!hash(source.document_sha256)||
    !(at(source.observed_at)>=at(event.created_at)&&at(source.observed_at)<=now&&at(source.observed_at)<at(event.expires_at))||
    !Array.isArray(source.excerpts)||source.excerpts.length!==2||!EXCERPT_RULES.every((rule,i)=>{
      const excerpt=row((source.excerpts as unknown[])[i]);return excerpt.id===rule.id&&typeof excerpt.text==="string"&&excerpt.text.length<=MAX_EXCERPT&&rule.terms.every(t=>(excerpt.text as string).toLowerCase().includes(t));
    })||
    ![usage.tokens_in,usage.tokens_out,usage.total_tokens].every(n=>typeof n==="number"&&Number.isSafeInteger(n)&&n>0)||
    Number(usage.tokens_out)>384||Number(usage.tokens_in)+Number(usage.tokens_out)!==Number(usage.total_tokens)||
    !hash(run.result_hash)||run.result_hash!==task.result_hash||reviewHash(out)!==run.result_hash||reviewHash(task.output)!==run.result_hash||
    proof.kind!=="verified_syntia_specialist_advisory_v1"||proof.task_id!==task.id||proof.run_id!==run.id||proof.worker_id!==run.worker_id||
    proof.model_input_sha256!==out.model_input_sha256||proof.model_response_sha256!==out.model_response_sha256||proof.proposal_digest!==digest||proof.source_sha256!==source.document_sha256||proof.input_sha256!==reviewHash(input)||proof.output_sha256!==run.result_hash)return null;
  return {status:"verified_advisory" as const,proposal_id:event.id,run_id:run.id,result_hash:run.result_hash,
    source_url:SRE_URL,observed_at:String(source.observed_at),assessment,current_for_review:verifySreProposal(event,now)===digest,approved:false as const,published:false as const};
}
