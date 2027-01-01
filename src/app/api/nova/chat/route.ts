import { novaProtectedAvailability, NOVA_PROTECTED_UNAVAILABLE } from "@/lib/nova-environment";
import { cloudflareZeroCreditMode } from "@/lib/cloudflare-zero-credit-policy";
import { isNovaChatDelegationConfirmation, isNovaChatInspectionConfirmation, isNovaChatInspectionRecoveryConfirmation, isNovaChatInfrastructureConfirmation, isNovaChatHealthConfirmation } from "@/lib/nova-chat-delegation-contract";
import { chatDelegationResponse } from "@/lib/nova-chat-delegation";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { buildNovaProductionGateContext, getAgiQueueLock } from "@/lib/agi-queue-lock";
import { requireProjectRole, toApiError } from "@/app/api/_lib";
import { buildNovaChatActionDraftPreview } from "@/lib/nova-chat-action-drafts";
import { materializeNovaApplicationDeliveryFromChat } from "@/lib/nova-application-delivery-materializer";
import { materializeNovaMcpActionsFromUpstream } from "@/lib/nova-mcp-action-materializer";
import {
  buildNovaCapabilitiesReply,
  buildNovaChatCapabilitiesContext,
  buildNovaUpstreamRuntimeContext,
  shouldAnswerCapabilitiesLocally,
} from "@/lib/hocker-tool-router";
import { log } from "@/lib/logger";
import { AgiPrivateSessionAccessError, assertAgiPrivateThreadAccess, persistDedicatedNovaFallbackTurn, type AgiPrivateThreadBinding } from "@/lib/agi-session-store";
import { runToolEnabledUnifiedNovaChat, decideNovaChatRoutes, NovaPrimaryUnavailableBeforeInferenceError } from "@/lib/unified-nova-chat-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

const ChatSchema = z.object({
  project_id: z.string().min(1).default(process.env.NEXT_PUBLIC_HOCKER_PROJECT_ID || "hocker-one"),
  thread_id: z.string().uuid().nullable().optional(),
  message: z.string().min(1),
  prefer: z.string().optional().transform(() => "auto"),
  mode: z.enum(["auto", "fast", "pro"]).default("auto"),
  allow_actions: z.boolean().default(false),
  user_id: z.string().nullable().optional(),
  user_email: z.string().email().nullable().optional(),
  context_data: z.record(z.string(), z.unknown()).optional(),
});

type NovaChatResponse = {
  ok: boolean;
  project_id?: string;
  thread_id?: string;
  reply?: string;
  provider?: string;
  model?: string;
  intent?: string;
  agi_id?: string;
  actions?: unknown[];
  trace_id?: string | null;
  citations?: Array<{
    url: string;
    title?: string;
    cited_text?: string;
    start_index?: number;
    end_index?: number;
    provider: string;
  }>;
  meta?: Record<string, unknown>;
  error?: string;
};

function getNovaBaseUrl(): string {
  return String(process.env.NOVA_AGI_URL ?? "").trim().replace(/\/$/, "");
}

function getNovaKey(): string {
  return String(process.env.NOVA_ORCHESTRATOR_KEY ?? "").trim();
}

function sanitizeNovaPayload(
  payload: NovaChatResponse,
  injectedMeta: Record<string, unknown>,
  localActionDraft: Record<string, unknown> | null = null,
): Record<string, unknown> {
  if (!payload.ok) {
    return {
      ok: false,
      error: payload.error ?? "NOVA no pudo completar la solicitud.",
      trace_id: payload.trace_id ?? null,
      meta: injectedMeta,
    };
  }

  const controls =
    payload.meta &&
    typeof payload.meta.controls === "object" &&
    payload.meta.controls !== null &&
    !Array.isArray(payload.meta.controls)
      ? (payload.meta.controls as Record<string, unknown>)
      : {};

  return {
    ok: true,
    project_id: payload.project_id,
    thread_id: payload.thread_id,
    reply: payload.reply ?? "",
    intent: payload.intent,
    agi_id: payload.agi_id,
    actions: localActionDraft ? [localActionDraft] : [],
    trace_id: payload.trace_id ?? null,
    citations: payload.citations ?? [],
    meta: {
      reason: payload.meta?.reason,
      agi_registry: payload.meta?.agi_registry,
      syntia_memory: payload.meta?.syntia_memory,
      syntia_memory_items: payload.meta?.syntia_memory_items,
      controls: {
        allow_write: false,
        requested_actions: false,
        enqueued_actions: localActionDraft ? [localActionDraft] : [],
        action_policy: localActionDraft
          ? "nova_chat_action_draft_12_7j_no_execution"
          : "production_gate_12_7c_1_chat_does_not_enqueue_actions",
        upstream_requested_actions: controls.requested_actions,
      },
      context_data: payload.meta?.context_data ?? {},
      chat_action_draft: localActionDraft,
      web: {
        citations: Array.isArray(payload.citations) ? payload.citations.length : 0,
        grounded: Array.isArray(payload.citations) && payload.citations.length > 0,
      },
      ...injectedMeta,
    },
  };
}

export async function POST(req: Request): Promise<Response> {
  const baseUrl = getNovaBaseUrl();
  const key = getNovaKey();
  const jsonBody: unknown = await req.json().catch(() => ({}));
  const parsed = ChatSchema.safeParse(jsonBody);

  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: "Payload inválido para NOVA.", issues: parsed.error.flatten() },
      { status: 400 },
    );
  }

  let chatCtx: Awaited<ReturnType<typeof requireProjectRole>>;
  try {
    chatCtx = await requireProjectRole(parsed.data.project_id, ["owner", "admin", "operator", "viewer"]);
  } catch (error) {
    const apiError = toApiError(error);
    return NextResponse.json(apiError.payload, { status: apiError.status });
  }

  if (!novaProtectedAvailability().available) return NextResponse.json({ ok: false, error: NOVA_PROTECTED_UNAVAILABLE }, { status: 503, headers: { "Cache-Control": "no-store" } });
  if (isNovaChatDelegationConfirmation(parsed.data.message) || isNovaChatInspectionConfirmation(parsed.data.message) || isNovaChatInspectionRecoveryConfirmation(parsed.data.message) || isNovaChatInfrastructureConfirmation(parsed.data.message) || isNovaChatHealthConfirmation(parsed.data.message)) {
    const result = await chatDelegationResponse(req,{project_id:chatCtx.project_id,user_id:chatCtx.user.id,
      thread_id:parsed.data.thread_id,message:parsed.data.message,allow_actions:parsed.data.allow_actions,
      tools_requested:jsonBody && typeof jsonBody==="object" && "tools_requested" in jsonBody ? jsonBody.tools_requested : undefined});
    return NextResponse.json(result.body,{status:result.status,headers:{"Cache-Control":"no-store"}});
  }
  const queueLock = await getAgiQueueLock(chatCtx.project_id);
  const productionGateContext = buildNovaProductionGateContext(queueLock);
  const capabilitiesContract = buildNovaChatCapabilitiesContext(parsed.data.message, chatCtx.project_id);
  const injectedMeta = { ...productionGateContext, capabilities_contract: capabilitiesContract };
  const upstreamRuntimeContext = buildNovaUpstreamRuntimeContext(
    capabilitiesContract,
    productionGateContext,
  );

  let localActionDraft: Record<string, unknown> | null = null;
  let upstreamActionActorId: string | null = null;
  const draftPreview = buildNovaChatActionDraftPreview({
    project_id: chatCtx.project_id,
    message: parsed.data.message,
    queue_lock: queueLock,
  });

  const routeThroughEngineeringRuntime =
    draftPreview?.scope === "github_code";

  if (draftPreview && parsed.data.allow_actions) {
    try {
      const actionCtx = await requireProjectRole(chatCtx.project_id, ["owner", "admin", "operator"]);
      upstreamActionActorId = actionCtx.user.id;

      // New-app bootstrap keeps its deterministic GitHub -> Vercel chain.
      // Existing-app engineering always reaches the real NOVA tool loop so
      // read-only inspection can happen before any mutation is proposed.
      if (draftPreview.scope === "application_delivery") {
        localActionDraft = (await materializeNovaApplicationDeliveryFromChat({
          project_id: actionCtx.project_id,
          message: parsed.data.message,
          queue_lock: queueLock,
          created_by: actionCtx.user.id,
        })) as Record<string, unknown> | null;
      }
    } catch (error) {
      const apiError = toApiError(error);
      return NextResponse.json(apiError.payload, { status: apiError.status });
    }
  } else if (draftPreview && !routeThroughEngineeringRuntime) {
    // Non-engineering action requests stay in the safe local draft path.
    // Engineering requests must still execute READ-only MCP inspection even
    // when allow_actions=false; writes remain blocked until Owner Gate.
    localActionDraft = draftPreview as Record<string, unknown>;
  }

  if (localActionDraft) {
    const draft = localActionDraft as Record<string, unknown>;
    const enqueued = draft.enqueued === true;
    const materialized = draft.materialized === true;
    const scope = String(draft.scope ?? "general_action");
    const ownerAgi = String(draft.owner_agi ?? "nova");

    return Response.json({
      ok: true,
      project_id: chatCtx.project_id,
      thread_id: null,
      reply: materialized
        ? "Preparé acciones GitHub reales en cola segura. No ejecuté nada: quedaron esperando autorización Owner Gate."
        : enqueued
          ? "Preparé un borrador seguro desde NOVA Chat y lo dejé pendiente de revisión. No ejecuté nada."
          : "Preparé un preview seguro de acción desde NOVA Chat. No encolé ni ejecuté nada.",
      intent: "action_draft",
      agi_id: ownerAgi,
      actions: [localActionDraft],
      trace_id: null,
      meta: {
        reason: "Respuesta local 12.7J-1A: los borradores de acción se responden desde Hocker ONE sin depender del upstream.",
        controls: {
          allow_write: false,
          requested_actions: true,
          enqueued_actions: enqueued ? [localActionDraft] : [],
          action_policy: materialized
            ? "nova_github_materialized_actions_waiting_owner_gate"
            : enqueued
              ? "nova_chat_action_draft_enqueued_no_execution"
              : "nova_chat_action_draft_preview_no_execution",
          upstream_requested_actions: false,
          upstream_called: false,
        },
        chat_action_draft: localActionDraft,
        action_scope: scope,
        ...injectedMeta,
      },
    });
  }

  if (shouldAnswerCapabilitiesLocally(parsed.data.message)) {
    return NextResponse.json(
      {
        ok: true,
        project_id: chatCtx.project_id,
        thread_id: parsed.data.thread_id ?? null,
        reply: buildNovaCapabilitiesReply(capabilitiesContract),
        intent: "capabilities",
        agi_id: "nova",
        actions: [],
        trace_id: null,
        meta: {
          reason: "Respuesta local desde capabilities_contract. No se llamó a un runtime de inferencia porque es estado real del sistema.",
          controls: {
            allow_write: false,
            requested_actions: false,
            enqueued_actions: [],
            action_policy: "local_capabilities_contract_no_execution",
            upstream_requested_actions: false,
          },
          ...injectedMeta,
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store, max-age=0" } },
    );
  }

  if (parsed.data.allow_actions && !upstreamActionActorId) {
    try {
      const actionCtx = await requireProjectRole(chatCtx.project_id, ["owner", "admin", "operator"]);
      upstreamActionActorId = actionCtx.user.id;
    } catch (error) {
      const apiError = toApiError(error);
      return NextResponse.json(apiError.payload, { status: apiError.status });
    }
  }

  const requestThreadId = parsed.data.thread_id ?? randomUUID();
  const requestTraceId = randomUUID();
  const guardedPayload = {
    ...parsed.data,
    thread_id: requestThreadId,
    project_id: chatCtx.project_id,
    user_id: chatCtx.user.id,
    user_email: chatCtx.user.email ?? null,
    mode: "auto",
    prefer: "auto",
    allow_actions: Boolean(upstreamActionActorId),
    context_data: {
      ...(parsed.data.context_data ?? {}),
      hocker_runtime: {
        ...(typeof parsed.data.context_data?.hocker_runtime === "object"
          ? parsed.data.context_data.hocker_runtime
          : {}),
        ...upstreamRuntimeContext,
        request_trace_id: requestTraceId,
      },
    },
  };

  const finalizeRuntimeResponse = async (
    responseJson: NovaChatResponse,
    runtimeMeta: Record<string, unknown>,
    status = 200,
  ): Promise<Response> => {
    let mcpBridge: Awaited<ReturnType<typeof materializeNovaMcpActionsFromUpstream>> = {
      actions: [],
      rejected: [],
    };

    const responseMeta = responseJson.meta;
    const responseMcp =
      responseMeta &&
      typeof responseMeta.mcp === "object" &&
      responseMeta.mcp !== null &&
      !Array.isArray(responseMeta.mcp)
        ? (responseMeta.mcp as Record<string, unknown>)
        : {};
    const hasDeferredMcpActions =
      Array.isArray(responseMcp.deferred_actions) && responseMcp.deferred_actions.length > 0;

    if (upstreamActionActorId && hasDeferredMcpActions) {
      try {
        mcpBridge = await materializeNovaMcpActionsFromUpstream({
          project_id: chatCtx.project_id,
          created_by: upstreamActionActorId,
          original_message: parsed.data.message,
          trace_id: responseJson.trace_id ?? requestTraceId,
          upstream_meta: responseMeta,
        });
      } catch (error) {
        mcpBridge = {
          actions: [],
          rejected: [{ reason: "El borrador MCP no pasó la validación de Hocker One." }],
        };
        log.error("NOVA MCP Owner Gate materialization rejected", {
          route: "/api/nova/chat",
          detail: error instanceof Error ? error.message.slice(0, 240) : "unknown",
        });
      }
    }

    const safePayload = sanitizeNovaPayload(
      responseJson,
      { ...injectedMeta, ...runtimeMeta },
      localActionDraft,
    );
    const currentActions = Array.isArray(safePayload.actions) ? safePayload.actions : [];
    safePayload.actions = [...currentActions, ...mcpBridge.actions];

    // The model only PROPOSES; report the actual durable queue outcome.
    // Do not claim that code was changed when validation/Queue Lock rejected it.
    const githubProposalRequested = Array.isArray(responseMcp.deferred_actions) &&
      responseMcp.deferred_actions.some((item: unknown) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return false;
        const draft = item as Record<string, unknown>;
        return draft.provider === "github" && draft.tool === "propose_code_change";
      });
    if (githubProposalRequested) {
      const githubDraft = (responseMcp.deferred_actions as unknown[]).find((item) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return false;
        const value = item as Record<string, unknown>;
        return value.provider === "github" && value.tool === "propose_code_change";
      }) as Record<string, unknown> | undefined;
      const draftArgs = githubDraft?.args && typeof githubDraft.args === "object" &&
        !Array.isArray(githubDraft.args) ? githubDraft.args as Record<string, unknown> : {};
      const fileCount = Array.isArray(draftArgs.changes) ? draftArgs.changes.length : 1;
      const expectedCount = fileCount + 2; // branch + N governed file writes + draft PR
      safePayload.reply = mcpBridge.actions.length === expectedCount && mcpBridge.rejected.length === 0
        ? "NOVA preparó " + String(expectedCount) + " acciones GitHub protegidas: crear rama, actualizar " +
          String(fileCount) + (fileCount === 1 ? " archivo" : " archivos") +
          " y abrir PR draft. Están pendientes de aprobación Owner Gate; todavía no se modificó GitHub."
        : "La propuesta de código no se materializó completamente y no se autorizó ninguna ejecución. Revisa el detalle de rechazo y las acciones que pudieran haber quedado pendientes en Owner Gate.";
    }

    const safeMeta =
      safePayload.meta &&
      typeof safePayload.meta === "object" &&
      !Array.isArray(safePayload.meta)
        ? (safePayload.meta as Record<string, unknown>)
        : {};
    const safeControls =
      safeMeta.controls &&
      typeof safeMeta.controls === "object" &&
      !Array.isArray(safeMeta.controls)
        ? (safeMeta.controls as Record<string, unknown>)
        : {};

    safeControls.requested_actions = parsed.data.allow_actions;
    safeControls.enqueued_actions = safePayload.actions;
    safeControls.upstream_requested_actions = Boolean(upstreamActionActorId);
    if (mcpBridge.actions.length > 0) {
      safeControls.action_policy = "nova_mcp_actions_waiting_owner_gate";
    }

    safeMeta.controls = safeControls;
    safeMeta.mcp_owner_gate = {
      requested: parsed.data.allow_actions,
      drafts_received: hasDeferredMcpActions,
      materialized: mcpBridge.actions.length,
      rejected: mcpBridge.rejected,
    };
    safePayload.meta = safeMeta;

    return NextResponse.json(safePayload, {
      status,
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  };

  let primaryResponseReceived = false;
  let primaryFallbackSessionId: string;
  try {
    const local = await runToolEnabledUnifiedNovaChat({
      project_id: chatCtx.project_id,
      thread_id: requestThreadId,
      message: parsed.data.message,
      user_id: chatCtx.user.id,
      user_email: chatCtx.user.email ?? null,
      context_data: guardedPayload.context_data,
      allow_actions: Boolean(upstreamActionActorId),
      oidc_token: req.headers.get("x-vercel-oidc-token"),
      trace_id: requestTraceId,
    });

    primaryResponseReceived = true;
    const localPayload = local as unknown as NovaChatResponse;
    return await finalizeRuntimeResponse(
      localPayload,
      {
        runtime_primary: "hocker-one-unified",
        dedicated_fallback_used: false,
        persisted: localPayload.meta?.persisted,
      },
      200,
    );
  } catch (localError) {
    if (localError instanceof AgiPrivateSessionAccessError) {
      return NextResponse.json({ok:false,error:"No se pudo verificar el acceso a esta conversación.",
        meta:{runtime_primary:"hocker-one-unified",dedicated_fallback_used:false}},
        {status:localError.status,headers:{"Cache-Control":"no-store"}});
    }
    log.error("NOVA unified runtime failure", {
      route: "/api/nova/chat",
      detail: localError instanceof Error ? localError.message.slice(0, 240) : "unknown",
      request_trace_id: requestTraceId,
    });
    // An exception after dispatch (including finalization) cannot prove that
    // the primary did not already persist or execute the turn.
    if (primaryResponseReceived || !(localError instanceof NovaPrimaryUnavailableBeforeInferenceError)) {
      return NextResponse.json({
        ok: false,
        error: "No se pudo confirmar el resultado de la solicitud a NOVA. Consulta Historial antes de repetir; no se repetirá automáticamente.",
        retry_automatically: false,
        reconciliation_required: true,
        meta: { ...injectedMeta, runtime_primary: "hocker-one-unified",
          dedicated_fallback_used: false, request_trace_id: requestTraceId },
      }, {status: 503, headers: {"Cache-Control": "no-store"}});
    }
    primaryFallbackSessionId = localError.sessionId;
  }

  // In explicit Free-only mode, NEVER fall back to the dedicated runtime:
  // its provider plan and token spending controls have not been certified.
  if (cloudflareZeroCreditMode() || decideNovaChatRoutes({ project_id: chatCtx.project_id, message: parsed.data.message, allow_actions: Boolean(upstreamActionActorId) }).freeOnlyChat) {
    return NextResponse.json({
      ok: false, error: "NOVA Free-only inference was unavailable; no paid fallback executed.",
      meta: { ...injectedMeta, runtime_primary: "hocker-one-unified",
        dedicated_fallback_used: false, cloudflare_free_only: true,
        request_trace_id: requestTraceId },
    }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }

  if (!baseUrl || !key) {
    return NextResponse.json(
      {
        ok: false,
        error: "NOVA no pudo completar la solicitud con las rutas disponibles.",
        meta: {
          ...injectedMeta,
          runtime_primary: "hocker-one-unified",
          dedicated_fallback_available: false,
          request_trace_id: requestTraceId,
        },
      },
      { status: 503, headers: { "Cache-Control": "no-store, max-age=0" } },
    );
  }

  const fallbackScope = {project_id:chatCtx.project_id,thread_id:requestThreadId,user_id:chatCtx.user.id};
  let fallbackBinding: AgiPrivateThreadBinding;
  try {
    fallbackBinding = await assertAgiPrivateThreadAccess({...fallbackScope, expected_binding:{session_id:primaryFallbackSessionId}});
  } catch {
    return NextResponse.json({ok:false,error:"No se pudo verificar el acceso a esta conversación.",
      meta:{runtime_primary:"hocker-one-unified",dedicated_fallback_used:false}},
      {status:503,headers:{"Cache-Control":"no-store"}});
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8_000);
  try {
    const res = await fetch(`${baseUrl}/api/v1/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
        "X-Hocker-Source": "hocker.one.compatibility-fallback",
      },
      body: JSON.stringify(guardedPayload),
      signal: controller.signal,
      cache: "no-store",
    });
    const responseJson = (await res.json().catch(() => ({}))) as NovaChatResponse;
    if (!res.ok || responseJson.ok !== true || typeof responseJson.reply !== "string" || !responseJson.reply.trim() ||
        (responseJson.thread_id && responseJson.thread_id !== requestThreadId) ||
        (responseJson.project_id && responseJson.project_id !== chatCtx.project_id)) {
      return NextResponse.json(
        {
          ok: false,
          error: "NOVA no pudo confirmar la respuesta. Consulta su estado antes de enviar otra solicitud; no se repetirá automáticamente.",
          retry_automatically: false,
          reconciliation_required: true,
          meta: {
            ...injectedMeta,
            runtime_primary: "hocker-one-unified",
            dedicated_fallback_used: true,
            dedicated_fallback_result: "unavailable",
            request_trace_id: requestTraceId,
          },
        },
        { status: 502, headers: { "Cache-Control": "no-store, max-age=0" } },
      );
    }

    let persistedFallback: Awaited<ReturnType<typeof persistDedicatedNovaFallbackTurn>>;
    try {
      await assertAgiPrivateThreadAccess({...fallbackScope, expected_binding:fallbackBinding});
      persistedFallback = await persistDedicatedNovaFallbackTurn({
        binding: fallbackBinding,
        thread_id: requestThreadId,
        project_id: chatCtx.project_id,
        user_id: chatCtx.user.id,
        user_message: parsed.data.message,
        assistant_message: responseJson.reply,
        request_trace_id: requestTraceId,
        provider: responseJson.provider ?? null,
        model: responseJson.model ?? null,
        meta: {
          dedicated_trace_id: responseJson.trace_id ?? null,
          imported_at: new Date().toISOString(),
        },
      });
    } catch (memoryError) {
      if (memoryError instanceof AgiPrivateSessionAccessError) throw memoryError;
      log.error("NOVA dedicated fallback memory import failed", {
        route: "/api/nova/chat",
        request_trace_id: requestTraceId,
      });
      return NextResponse.json(
        {
          ok: false,
          error: "NOVA obtuvo una respuesta, pero no pudo asegurar la continuidad de memoria. Consulta su estado antes de enviar otra solicitud; no se repetirá automáticamente.",
          retry_automatically: false,
          reconciliation_required: true,
          meta: {
            ...injectedMeta,
            runtime_primary: "hocker-one-unified",
            dedicated_fallback_used: true,
            dedicated_fallback_result: "memory_import_failed",
            request_trace_id: requestTraceId,
          },
        },
        { status: 503, headers: { "Cache-Control": "no-store, max-age=0" } },
      );
    }

    const sameSession = {session_id:fallbackBinding.session_id};
    await assertAgiPrivateThreadAccess({...fallbackScope, expected_binding:sameSession});
    const finalized = await finalizeRuntimeResponse(
      { ...responseJson, thread_id: requestThreadId },
      {
        runtime_primary: "hocker-one-unified",
        dedicated_fallback_used: true,
        dedicated_fallback_runtime: "nova-dedicated-compatibility",
        fallback_memory_imported: true,
        persisted: persistedFallback,
        request_trace_id: requestTraceId,
      },
      res.status,
    );
    await assertAgiPrivateThreadAccess({...fallbackScope, expected_binding:sameSession});
    return finalized;
  } catch (error) {
    if (error instanceof AgiPrivateSessionAccessError) {
      return NextResponse.json({ok:false,error:"No se pudo verificar el acceso a esta conversación.",
        retry_automatically:false,reconciliation_required:true,
        meta:{runtime_primary:"hocker-one-unified",dedicated_fallback_used:true,request_trace_id:requestTraceId}},
        {status:error.status,headers:{"Cache-Control":"no-store"}});
    }
    const isTimeout = error instanceof Error && error.name === "AbortError";
    log.error("NOVA compatibility fallback failure", {
      route: "/api/nova/chat",
      timeout: isTimeout,
      request_trace_id: requestTraceId,
    });
    return NextResponse.json(
      {
        ok: false,
        error: "NOVA no pudo confirmar la respuesta. Consulta su estado antes de enviar otra solicitud; no se repetirá automáticamente.",
        retry_automatically: false,
        reconciliation_required: true,
        meta: {
          ...injectedMeta,
          runtime_primary: "hocker-one-unified",
          dedicated_fallback_used: true,
          dedicated_fallback_result: isTimeout ? "timeout" : "unavailable",
          request_trace_id: requestTraceId,
        },
      },
      { status: 502, headers: { "Cache-Control": "no-store, max-age=0" } },
    );
  } finally {
    clearTimeout(timeoutId);
  }
}
