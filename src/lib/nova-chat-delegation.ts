import "server-only";
import { randomUUID } from "node:crypto";
import { requireOwnerAal2Api } from "@/lib/owner-session-gate";
import { appendAgiMessage, ensureAgiSession, syncAgiTurnToLegacyNova } from "@/lib/agi-session-store";
import { freeChatNovaHostiaDelegationConfigured, runOneChatNovaHostiaDelegation } from "@/lib/agi-free-delegation-canary";
import { chatDelegationSameOrigin, isNovaChatDelegationConfirmation, isNovaChatInspectionConfirmation, isNovaChatInspectionRecoveryConfirmation, isNovaChatInfrastructureConfirmation, isNovaChatHealthConfirmation } from "@/lib/nova-chat-delegation-contract";

const PROJECT = "hocker-one";
type ResponseBody = Record<string, unknown>;
type ChatDelegationResult = { status: number; body: ResponseBody };
function fail(status: number, error: string): ChatDelegationResult {
  return {status, body:{ok:false,error,actions:[],meta:{route:"free-chat-nova-hostia-delegation",no_paid_fallback:true,no_autonomous_dispatch:true}}};
}

export async function chatDelegationResponse(request: Request, input: {
  project_id: string; user_id: string; thread_id?: string | null; message: string;
  allow_actions: boolean; tools_requested?: unknown;
}): Promise<ChatDelegationResult> {
  // This endpoint path is isolated from ordinary inference and never falls back.
  const publicHealth = isNovaChatHealthConfirmation(input.message);
  const infrastructure = isNovaChatInfrastructureConfirmation(input.message);
  const recovery = isNovaChatInspectionRecoveryConfirmation(input.message);
  const inspection = recovery || isNovaChatInspectionConfirmation(input.message);
  const kind = publicHealth ? "public_health" as const : infrastructure ? "infrastructure" as const : recovery ? "inspection_recovery" as const : inspection ? "inspection" as const : undefined;
  const route = publicHealth ? "free-chat-nova-hostia-public-health" : infrastructure ? "free-chat-nova-hostia-infrastructure" : recovery ? "free-chat-nova-hostia-inspection-recovery" : inspection ? "free-chat-nova-hostia-inspection" : "free-chat-nova-hostia-delegation";
  if (input.project_id !== PROJECT || (!isNovaChatDelegationConfirmation(input.message) && !inspection && !infrastructure && !publicHealth) ||
    input.allow_actions || (input.tools_requested !== undefined && (!Array.isArray(input.tools_requested) || input.tools_requested.length !== 0))) {
    return fail(400,"La revisión de HOSTIA requiere una confirmación exclusiva de solo lectura.");
  }
  if (!chatDelegationSameOrigin(request.url, request.headers.get("origin"),request.headers.get("host"))) {
    return fail(403,"Envía la confirmación desde el chat oficial.");
  }
  const owner = await requireOwnerAal2Api(PROJECT);
  if (!owner.ok || owner.userId !== input.user_id) return fail(403,"Confirma primero tu identidad en el panel de propietario.");
  if (!freeChatNovaHostiaDelegationConfigured(kind)) return fail(409,"La delegación desde el chat aún no está habilitada.");
  const threadId = input.thread_id || randomUUID();
  const traceId = randomUUID();
  try {
    const session = await ensureAgiSession({thread_id:threadId,project_id:PROJECT,user_id:owner.userId,
      agi_id:"nova",channel:"hocker-one",surface:"nova-chat",title:"Revisión de HOSTIA desde NOVA"});
    const user = await appendAgiMessage({session_id:session.session_id,project_id:PROJECT,agi_id:"nova",
      role:"user",content:input.message,trace_id:traceId,message_key:traceId+":user",
      meta:{runtime:"hocker-one-unified",route,explicit_confirmation:true}});
    const result = await runOneChatNovaHostiaDelegation(owner.userId,{session_id:session.session_id,
      thread_id:session.thread_id,message_id:user.id,trace_id:traceId,...(kind ? {kind} : {})});
    if (typeof result.child.summary !== "string" || typeof result.parent.summary !== "string") {
      return fail(503,"No pude confirmar ambos resultados. Consulta el estado de la revisión antes de repetir.");
    }
    const summary = (value:string) => value.trim().replace(/FIN_DELEGACION\.?$/,"").trim();
    const observations = result.child.observations;
    const [github, supabase] = observations ?? [];
    if (inspection && (!observations || observations.length !== 2 || !github || !supabase || github.tool_key !== "github" || supabase.tool_key !== "supabase" || github.summary.repo_found !== true || supabase.summary.profile_found !== true || supabase.summary.actions_guarded !== true || typeof github.summary.default_branch !== "string" || typeof supabase.summary.status !== "string")) {
      return fail(503,"No pude confirmar ambas consultas. Consulta el estado antes de repetir.");
    }
    if (infrastructure && (!observations || observations.length !== 2 || !github || !supabase ||
      github.tool_key !== "vercel" || github.scope !== "hostia_vercel_production_alias" ||
      github.summary.production_alias !== "hockerone.vercel.app" || typeof github.summary.deployment_state !== "string" ||
      supabase.tool_key !== "cloudflare" || supabase.scope !== "hostia_cloudflare_workers_ai_catalog" ||
      supabase.summary.model_listed !== true || typeof supabase.summary.model !== "string")) {
      return fail(503,"No pude confirmar ambas observaciones de infraestructura. Consulta su estado antes de repetir.");
    }
    const validHealth = (fact:typeof github, key:string, scope:string) =>
      fact && fact.tool_key===key && fact.scope===scope &&
      ["reachable","contract_mismatch","redirected","restricted","http_error","unknown"].includes(String(fact.summary.http_state)) &&
      ["resolved","unknown"].includes(String(fact.summary.dns_state)) &&
      ["valid","expiring","invalid_certificate","unknown"].includes(String(fact.summary.tls_state)) &&
      (fact.summary.certificate_expires_at===null || typeof fact.summary.certificate_expires_at==="string") &&
      fact.summary.uptime_verified===false && fact.summary.cron_verified===false && fact.summary.authenticated_endpoints_verified===false;
    if (publicHealth && (!observations || observations.length!==2 ||
      !validHealth(github,"vercel","hostia_hocker_one_public_health") ||
      !validHealth(supabase,"cloudflare","hostia_coordinator_public_health"))) {
      return fail(503,"No pude confirmar ambas observaciones públicas. Consulta su estado antes de repetir.");
    }
    const labels:Record<string,string>={reachable:"respuesta esperada",contract_mismatch:"respuesta no coincide",redirected:"redirección no seguida",restricted:"acceso restringido",http_error:"error HTTP",unknown:"no confirmado",resolved:"resolución comprobada",valid:"certificado válido",expiring:"certificado próximo a vencer",invalid_certificate:"certificado no válido"};
    const healthLine=(name:string,fact:NonNullable<typeof github>)=>name+": HTTP "+labels[String(fact.summary.http_state)]+(fact.summary.http_status?" ("+fact.summary.http_status+")":"")+"; DNS "+labels[String(fact.summary.dns_state)]+"; TLS "+labels[String(fact.summary.tls_state)]+(fact.summary.certificate_expires_at?"; vence "+fact.summary.certificate_expires_at:"")+".";
    const reply = publicHealth && github && supabase ?
      "Comprobación puntual de salud pública completada.\n\n"+healthLine("Hocker ONE",github)+"\n"+healthLine("Coordinador NOVA",supabase)+"\n\nNOVA: "+summary(result.parent.summary)+"\n\nAnálisis de HOSTIA (orientativo, no evidencia adicional): "+summary(result.child.summary)+"\n\nNo se comprobó uptime histórico, rutas privadas, ejecución de Cron ni configuración DNS autoritativa. Un resultado no confirmado no demuestra una caída. No se modificaron sistemas externos." :
      infrastructure && github && supabase ?
      "Inspección limitada de infraestructura completada.\n\nVercel: despliegue de producción asignado a hockerone.vercel.app; estado: "+github.summary.deployment_state+".\nCloudflare: modelo "+supabase.summary.model+" encontrado en el catálogo.\n\nNOVA: "+summary(result.parent.summary)+"\n\nAnálisis de HOSTIA (orientativo, no evidencia adicional): "+summary(result.child.summary)+"\n\nNo se comprobaron el tiempo de actividad, endpoints, salud de Workers, DNS, certificados ni facturación. No se modificaron sistemas externos." :
      inspection && github && supabase ? "Inspección limitada completada con dos consultas reales de solo lectura.\n\nGitHub: repositorio HockerAGI/hocker.one accesible; rama principal: "+github.summary.default_branch+"; último envío: "+(github.summary.pushed_at ?? "sin dato")+".\nSupabase: perfil HOSTIA encontrado; estado: "+supabase.summary.status+"; modificaciones bloqueadas.\n\nNOVA: "+summary(result.parent.summary)+"\n\nAnálisis de HOSTIA (orientativo, no evidencia adicional): "+summary(result.child.summary)+"\n\nNo se comprobó la disponibilidad de Vercel ni Cloudflare ni el tiempo de actividad de los servicios. No se modificaron sistemas externos." : "Revisión delegada y completada. NOVA y HOSTIA registraron sus resultados.\n\nNOVA: "+summary(result.parent.summary)+
      "\n\nHOSTIA: "+summary(result.child.summary)+"\n\nSolo lectura: no se usaron herramientas ni se modificaron sistemas externos.";
    const meta = {route,runtime:"hocker-one-unified",verified_execution:true,
      free_only:true,no_paid_fallback:true,no_autonomous_dispatch:true,model_requests:2,tools_executed:(inspection || infrastructure || publicHealth) ? 2 : 0,external_writes_executed:false,
      ...((inspection || infrastructure || publicHealth) ? {observed_facts:observations,model_tools_executed:0} : {}),
      parent_run_id:result.parent.run_id,parent_result_hash:result.parent.result_hash,
      child_run_id:result.child.run_id,child_result_hash:result.child.result_hash};
    const assistant = await appendAgiMessage({session_id:session.session_id,project_id:PROJECT,agi_id:"nova",
      role:"assistant",content:reply,trace_id:traceId,message_key:traceId+":assistant",meta});
    let legacySync:unknown;
    try { legacySync = await syncAgiTurnToLegacyNova({session_id:session.session_id,user_message_id:user.id,assistant_message_id:assistant.id}); }
    catch { legacySync={state:"pending_reconcile",canonical_persistence_intact:true}; }
    return {status:200,body:{ok:true,reply,project_id:PROJECT,thread_id:session.thread_id,session_id:session.session_id,
      trace_id:traceId,actions:[],meta:{...meta,persisted:{user_message_id:user.id,assistant_message_id:assistant.id,legacy_sync:legacySync}}}};
  } catch (error) {
    if (error instanceof Error && error.message === "FREE_DELEGATION_RECOVERY_NOT_ELIGIBLE") {
      return fail(409,"No hay una revisión anterior fallida que pueda recuperarse de forma segura.");
    }
    if (error instanceof Error && error.message === "FREE_DELEGATION_ALREADY_STARTED") {
      return fail(409,"Esta revisión única ya fue iniciada. Consulta su estado; no se volverá a ejecutar.");
    }
    return fail(409,"No pude confirmar la revisión completa. Consulta su estado antes de cualquier otra acción; no se repetirá automáticamente.");
  }
}
