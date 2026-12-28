import type { Metadata } from "next";
import Link from "next/link";
import Hint from "@/components/Hint";
import MemoryReviewDecisionButtons from "@/components/MemoryReviewDecisionButtons";
import PageShell from "@/components/PageShell";
import SpecialistResearchIntakeButton from "@/components/SpecialistResearchIntakeButton";
import { requirePrivateSession } from "@/lib/require-private-session";
import { isReservedSreRenewalProposal } from "@/lib/syntia-specialist-evidence";
import { readSyntiaReviewPilot, readSyntiaSecondReviewPilot, readSreRenewalReview } from "@/lib/syntia-review-pilot";
import { VERTX_REVIEW_PREPARATION } from "@/lib/syntia-review-pilot-contract";
import { readSpecialistResearchStatus } from "@/lib/syntia-specialist-research";
import { createAdminSupabase } from "@/lib/supabase-admin";
import { getSyntiaMemoryReviewGatePublicContext } from "@/lib/syntia-memory-review-gate";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export const metadata: Metadata = {
  title: "Review de Memoria · Hocker ONE",
  description: "Revisión owner de propuestas de memoria curada de SYNTIA.",
};

type LearningRow = {
  id: string;
  project_id: string;
  source_agi_id: string | null;
  source_agi_name: string | null;
  learning_title: string | null;
  learning_summary: string | null;
  status: string | null;
  update_type: string | null;
  source_type: string | null;
  risk_level: string | null;
  requires_owner_approval: boolean | null;
  canonical_memory_key: string | null;
  submitted_by: string | null;
  evidence: unknown;
  created_at: string;
};

function safeDate(input: string): string {
  const d = new Date(input);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString("es-MX");
}

function statusClass(status: string | null): string {
  if (status === "pending_review") return "border-amber-400/25 bg-amber-500/10 text-amber-200";
  if (status === "approved") return "border-emerald-400/25 bg-emerald-500/10 text-emerald-200";
  if (status === "blocked") return "border-red-400/25 bg-red-500/10 text-red-200";
  if (status === "rejected") return "border-slate-400/25 bg-slate-500/10 text-slate-300";
  return "border-white/10 bg-white/5 text-slate-300";
}

function riskClass(risk: string | null): string {
  if (risk === "critical" || risk === "high") return "border-red-400/25 bg-red-500/10 text-red-200";
  if (risk === "medium") return "border-amber-400/25 bg-amber-500/10 text-amber-200";
  return "border-emerald-400/25 bg-emerald-500/10 text-emerald-200";
}

async function loadQueue(): Promise<LearningRow[]> {
  const sb = createAdminSupabase();

  const { data, error } = await sb
    .from("agi_learning_events")
    .select("id,project_id,source_agi_id,source_agi_name,learning_title,learning_summary,status,update_type,source_type,risk_level,requires_owner_approval,canonical_memory_key,created_at,submitted_by,evidence")
    .eq("project_id", "hocker-one")
    .in("status", ["pending_review", "approved", "rejected", "blocked"])
    .order("created_at", { ascending: false })
    .limit(80);

  if (error) {
    throw new Error(error.message);
  }

  return (data ?? []) as LearningRow[];
}

export default async function MemoryReviewPage() {
  await requirePrivateSession();
  const [rows, research, advisory, secondTrial, renewalReview] = await Promise.all([loadQueue(), readSpecialistResearchStatus(), readSyntiaReviewPilot(), readSyntiaSecondReviewPilot(), readSreRenewalReview()]);
  const gate = getSyntiaMemoryReviewGatePublicContext();

  const pending = rows.filter((row) => row.status === "pending_review").length;
  const approved = rows.filter((row) => row.status === "approved").length;
  const rejected = rows.filter((row) => row.status === "rejected").length;
  const blocked = rows.filter((row) => row.status === "blocked").length;

  return (
    <PageShell
      title="Review de Memoria"
      subtitle="Owner Decision real para publicar memoria curada. Nada se publica si no pasa por aprobación owner."
      actions={
        <div className="flex flex-wrap gap-2">
          <Link href="/memory" className="hocker-button-secondary">
            Memoria
          </Link>
          <Link href="/dashboard" className="hocker-button-primary">
            Panel
          </Link>
        </div>
      }
    >
      <div className="flex flex-col gap-6">
        <section className="grid grid-cols-1 gap-3 md:grid-cols-4">
          <div className="hocker-panel-pro p-4">
            <p className="text-[9px] font-black uppercase tracking-widest text-amber-400">Pendientes</p>
            <p className="mt-1 text-2xl font-black text-white">{pending}</p>
          </div>
          <div className="hocker-panel-pro p-4">
            <p className="text-[9px] font-black uppercase tracking-widest text-emerald-400">Aprobadas</p>
            <p className="mt-1 text-2xl font-black text-white">{approved}</p>
          </div>
          <div className="hocker-panel-pro p-4">
            <p className="text-[9px] font-black uppercase tracking-widest text-slate-400">Rechazadas</p>
            <p className="mt-1 text-2xl font-black text-white">{rejected}</p>
          </div>
          <div className="hocker-panel-pro p-4">
            <p className="text-[9px] font-black uppercase tracking-widest text-red-400">Bloqueadas</p>
            <p className="mt-1 text-2xl font-black text-white">{blocked}</p>
          </div>
        </section>

        <section className="hocker-panel-pro p-5">
          <h2 className="text-lg font-bold text-white">Actualización de conocimientos</h2>
          <p className="mt-2 text-sm leading-6 text-slate-300">SYNTIA controla las fuentes oficiales y su vigencia. Solo una revisión de SYNTIA y una publicación owner verificadas permiten marcar evidencia como vigente. Esto no certifica la experiencia de ninguna AGI.</p>
          {research.ok ? (
            <>
              <p className="mt-3 text-sm font-semibold text-white">{research.complete_specialists} de {research.specialists.length} especialistas con todas sus fuentes vigentes.</p>
              {research.attention_required ? <p className="mt-2 text-sm text-amber-200">Hay fuentes que necesitan revisión.</p> : null}
              {research.renewal_plan.source_count>0 ? <p className="mt-2 text-sm text-amber-200">{research.renewal_plan.source_count} fuentes vencidas requieren una nueva consulta ({research.renewal_plan.assignment_count} asignaciones). No se enviarán ni aprobarán automáticamente.</p> : null}
              {research.source_refresh.note_count>0 ? <details className="mt-4 rounded-xl border border-white/10 p-3">
                <summary className="cursor-pointer text-sm font-semibold text-white">Notas renovadas sin enviar · {research.source_refresh.note_count} fuentes · {research.source_refresh.assignment_count} asignaciones</summary>
                <p className="mt-2 text-sm text-slate-300">Consulta asistida por operador. No acredita revisión independiente, no se ha enviado a la cola y no cuenta como conocimiento aprobado. Se requiere el circuito de revisión independiente antes de cualquier envío.</p>
                <ul className="mt-3 space-y-3">
                  {research.source_refresh.notes.map(note=><li key={note.source_id} className="text-sm text-slate-300">
                    <a href={note.url} target="_blank" rel="noopener noreferrer" className="font-semibold text-sky-200 underline">{note.title}</a>
                    <p className="mt-1">{note.summary}</p>
                    <p className="mt-1 text-xs text-slate-400">{note.target_count} asignaciones · consultada {note.consulted_at.slice(0,10)} UTC · vence {note.expires_at.slice(0,10)} UTC</p>
                  </li>)}
                </ul>
              </details> : null}
              <div className="mt-4 space-y-3">
                {research.specialists.map((specialist) => (
                  <details key={specialist.agi_id} className="rounded-xl border border-white/10 p-3">
                    <summary className="cursor-pointer text-sm font-semibold text-white">
                      {specialist.agi_id.replaceAll("_"," ").toUpperCase()} · {specialist.sources.filter(x=>x.state==="current").length}/{specialist.sources.length} vigentes · cada {specialist.maximum_age_days} días
                    </summary>
                    <p className="mt-2 text-sm text-slate-300">{specialist.focus}</p>
                    <ul className="mt-3 space-y-2 text-sm">
                      {specialist.sources.map(source=>(
                        <li key={source.source_id} className="flex flex-wrap justify-between gap-2">
                          <a className="break-words text-sky-200 underline" href={source.url} target="_blank" rel="noreferrer">{source.title}</a>
                          <span className={source.state==="current"?"text-emerald-200":"text-amber-200"}>{({current:"Vigente",stale:"Vencida",missing:"Sin evidencia",pending:"Pendiente",rejected:"Rechazada",unverified:"Sin verificar"})[source.state]}{source.ready_for_owner?" · lista para decisión del propietario":""}{source.due_at ? (source.state==="stale"?" · venció ":" · vence ")+source.due_at.slice(0,10)+" UTC":""}</span>
                        </li>
                      ))}
                    </ul>
                  </details>
                ))}
              </div>
            </>
          ) : <p className="mt-3 text-sm text-amber-200">No se pudo comprobar la evidencia. No se consideran vigentes las fuentes sin una consulta completa.</p>}
          <div className="mt-4 border-t border-white/10 pt-4">
            <h3 className="text-sm font-semibold text-white">Evaluación de SYNTIA · Google SRE</h3>
            {advisory.status==="verified_advisory" ? (
              <div className="mt-2 space-y-2 text-sm text-slate-300">
                <p className="font-semibold text-white">{({supported:"Respaldada por los pasajes",partial:"Respaldo parcial",unsupported:"Sin respaldo",insufficient:"Evidencia insuficiente"})[advisory.assessment.assessment]}</p>
                <p>{advisory.assessment.reason}</p>
                <p>{advisory.assessment.limitations}</p>
                <p><a href={advisory.source_url} target="_blank" rel="noreferrer" className="text-sky-200 underline">Fuente consultada</a> · {safeDate(advisory.observed_at)}</p>
                <p className="text-xs text-amber-200">{advisory.current_for_review?"Evaluación orientativa; no aprueba ni publica conocimiento.":"Evaluación histórica; no autoriza una nueva revisión."}</p>
              </div>
            ) : <p className="mt-2 text-sm text-amber-200">{advisory.status==="not_started"?"Sin ejecución comprobada.":advisory.status==="failed"?"Evaluación fallida; no se repetirá automáticamente.":"No se pudo confirmar una evaluación completa."}</p>}
            <div className="mt-4 rounded-xl border border-white/10 p-3">
              <p className="font-semibold text-white">Segunda prueba controlada</p>
              {secondTrial.status==="verified_advisory" ? <div className="mt-2 space-y-2 text-sm text-slate-300">
                <p className="text-emerald-200">Evaluación orientativa verificada; no publica conocimiento.</p>
                <p>{secondTrial.assessment.reason}</p><p>{secondTrial.assessment.limitations}</p>
                <p><a href={secondTrial.source_url} target="_blank" rel="noreferrer" className="text-sky-200 underline">Fuente consultada</a> · {safeDate(secondTrial.observed_at)}</p>
                {!secondTrial.current_for_review?<p className="text-amber-200">Evidencia histórica; fuente vencida.</p>:null}
              </div> : <p className="mt-2 text-sm text-amber-200">{secondTrial.can_start?"Disponible para una sola confirmación.":secondTrial.status==="failed"?"Prueba fallida; no se repetirá.":secondTrial.status==="proposal_not_eligible"?"La fuente ya no es elegible para esta prueba.":secondTrial.status==="disabled"?"Prueba deshabilitada.":"No hay una ejecución completa confirmada."}</p>}
            </div>
            <div className="mt-4 rounded-xl border border-white/10 p-3">
              <h3 className="font-semibold text-white">Contraste técnico · propuesta renovada</h3>
              {renewalReview.status==="verified_renewal_review" ? <div className="mt-2 space-y-2 text-sm text-slate-300">
                <p className="text-emerald-200">Ejecución y evidencias verificadas; esto no garantiza la exactitud del contenido.</p>
                <details className="rounded-lg border border-white/10 p-3">
                  <summary className="cursor-pointer font-semibold text-white">Respuesta original del modelo (conservada)</summary>
                  <div className="mt-2 space-y-2">
                    <p>{({supported:"El modelo indicó respaldo",partial:"El modelo indicó respaldo parcial",unsupported:"El modelo indicó falta de respaldo",insufficient:"El modelo indicó evidencia insuficiente"})[renewalReview.assessment.assessment]}</p>
                    <p>{renewalReview.assessment.reason}</p><p>{renewalReview.assessment.limitations}</p>
                  </div>
                </details>
                <p><a href={renewalReview.source_url} target="_blank" rel="noreferrer" className="text-sky-200 underline">Fuente consultada</a> · {safeDate(renewalReview.observed_at)}</p>
                {renewalReview.semantic_correction ? (
                  <div className="space-y-3 rounded-lg border border-amber-400/25 bg-amber-400/5 p-3">
                    <p className="font-semibold text-amber-200">Error de interpretación confirmado en la respuesta original.</p>
                    <p>El contraste de los dos pasajes exactos respalda la propuesta limitada y identifica los elementos que el modelo omitió incorrectamente. No se repitió la evaluación ni se modificó la respuesta original.</p>
                    <p className="font-semibold text-white">Afirmaciones respaldadas por los pasajes</p>
                    <ul className="space-y-2 pl-4 list-disc">
                      {renewalReview.semantic_correction.claims.map(claim=>(
                        <li key={claim.id}>{claim.finding_es}<span className="block text-xs text-slate-400">Pasaje: {claim.passage_id==="dependencies"?"Dependencias":"Saturación y recursos"}</span></li>
                      ))}
                    </ul>
                    <p className="font-semibold text-white">Límites de este contraste</p>
                    <ul className="space-y-1 pl-4 list-disc">
                      {renewalReview.semantic_correction.corrected_limitations.map((limitation,index)=>(
                        <li key={index}>{limitation}</li>
                      ))}
                    </ul>
                    <p><a href={renewalReview.semantic_correction.source_url} target="_blank" rel="noreferrer" className="text-sky-200 underline">Fuente oficial</a> · <a href={renewalReview.semantic_correction.provenance.review_receipt_url} target="_blank" rel="noreferrer" className="text-sky-200 underline">Registro del contraste</a></p>
                  </div>
                ) : <p className="text-amber-200">No se confirmó una corrección de contenido para esta evidencia. No permite tomar una decisión de publicación.</p>}
                <p className="text-amber-200">Este contraste no es una aprobación, publicación ni aprendizaje registrado. La identidad revisora independiente todavía no está habilitada.</p>
                {!renewalReview.current_for_review?<p className="text-amber-200">Evidencia histórica; no autoriza decisiones posteriores.</p>:null}
              </div> : <p className="mt-2 text-sm text-amber-200">{renewalReview.can_start?"Disponible para una sola confirmación.":renewalReview.status==="failed"?"Revisión fallida; no se repetirá.":renewalReview.status==="proposal_not_eligible"?"La propuesta no es elegible para esta revisión.":renewalReview.status==="disabled"?"Revisión deshabilitada.":"No hay una revisión completa confirmada."}</p>}
            </div>
            {VERTX_REVIEW_PREPARATION.status==="signature_verifier_prepared" && !VERTX_REVIEW_PREPARATION.identity_provisioned ? (
              <div className="mt-4 rounded-xl border border-white/10 p-3">
                <h3 className="font-semibold text-white">VERTX · revisión independiente</h3>
                <p className="mt-2 text-sm text-slate-300">Se preparó la comprobación de firmas para validar la identidad y las evidencias exactas. Aún no hay una identidad revisora habilitada ni una revisión formal registrada.</p>
                <p className="mt-2 text-sm text-amber-200">La aprobación y publicación siguen bloqueadas. Falta el registro de uso único de la firma y la decisión del propietario.</p>
              </div>
            ):null}
            <div className="mt-4"><SpecialistResearchIntakeButton secondReady={secondTrial.can_start} renewalReady={research.ok&&research.sre_renewal_ready} renewalReviewReady={renewalReview.can_start} /></div>
          </div>
        </section>

        <Hint title="12.7H activo">
          Este módulo ignora reviewer_role enviado por body. La publicación en Memory Mirror solo ocurre con sesión owner real y queda auditada.
        </Hint>

        <section className="hocker-panel-pro p-5">
          <p className="text-[9px] font-black uppercase tracking-widest text-slate-500">Contrato</p>
          <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-500">Versión</p>
              <p className="mt-1 text-sm font-black text-white">{gate.version}</p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-500">Modo</p>
              <p className="mt-1 text-sm font-black text-white">{gate.mode}</p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-500">Siguiente</p>
              <p className="mt-1 text-sm font-bold text-slate-300">{gate.next_step}</p>
            </div>
          </div>
        </section>

        <section className="hocker-panel-pro overflow-hidden">
          <div className="border-b border-white/5 p-5">
            <p className="text-[9px] font-black uppercase tracking-widest text-slate-500">Cola</p>
            <h2 className="mt-1 text-lg font-black text-white">Propuestas de memoria</h2>
          </div>

          <div className="divide-y divide-white/5">
            {rows.map((row) => {
              const isPending = row.status === "pending_review";
              // The same server-side reservation predicate covers every receipt marker.
              const isSreRenewal = isReservedSreRenewalProposal(row);

              return (
                <article key={row.id} className="p-5">
                  <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
                    <div className="max-w-4xl">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`rounded-full border px-2.5 py-1 text-[9px] font-black uppercase tracking-widest ${statusClass(row.status)}`}>
                          {row.status ?? "unknown"}
                        </span>
                        <span className={`rounded-full border px-2.5 py-1 text-[9px] font-black uppercase tracking-widest ${riskClass(row.risk_level)}`}>
                          {row.risk_level ?? "risk"}
                        </span>
                        <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-[9px] font-black uppercase tracking-widest text-slate-300">
                          {row.source_agi_name || row.source_agi_id || "AGI"}
                        </span>
                      </div>

                      <h3 className="mt-3 text-base font-black text-white">
                        {row.learning_title || "Propuesta sin título"}
                      </h3>
                      <p className="mt-2 text-sm leading-6 text-slate-300">
                        {row.learning_summary || "Sin resumen."}
                      </p>

                      <div className="mt-3 grid grid-cols-1 gap-2 text-[10px] font-bold uppercase tracking-widest text-slate-500 md:grid-cols-2">
                        <p>Tipo: {row.update_type || "—"}</p>
                        <p>Fuente: {row.source_type || "—"}</p>
                        <p>Owner approval: {row.requires_owner_approval ? "sí" : "no"}</p>
                        <p>Fecha: {safeDate(row.created_at)}</p>
                      </div>

                      <p className="mt-3 break-all text-[10px] font-bold text-slate-600">
                        {row.canonical_memory_key || row.id}
                      </p>
                    </div>

                    <div className="w-full shrink-0 xl:w-[360px]">
                      <MemoryReviewDecisionButtons
                        learningEventId={row.id}
                        projectId={row.project_id}
                        disabled={!isPending}
                        approvalDisabled={isSreRenewal}
                      />
                      {isPending&&isSreRenewal?<p className="mt-2 text-sm text-amber-200">Falta una revisión independiente autorizada. La aprobación y publicación siguen bloqueadas. Solo el propietario autenticado puede detener esta propuesta.</p>:null}
                      {!isPending ? (
                        <p className="mt-2 text-[10px] font-bold uppercase tracking-widest text-slate-600">
                          Esta propuesta ya fue procesada.
                        </p>
                      ) : null}
                    </div>
                  </div>
                </article>
              );
            })}

            {rows.length === 0 ? (
              <div className="p-5 text-sm text-slate-400">
                No hay propuestas de memoria para revisar.
              </div>
            ) : null}
          </div>
        </section>
      </div>
    </PageShell>
  );
}

