import { createHash } from "node:crypto";
import { AGI_RESEARCH_GATE_SOURCES, AGI_SPECIALIST_SOURCES, AGI_SPECIALIST_REVIEW_PLAN, AGI_SPECIALIST_REVIEW_VERSION, assessSpecialistResearch } from "./agi-research-gate.ts";

export const SPECIALIST_EVIDENCE_VERSION = "specialist-source-evidence-v1";
export const SPECIALIST_PROJECT = "hocker-one";
const DAY = 86_400_000;
const catalog = new Map([...AGI_RESEARCH_GATE_SOURCES, ...AGI_SPECIALIST_SOURCES].map(source => [source.id, source]));
type Row = Record<string, unknown>;
type SourceState = "current" | "stale" | "missing" | "pending" | "rejected" | "unverified";
type RenewalReason = "expired_pending_review" | "expired_approved_memory";
type SourceStatus = {state:SourceState;consulted_at:string|null;due_at:string|null;ready_for_owner:boolean;renewal_reason:RenewalReason|null};
type RenewalSource = {source_id:string;title:string;url:string;assignments:{agi_id:string;reason:RenewalReason;consulted_at:string;due_at:string}[]};
type EvidenceRows = { events: Row[]; reviews: Row[]; memories: Row[] };
const asRow = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const time = (value: unknown) => Date.parse(text(value));
const includes = (value: unknown, key: string) => Array.isArray(value) && value.includes(key);
const scope = (row: Row) => row.project_id === SPECIALIST_PROJECT;
const saneTime = (t: number, now: number) => Number.isFinite(t) && t <= now;

function latest(rows: Row[], now: number): Row | undefined {
  if (!rows.length || rows.some(row => !saneTime(time(row.created_at), now))) return undefined;
  const max = Math.max(...rows.map(row => time(row.created_at)));
  const candidates = rows.filter(row => time(row.created_at) === max);
  return candidates.length === 1 ? candidates[0] : undefined;
}
export function specialistProposalDigest(event:Row,now=Date.now()):string|null{
  const evidence=asRow(asRow(event.evidence).specialist_research);
  const source=catalog.get(text(evidence.source_id));
  const consulted=time(evidence.consulted_at),expires=time(event.expires_at),created=time(event.created_at);
  const targets=event.applies_to_agi_ids;
  if(!scope(event)||event.learning_category!=="specialist_research"||event.source_type!=="official_source"||event.official_source!==true||
    !source||event.source_url!==source.url||evidence.version!==SPECIALIST_EVIDENCE_VERSION||
    !saneTime(consulted,now)||!saneTime(created,now)||consulted>created||!Number.isFinite(expires)||expires<=consulted||
    !/^[a-f0-9]{64}$/.test(text(event.source_hash))||!text(evidence.revision)||!text(evidence.risk_note)||
    !text(evidence.provenance)||!text(event.learning_summary)||!Array.isArray(targets)||!targets.length||
    new Set(targets).size!==targets.length||targets.some(agi=>typeof agi!=="string"||
      !Object.prototype.hasOwnProperty.call(AGI_SPECIALIST_REVIEW_PLAN,agi)||!AGI_SPECIALIST_REVIEW_PLAN[agi]?.sources.includes(source.id)))return null;
  const maximumExpiry=consulted+Math.min(...targets.map(agi=>AGI_SPECIALIST_REVIEW_PLAN[String(agi)]!.maximum_age_days))*DAY;
  if(expires>maximumExpiry)return null;
  return createHash("sha256").update(JSON.stringify([SPECIALIST_EVIDENCE_VERSION,source.id,source.url,consulted,expires,
    text(evidence.revision),text(evidence.risk_note),text(evidence.provenance),text(event.learning_summary),text(event.source_hash),[...targets].sort()])).digest("hex");
}

function validApproval(row: Row | undefined, eventAt: number, now: number, actor: string, digest:string): row is Row {
  if (!row) return false;
  const note = asRow(row.policy_notes);
  const at = time(row.created_at);
  return Boolean(text(row.id)) && row.decision === "approved" && note.gate_actor === actor &&
    note.version === "12.7H-1" && note.reviewer_role_body_ignored === true && note.specialist_research_digest===digest &&
    Boolean(text(note.specialist_advisory_run_id)) && /^[a-f0-9]{64}$/.test(text(note.specialist_advisory_result_hash)) &&
    saneTime(at, now) && at >= eventAt;
}

export function hasSpecialistSyntiaApproval(event:Row,reviews:Row[],now=Date.now()){
  // The reserved successor requires a distinct reviewer identity, never a
  // generic internal SYNTIA approval, even if a matching historical row exists.
  if(isReservedSreRenewalProposal(event))return false;
  const digest=specialistProposalDigest(event,now);
  if(!digest || time(event.expires_at)<=now)return false;
  const syntia=latest(reviews.filter(row=>scope(row)&&row.learning_event_id===event.id&&row.reviewer_agi_id==="syntia"&&row.reviewer_role==="reviewer"),now);
  return validApproval(syntia,time(event.created_at),now,"internal",digest);
}

function sourceState(agiId: string, sourceId: string, url: string, rows: EvidenceRows, now: number):SourceStatus {
  const result = (state:SourceState, consulted:number|null=null, due:number|null=null,ready_for_owner=false,renewal_reason:RenewalReason|null=null):SourceStatus => ({
    state, consulted_at:consulted===null?null:new Date(consulted).toISOString(),
    due_at:due===null?null:new Date(due).toISOString(),ready_for_owner,renewal_reason,
  });
  // Match the canonical URL, project and target assignment. A newer event must not be hidden by an older approval.
  const events = rows.events.filter(row => scope(row) && row.official_source === true && row.source_type === "official_source" &&
    row.source_url === url && includes(row.applies_to_agi_ids, agiId));
  if (!events.length) return result("missing");
  const event = latest(events, now);
  if (!event) return result("unverified");
  const evidence = asRow(asRow(event.evidence).specialist_research);
  const consulted = time(evidence.consulted_at);
  const eventAt = time(event.created_at);
  const plan = AGI_SPECIALIST_REVIEW_PLAN[agiId];
  if (!plan) return result("unverified");
  const reserved=isReservedSreRenewalProposal(event);
  if (event.status === "pending_review") {
    // A queued proposal is not approved knowledge. Invalid or contradictory
    // evidence needs reconciliation, not automatic renewal or resubmission.
    if(!text(event.id)||!specialistProposalDigest(event,now))return result("unverified");
    const reviews=rows.reviews.filter(row=>scope(row)&&row.learning_event_id===event.id);
    // No supported review or publication path exists for the reserved draft
    // yet. Contradictory receipts must not advertise readiness or renewal.
    if(reserved&&(reviews.length||event.reviewed_at!=null||event.reviewed_by!=null||
      rows.memories.some(row=>scope(row)&&(row.learning_event_id===event.id||
        (text(event.source_hash)&&row.source_hash===event.source_hash)||
        (text(event.canonical_memory_key)&&row.canonical_memory_key===event.canonical_memory_key)))))
      return result("unverified",consulted);
    if(reviews.some(row=>["rejected","blocked","needs_changes"].includes(text(row.decision))||
      (row.reviewer_role==="owner"&&row.decision==="approved")))return result("unverified",consulted);
    const due=time(event.expires_at);
    if(now>=due)return result("stale",consulted,due,false,"expired_pending_review");
    return result("pending",consulted,due,hasSpecialistSyntiaApproval(event,rows.reviews,now));
  }
  if (event.status === "rejected" || event.status === "blocked") return result("rejected");
  // Preserve the authenticated Owner's ability to stop, but never infer an
  // independent review or approved memory from legacy generic gate records.
  if(reserved)return result("unverified");
  if (event.status !== "approved" || !text(event.id) || !text(event.source_hash) ||
      evidence.version !== SPECIALIST_EVIDENCE_VERSION || evidence.source_id !== sourceId ||
      !saneTime(consulted, now) || consulted > eventAt || !text(evidence.revision) ||
      !text(evidence.risk_note) || !text(evidence.provenance) || !text(event.learning_summary)) return result("unverified");
  const digest=specialistProposalDigest(event,now);
  if(!digest)return result("unverified",consulted);
  const reviews = rows.reviews.filter(row => scope(row) && row.learning_event_id === event.id);
  // A SYNTIA flag on published memory is not sufficient: the existing publication gate sets it.
  const syntia = latest(reviews.filter(row => row.reviewer_agi_id === "syntia" && row.reviewer_role === "reviewer"), now);
  const owner = latest(reviews.filter(row => row.reviewer_agi_id === "nova" && row.reviewer_role === "owner"), now);
  if (!validApproval(syntia,eventAt,now,"internal",digest) || !validApproval(owner,eventAt,now,"session_owner",digest) ||
      asRow(owner.policy_notes).specialist_advisory_run_id!==asRow(syntia.policy_notes).specialist_advisory_run_id ||
      asRow(owner.policy_notes).specialist_advisory_result_hash!==asRow(syntia.policy_notes).specialist_advisory_result_hash ||
      time(owner.created_at) < time(syntia.created_at) || !saneTime(time(event.reviewed_at),now) ||
      time(event.reviewed_at) < time(owner.created_at)) return result("unverified",consulted);
  const exact = rows.memories.filter(row => {
    const payload = asRow(row.memory_payload);
    const publishedEvidence=asRow(asRow(payload.evidence).specialist_research);
    return scope(row) && row.learning_event_id === event.id && row.source_url === url &&
      row.source_hash === event.source_hash && row.summary === event.learning_summary &&
      ["version","source_id","consulted_at","revision","risk_note","provenance"].every(key=>publishedEvidence[key]===evidence[key]) && includes(row.target_agi_ids,agiId) &&
      row.active === true && row.safety_status === "safe" && row.approved_by_syntia === true &&
      row.approved_by_nova === true && payload.review_id === owner.id &&
      payload.approved_by_actor === "session_owner" && payload.publication_gate_version === "12.7H-1" &&
      saneTime(time(row.valid_from),now);
  });
  if (exact.length !== 1) return result("unverified",consulted);
  const expiries = [event.expires_at,exact[0]?.expires_at].filter(v=>v!==null&&v!==undefined).map(time);
  if (expiries.some(v=>!Number.isFinite(v))) return result("unverified",consulted);
  const due = Math.min(consulted+plan.maximum_age_days*DAY,...expiries);
  const evaluated = assessSpecialistResearch(agiId,[{
    source_id:sourceId,source_url:url,reviewed_at:new Date(consulted).toISOString(),
    revision:text(evidence.revision),source_summary:text(event.learning_summary),
    risk_note:text(evidence.risk_note),review_reference:text(owner.id),decision:"approved",
  }],now).sources.find(source=>source.source_id===sourceId);
  if(now>=due||evaluated?.state==="stale")return result("stale",consulted,due,false,"expired_approved_memory");
  return result(evaluated?.state==="current"?"current":"unverified",consulted,due);
}
export function buildSpecialistStatus(rows: EvidenceRows, now=Date.now()) {
  if (!Number.isFinite(now)) throw Error("SPECIALIST_TIME_INVALID");
  const counts:Record<SourceState,number>={current:0,stale:0,missing:0,pending:0,rejected:0,unverified:0};
  const specialists=Object.entries(AGI_SPECIALIST_REVIEW_PLAN).map(([agi_id,plan])=>{
    const sources=plan.sources.map(source_id=>{
      const source=catalog.get(source_id);
      if (!source) throw Error("SPECIALIST_SOURCE_INVALID");
      const status=sourceState(agi_id,source_id,source.url,rows,now);
      counts[status.state]+=1;
      return {source_id,title:source.title,url:source.url,...status};
    });
    return {agi_id,focus:plan.focus,maximum_age_days:plan.maximum_age_days,sources,review_complete:sources.every(source=>source.state==="current")};
  });
  // Plan only: one source observation may serve multiple expired assignments.
  // Do not queue, publish, refresh dates, or recycle earlier proposal identities.
  const bySource=new Map<string,RenewalSource>();
  for(const specialist of specialists)for(const source of specialist.sources){
    if(source.state!=="stale"||!source.renewal_reason||!source.consulted_at||!source.due_at)continue;
    const group:RenewalSource=bySource.get(source.source_id)??{source_id:source.source_id,title:source.title,url:source.url,assignments:[]};
    group.assignments.push({agi_id:specialist.agi_id,reason:source.renewal_reason,consulted_at:source.consulted_at,due_at:source.due_at});
    bySource.set(source.source_id,group);
  }
  const renewalSources=[...bySource.values()];
  const renewal_plan={version:"specialist-renewal-plan-v1",sources:renewalSources,
    source_count:renewalSources.length,assignment_count:renewalSources.reduce((sum,source)=>sum+source.assignments.length,0),
    requires_new_observation:true as const,authorizes_submission:false as const,authorizes_publication:false as const};
  return {ok:true as const,project_id:SPECIALIST_PROJECT,version:AGI_SPECIALIST_REVIEW_VERSION,checked_at:new Date(now).toISOString(),
    counts,specialists,renewal_plan,complete_specialists:specialists.filter(x=>x.review_complete).length,
    attention_required:specialists.some(x=>!x.review_complete),authorizes_actions:false as const,certifies_expertise:false as const};
}

// Human/operator-assisted research consulted on Dec 20 2026 (Tijuana).
// These are concise paraphrased notes, NOT downloaded document hashes, SYNTIA reviews, or approved memory.
const consulted_at="2026-12-20T18:36:06.000Z";
const curated = [
 {source_id:"sre-monitoring",revision:"The Site Reliability Workbook, chapter 4 (Monitoring)",summary:"Instrumentar cada dependencia con códigos de respuesta, duración y tamaño de las solicitudes/respuestas ayuda a separar fallos de proveedores y del servicio local. Usar indicadores de tráfico, errores, latencia y saturación.",risk_note:"Una muestra puntual no demuestra disponibilidad histórica; no ampliar permisos ni instrumentar datos sensibles."},
 {source_id:"cloudflare-observability",revision:"Workers Logs, actualización indicada 2026-12-16",summary:"Workers Logs permite recopilar y analizar registros de ejecución, mensajes de aplicación, errores y excepciones. El muestreo puede reducir la proporción de ejecuciones registradas.",risk_note:"Ausencia de registros no prueba ausencia de errores; revisar muestreo, retención y privacidad antes de concluir salud."},
 {source_id:"nist-ai-rmf-genai",revision:"NIST AI 600-1, julio 2024, MS-2.3 y MS-2.5",summary:"Evaluar las capacidades declaradas de un sistema generativo mediante métodos empíricos y comunicar las pruebas antes de desplegarlo. Evitar extrapolar resultados aislados a toda la capacidad del modelo.",risk_note:"Una evaluación estrecha no certifica superioridad mundial. El marco no sustituye pruebas reales ni aprobación de cambios."},
 {source_id:"nist-privacy-framework",revision:"Privacy Framework, página de PF 1.1 consultada 2026-12-20",summary:"El marco voluntario de NIST ayuda a identificar y administrar riesgos a la privacidad mientras se desarrollan productos y servicios. Revisar el impacto sobre las personas, no solo sobre la organización.",risk_note:"No es una autorización para seguimiento, divulgación de datos, vigilancia o tratamiento de información personal; aplicar normativa y consentimiento vigentes."},
 {source_id:"owasp-asvs",revision:"ASVS 5.0.0, publicación 2025-05-30",summary:"ASVS define requisitos verificables de seguridad para aplicaciones web y servicios. Referenciar la versión y los identificadores de requisitos al documentar pruebas para evitar ambigüedad entre versiones.",risk_note:"Usarlo como guía de evaluación, no como afirmación de cumplimiento o permiso para probar sistemas ajenos."},
 {source_id:"wcag-22",revision:"W3C Recommendation 2024-12-12, criterio 2.4.11 AA",summary:"Cuando un componente recibe el foco de teclado, no debe quedar totalmente oculto por contenido creado por el autor. Comprobar navegación por teclado y capas de interfaz." ,risk_note:"Una prueba aislada no acredita conformidad WCAG completa; validar el recorrido y necesidades de usuarios reales."},
 {source_id:"who-gambling-harms",revision:"WHO Gambling fact sheet, consultada 2026-12-20",summary:"La OMS describe perjuicios financieros, familiares y sociales relacionados con el juego y señala que su comercialización puede normalizarlo. Priorizar prevención de daño y recursos de ayuda.",risk_note:"No utilizar esta información para facilitar apuestas, predecir ganancias ni autorizar servicios regulados."},
] as const;
export function buildCuratedProposals(now=Date.now()) {
  if (!Number.isFinite(now) || time(consulted_at)>now) return [];
  return curated.map(note=>{
    const source=catalog.get(note.source_id);
    if(!source)throw Error("SPECIALIST_SOURCE_INVALID");
    const targets=Object.entries(AGI_SPECIALIST_REVIEW_PLAN).filter(([,plan])=>plan.sources.includes(note.source_id));
    const expires_at=new Date(time(consulted_at)+Math.min(...targets.map(([,plan])=>plan.maximum_age_days))*DAY).toISOString();
    const fingerprint=createHash("sha256").update(JSON.stringify([SPECIALIST_EVIDENCE_VERSION,source.url,consulted_at,note])).digest("hex");
    return {
      project_id:SPECIALIST_PROJECT,source_agi_id:"syntia",learning_title:"Fuente oficial para revisión: "+source.title,
      learning_summary:note.summary,learning_category:"specialist_research",update_type:"policy_update",
      source_type:"official_source",source_name:source.authority,source_url:source.url,official_source:true,
      proposal_id:`${fingerprint.slice(0,8)}-${fingerprint.slice(8,12)}-5${fingerprint.slice(13,16)}-8${fingerprint.slice(17,20)}-${fingerprint.slice(20,32)}`,
      source_hash:fingerprint,canonical_memory_key:"specialist.research."+note.source_id+".2026-12-20",
      applies_to_agi_ids:targets.map(([agi])=>agi),suggested_targets:targets.map(([agi])=>agi),
      risk_level:"medium",action_scope:"recommendation",confidence_score:3,freshness_score:5,
      valid_from:consulted_at,expires_at,requires_owner_approval:true,prevents_error:false,
      retention_tier:"warm",submitted_by:"operator-assisted-specialist-research-v1",
      evidence:{specialist_research:{version:SPECIALIST_EVIDENCE_VERSION,source_id:note.source_id,consulted_at,
        revision:note.revision,risk_note:note.risk_note,provenance:"operator_assisted_primary_source_review",approved:false}},
    };
  });
}
export function pickUnseenProposals(proposals:ReturnType<typeof buildCuratedProposals>,seen:ReadonlySet<string>,limit:number,now:number){
  return proposals.filter(x=>!seen.has(x.source_hash)&&time(x.expires_at)>now).slice(0,Math.max(0,Math.min(limit,3)));
}



// Narrow first renewal of the original Google SRE draft. A changed document
// requires fresh independent review of the note, not a keyword-based assertion.
export const SRE_RENEWAL_VERSION="specialist-sre-renewal-v1";
export const SRE_RENEWAL_PROPOSAL_ID="c5a04fea-ea01-54ae-8a4a-21c261f69fc7";
export function isReservedSreRenewalInput(input:Row){
  // Match the legacy and generic persistence coercion, including JSON arrays;
  // an uncoercible value must fail closed rather than bypass namespace checks.
  try{
    return String(input.canonical_memory_key??"").trim().startsWith("specialist.research.sre-monitoring.renewal.")||
      String(input.submitted_by??"").trim()===SRE_RENEWAL_VERSION||
      Object.prototype.hasOwnProperty.call(asRow(asRow(input.evidence).specialist_research),"renewal");
  }catch{return true;}
}
export function isReservedSreRenewalProposal(row:Row){
  return row.id===SRE_RENEWAL_PROPOSAL_ID||isReservedSreRenewalInput(row);
}

// Generic keys cannot prove a separate reviewer identity. An authenticated
// Owner may stop the proposal, but cannot record independent review or publish.
export function reservedSreReviewDenial(row:Row,actor:string,decision:string,publish:boolean){
  if(!isReservedSreRenewalProposal(row))return null;
  if(decision==="approved"||publish)return "renewal_review_not_publication_authority";
  if(actor==="session_owner"&&(decision==="rejected"||decision==="blocked"))return null;
  return "renewal_independent_reviewer_required";
}
const SRE_REVIEWED_DOCUMENT="59b5a725916658fd26a0e7feff813f4854be46e878e0bf19ec7f040a71314143";
const SRE_REVIEWED_PASSAGES=[
  {id:"dependencies",sha256:"d77697bd38342c38e0b99be9b86569fce5dd61c368288b1847ae5fd5b5c84be1"},
  {id:"resources",sha256:"1f742991a9384b482c438503252826bec9ffb5c4861abafc55bd50d3ef83f3a6"},
] as const;
const fingerprint=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
function fixedId(hash:string){
  return `${hash.slice(0,8)}-${hash.slice(8,12)}-5${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
}
export function findSreRenewalCandidate(rows:EvidenceRows,now=Date.now()){
  if(!Number.isFinite(now))return null;
  const original=buildCuratedProposals(now).find(p=>p.evidence.specialist_research.source_id==="sre-monitoring");
  if(!original)return null;
  const matches=rows.events.filter(p=>p.id===original.proposal_id&&scope(p));
  const event=matches[0];
  if(matches.length!==1||!event||event.status!=="pending_review"||
    event.canonical_memory_key!==original.canonical_memory_key||event.risk_level!==original.risk_level||
    event.source_agi_id!==original.source_agi_id||event.action_scope!==original.action_scope||event.requires_owner_approval!==true||
    event.learning_title!==original.learning_title||event.submitted_by!==original.submitted_by||time(event.valid_from)!==time(original.valid_from)||
    time(event.created_at)>=time(event.expires_at)||time(event.expires_at)>now)return null;
  const digest=specialistProposalDigest(event,now);
  if(!digest||digest!==specialistProposalDigest({...original,created_at:event.created_at},now))return null;
  if(rows.reviews.some(r=>scope(r)&&r.learning_event_id===event.id)||
    rows.memories.some(r=>scope(r)&&r.learning_event_id===event.id))return null;
  const targets=[...original.applies_to_agi_ids].sort();
  if(targets.some(agi=>latest(rows.events.filter(e=>scope(e)&&e.source_url===original.source_url&&e.official_source===true&&includes(e.applies_to_agi_ids,agi)),now)?.id!==event.id))return null;
  const identity=fingerprint([SRE_RENEWAL_VERSION,original.proposal_id,digest,targets]);
  const proposal_id=fixedId(identity),canonical_memory_key="specialist.research.sre-monitoring.renewal."+identity;
  if(rows.events.some(e=>scope(e)&&(e.id===proposal_id||e.canonical_memory_key===canonical_memory_key)))return null;
  const due=buildSpecialistStatus(rows,now).renewal_plan.sources.find(s=>s.source_id==="sre-monitoring");
  // Do not overwrite a review, newer assignment, or rejected/uncertain source.
  if(!due||due.assignments.length!==targets.length||
    JSON.stringify(due.assignments.map(s=>s.agi_id).sort())!==JSON.stringify(targets)||
    due.assignments.some(s=>s.reason!=="expired_pending_review"||
      time(s.due_at)!==time(original.expires_at)||time(s.consulted_at)!==time(original.valid_from)))return null;
  return {original,digest,targets,proposal_id,canonical_memory_key};
}
export function buildSreRenewalDraft(rows:EvidenceRows,observation:Row,now=Date.now()){
  const candidate=findSreRenewalCandidate(rows,now);
  if(!candidate)return null;
  const {original,digest,targets,proposal_id,canonical_memory_key}=candidate;
  const observed=time(observation.observed_at);
  if(observation.url!==original.source_url||observation.http_status!==200||
    observation.document_sha256!==SRE_REVIEWED_DOCUMENT||
    !saneTime(observed,now)||observed<time(original.expires_at)||now-observed>60_000||
    !Array.isArray(observation.passages)||observation.passages.length!==SRE_REVIEWED_PASSAGES.length||
    SRE_REVIEWED_PASSAGES.some((p,i)=>asRow((observation.passages as unknown[])[i]).id!==p.id||
      asRow((observation.passages as unknown[])[i]).sha256!==p.sha256))return null;
  const consulted_at=new Date(observed).toISOString();
  const expires_at=new Date(observed+Math.min(...targets.map(agi=>AGI_SPECIALIST_REVIEW_PLAN[agi]!.maximum_age_days))*DAY).toISOString();
  const renewal={version:SRE_RENEWAL_VERSION,predecessor_id:original.proposal_id,predecessor_digest:digest,
    observed_at:consulted_at,document_sha256:SRE_REVIEWED_DOCUMENT,http_status:200,
    passages:SRE_REVIEWED_PASSAGES.map(p=>({...p})),scope:"reviewed_revision_only",approved:false,published:false};
  const learning_title="Renovación para revisión: Monitoring systems";
  const learning_summary="Medir tamaño de solicitudes y respuestas, latencia y códigos de respuesta de cada dependencia. Supervisar el uso de los recursos de los que depende el servicio.";
  const risk_note="Consulta puntual, no demuestra salud histórica ni los cuatro indicadores completos. No ampliar permisos, ejecutar acciones ni publicar sin revisión independiente.";
  const revision="The Site Reliability Workbook, capítulo 4 (Monitoring), revisión de documento identificada por SHA-256";
  const provenance="bounded_primary_source_observation_reviewed_revision";
  const source_hash=fingerprint([SRE_RENEWAL_VERSION,canonical_memory_key,original.source_url,renewal,learning_title,learning_summary,risk_note,revision,provenance,targets,expires_at]);
  return {...original,proposal_id,canonical_memory_key,source_hash,learning_title,learning_summary,
    valid_from:consulted_at,expires_at,applies_to_agi_ids:targets,suggested_targets:targets,
    submitted_by:SRE_RENEWAL_VERSION,
    evidence:{specialist_research:{version:SPECIALIST_EVIDENCE_VERSION,source_id:"sre-monitoring",consulted_at,
      revision,risk_note,provenance,approved:false,renewal}}};
}

// Reconcile only the immutable first SRE successor using the same proposal builder;
// a generic specialist digest omits the nested renewal receipt and scope metadata.
function canonicalRenewalJson(value:unknown):unknown{
  if(Array.isArray(value))return value.map(canonicalRenewalJson);
  if(value&&typeof value==="object")return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>[k,canonicalRenewalJson(v)]));
  return value;
}
const sameRenewalJson=(a:unknown,b:unknown)=>JSON.stringify(canonicalRenewalJson(a))===JSON.stringify(canonicalRenewalJson(b));
// Match the existing memory write gate's semantic hash normalization.
const renewalSemanticHash=(parts:unknown[])=>createHash("sha256").update(parts.map(x=>typeof x==="string"?x.trim().toLowerCase():JSON.stringify(x??null)).join("|")).digest("hex");
function matchesPersistedSreDraft(event:Row,draft:Row){
  return event.id===draft.proposal_id&&
    event.status==="pending_review"&&event.reviewed_at===null&&event.reviewed_by===null&&event.contains_sensitive_data===false&&
    event.source_agi_name==="SYNTIA"&&event.source_module==="syntia-memory-write-gate"&&
    ["source_platform","client_id","brand_id","campaign_id","content_id","profile_id","error_pattern","recommended_action","sensitive_data_note"].every(key=>event[key]===null)&&
    sameRenewalJson(event.applies_to_modules,[])&&
    event.semantic_hash===renewalSemanticHash([draft.learning_title,draft.learning_summary,draft.update_type,draft.applies_to_agi_ids])&&
    time(event.valid_from)===time(draft.valid_from)&&time(event.expires_at)===time(draft.expires_at)&&
    Object.keys(draft).every(key=>key==="proposal_id"||key==="valid_from"||key==="expires_at"||sameRenewalJson(event[key],draft[key]));
}
export function verifySreRenewalReceipt(rows:EvidenceRows,now=Date.now()){
  if(!Number.isFinite(now))return null;
  const candidates=rows.events.filter(e=>scope(e)&&isReservedSreRenewalInput(e));
  const event=candidates[0];
  if(candidates.length!==1||!event||event.id!==SRE_RENEWAL_PROPOSAL_ID)return null;
  const receipt=asRow(asRow(asRow(event.evidence).specialist_research).renewal);
  const observed=time(receipt.observed_at),created=time(event.created_at),expires=time(event.expires_at);
  if(!saneTime(observed,now)||!saneTime(created,now)||created<observed||created-observed>60_000||
    !Number.isFinite(expires)||expires<=now||!text(event.id))return null;
  // Reconstruct at creation, not today: the initial observation is already stored
  // and must remain unchanged. Do not strip another reserved/copied successor.
  const draft=buildSreRenewalDraft({...rows,events:rows.events.filter(e=>e!==event)},
    {url:event.source_url,http_status:receipt.http_status,observed_at:receipt.observed_at,document_sha256:receipt.document_sha256,passages:receipt.passages},created);
  if(!draft||draft.proposal_id!==SRE_RENEWAL_PROPOSAL_ID||!matchesPersistedSreDraft(event,draft))return null;
  const expectedReceipt=draft.evidence.specialist_research.renewal;
  const original=buildCuratedProposals(created).find(p=>p.proposal_id===expectedReceipt.predecessor_id);
  const predecessors=rows.events.filter(e=>scope(e)&&e.id===expectedReceipt.predecessor_id);
  if(!original||predecessors.length!==1||!matchesPersistedSreDraft(predecessors[0]!,original))return null;
  if(rows.events.some(e=>scope(e)&&e!==event&&(e.id===event.id||e.canonical_memory_key===event.canonical_memory_key||e.source_hash===event.source_hash)))return null;
  if(draft.applies_to_agi_ids.some(agi=>latest(rows.events.filter(e=>scope(e)&&e.source_url===draft.source_url&&e.official_source===true&&includes(e.applies_to_agi_ids,agi)),now)?.id!==event.id))return null;
  // A separate review path may claim this receipt only before any prior review
  // or publication; this verifier writes and approves nothing.
  const isRelated=(r:Row)=>scope(r)&&(r.learning_event_id===event.id||r.learning_event_id===expectedReceipt.predecessor_id);
  if(rows.reviews.some(isRelated)||rows.memories.some(r=>isRelated(r)||(scope(r)&&(r.source_hash===event.source_hash||r.canonical_memory_key===event.canonical_memory_key))))return null;
  const digest=specialistProposalDigest(event,now);
  if(!digest)return null;
  return {event,digest,receipt_hash:fingerprint(canonicalRenewalJson(expectedReceipt)),
    predecessor_id:expectedReceipt.predecessor_id,predecessor_digest:expectedReceipt.predecessor_digest,
    document_sha256:expectedReceipt.document_sha256,passages:expectedReceipt.passages.map(p=>({...p})),observed_at:expectedReceipt.observed_at};
}
