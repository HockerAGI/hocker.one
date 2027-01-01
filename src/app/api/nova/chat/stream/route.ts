import { AgiPrivateSessionAccessError, assertAgiPrivateThreadAccess, persistDedicatedNovaFallbackTurn } from "@/lib/agi-session-store";
import { randomUUID } from "node:crypto";
import { novaProtectedAvailability, NOVA_PROTECTED_UNAVAILABLE } from "@/lib/nova-environment";
import { z } from "zod";
import { getRuntimeToolCatalog } from "@/lib/agi-runtime-core";
import { buildNovaProductionGateContext, getAgiQueueLock } from "@/lib/agi-queue-lock";
import { requireProjectRole } from "@/app/api/_lib";
import { runToolEnabledUnifiedNovaChat, decideNovaChatRoutes, NovaPrimaryUnavailableBeforeInferenceError } from "@/lib/unified-nova-chat-runtime";
import { cloudflareZeroCreditMode } from "@/lib/cloudflare-zero-credit-policy";
import { isNovaChatDelegationConfirmation, isNovaChatInspectionConfirmation, isNovaChatInspectionRecoveryConfirmation, isNovaChatInfrastructureConfirmation, isNovaChatHealthConfirmation } from "@/lib/nova-chat-delegation-contract";
import { chatDelegationResponse } from "@/lib/nova-chat-delegation";
import { buildNovaCapabilitiesReply, buildNovaChatCapabilitiesContext, buildNovaUpstreamRuntimeContext, shouldAnswerCapabilitiesLocally } from "@/lib/hocker-tool-router";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

const StreamChatSchema = z.object({
  project_id: z.string().min(1).default(process.env.NEXT_PUBLIC_HOCKER_PROJECT_ID || "hocker-one"),
  thread_id: z.string().uuid().nullable().optional(),
  message: z.string().min(1),
  mode: z.enum(["auto", "fast", "pro"]).default("auto"),
  allow_actions: z.boolean().default(false),
  tools_requested: z.array(z.string()).default([]),
  context_data: z.record(z.string(), z.unknown()).optional(),
});

type NovaChatResponse = {
  ok?: boolean;
  reply?: string;
  project_id?: string;
  thread_id?: string;
  provider?: string;
  model?: string;
  error?: string;
  trace_id?: string | null;
  actions?: unknown[];
  meta?: Record<string, unknown>;
};

const encoder = new TextEncoder();

function sse(event: string, data: unknown): Uint8Array {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function getNovaBaseUrl(): string {
  return String(process.env.NOVA_AGI_URL ?? "").trim().replace(/\/$/, "");
}

function getNovaKey(): string {
  return String(process.env.NOVA_ORCHESTRATOR_KEY ?? "").trim();
}

function safeContext(
  body: z.infer<typeof StreamChatSchema>,
  productionGateContext: Record<string, unknown>,
  scope: {project_id:string; thread_id:string; user_id:string; user_email:string | null; trace_id:string},
) {
  const capabilitiesContract = buildNovaChatCapabilitiesContext(String(body.message ?? ""), scope.project_id);
  const upstreamRuntimeContext = buildNovaUpstreamRuntimeContext(capabilitiesContract, productionGateContext);
  const tools = getRuntimeToolCatalog().map((tool) => ({
    tool_key: tool.tool_key,
    name: tool.name,
    provider: tool.provider,
    status: tool.status,
    supports_read: tool.supports_read,
    supports_write: tool.supports_write,
    supports_realtime: tool.supports_realtime,
    execution_enabled: tool.execution_enabled,
  }));

  return {
    ...body,
    project_id: scope.project_id,
    thread_id: scope.thread_id,
    user_id: scope.user_id,
    user_email: scope.user_email,
    mode: "auto",
    allow_actions: false,
    tools_requested: [],
    context_data: {
      ...(body.context_data ?? {}),
      hocker_runtime: {
        mode: "agi_runtime_core_12_7c_1",
        realtime_requested: true,
        integrations: tools,
        rule: "No iniciar tareas nuevas con cola pendiente. No ejecutar acciones sensibles sin Owner Gate, pruebas, auditoría y autorización final.",
        ...upstreamRuntimeContext,
        request_trace_id: scope.trace_id,
      },
    },
  };
}

export async function POST(req: Request): Promise<Response> {
  const baseUrl = getNovaBaseUrl();
  const key = getNovaKey();

  const parsed = StreamChatSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return new Response(JSON.stringify({ ok: false, error: "Payload inválido para Hablar con NOVA.", issues: parsed.error.flatten() }), { status: 400 });
  }

  let chatCtx;
  try {
    chatCtx = await requireProjectRole(parsed.data.project_id, ["owner", "admin", "operator", "viewer"]);
  } catch (error) {
    return new Response(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : "No autorizado." }), {
      status: 401,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }

  if (!novaProtectedAvailability().available) return new Response(JSON.stringify({ ok: false, error: NOVA_PROTECTED_UNAVAILABLE }), { status: 503, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  if (isNovaChatDelegationConfirmation(parsed.data.message) || isNovaChatInspectionConfirmation(parsed.data.message) || isNovaChatInspectionRecoveryConfirmation(parsed.data.message) || isNovaChatInfrastructureConfirmation(parsed.data.message) || isNovaChatHealthConfirmation(parsed.data.message)) {
    const result = await chatDelegationResponse(req, {project_id:chatCtx.project_id,user_id:chatCtx.user.id,
      thread_id:parsed.data.thread_id,message:parsed.data.message,allow_actions:parsed.data.allow_actions,tools_requested:parsed.data.tools_requested});
    if (result.status !== 200) return Response.json(result.body,{status:result.status,headers:{"Cache-Control":"no-store"}});
    return new Response(new ReadableStream<Uint8Array>({start(controller) {
      controller.enqueue(sse("message",{ok:true,type:"final",content:result.body.reply,actions:[],meta:result.body.meta,transport:"free-chat-nova-hostia-delegation"}));
      controller.enqueue(sse("done",{ok:true})); controller.close();
    }}),{headers:{"Content-Type":"text/event-stream","Cache-Control":"no-store"}});
  }
  const requestThreadId = parsed.data.thread_id ?? randomUUID();
  const requestTraceId = randomUUID();
  const queueLock = await getAgiQueueLock(chatCtx.project_id);
  const productionGateContext = buildNovaProductionGateContext(queueLock);

  // API-03: Use the request's AbortSignal to detect client disconnect
  const clientSignal = req.signal;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const abort = new AbortController();
      const timeout = setTimeout(() => abort.abort(), 55_000);
      let dedicatedRequestStarted = false;
      let primaryOutcomeUncertain = false;
      let primaryResponseReceived = false;

      // Listen for client disconnect to abort upstream fetch
      const onClientDisconnect = () => {
        abort.abort();
      };
      clientSignal.addEventListener("abort", onClientDisconnect, { once: true });

      try {
        controller.enqueue(sse("meta", {
          ok: true,
          transport: "hocker.one.sse.production_gate",
          realtime_requested: true,
          ...productionGateContext,
        }));

        if (shouldAnswerCapabilitiesLocally(parsed.data.message)) {
          const capabilitiesContract = buildNovaChatCapabilitiesContext(parsed.data.message, parsed.data.project_id);
          controller.enqueue(sse("message", {
            ok: true,
            type: "final",
            content: buildNovaCapabilitiesReply(capabilitiesContract),
            actions: [],
            meta: { ...productionGateContext, capabilities_contract: capabilitiesContract },
            transport: "local_capabilities_contract",
          }));
          controller.enqueue(sse("done", { ok: true }));
          return;
        }

        let primaryFallbackSessionId: string;
        try {
          primaryOutcomeUncertain = true;
          const local = await runToolEnabledUnifiedNovaChat({
            project_id: chatCtx.project_id,
            thread_id: requestThreadId,
            message: parsed.data.message,
            user_id: chatCtx.user.id,
            user_email: chatCtx.user.email ?? null,
            context_data: parsed.data.context_data,
            allow_actions: false,
            tools_requested: parsed.data.tools_requested,
            oidc_token: req.headers.get("x-vercel-oidc-token"),
            trace_id: requestTraceId,
          });
          primaryResponseReceived = true;
          controller.enqueue(sse("message", {
            ok: true,
            type: "final",
            content: String(local.reply ?? ""),
            citations: Array.isArray(local.citations) ? local.citations : [],
            actions: [],
            meta: { ...(local.meta ?? {}), ...productionGateContext },
            transport: "hocker-one-unified-final-sse",
          }));
          controller.enqueue(sse("done", { ok: true }));
          return;
        } catch (error) {
          // Only the explicit pre-inference signal permits the dedicated
          // fallback. All other primary failures are potentially ambiguous.
          if (primaryResponseReceived || !(error instanceof NovaPrimaryUnavailableBeforeInferenceError)) throw error;
          primaryOutcomeUncertain = false;
          primaryFallbackSessionId = error.sessionId;
        }

        // The streaming endpoint must enforce the same strict financial policy
        // as /api/nova/chat: never fail open to a potentially paid provider.
        if (cloudflareZeroCreditMode() || decideNovaChatRoutes({ project_id: chatCtx.project_id, message: parsed.data.message, allow_actions: false, tools_requested: parsed.data.tools_requested }).freeOnlyChat) {
          controller.enqueue(sse("error", {
            ok: false,
            error: "NOVA Free-only inference was unavailable; no paid fallback executed.",
          }));
          controller.enqueue(sse("done", { ok: false }));
          return;
        }

        if (!baseUrl || !key) {
          controller.enqueue(sse("error", { ok: false, error: "NOVA no pudo completar la solicitud con las rutas disponibles." }));
          controller.enqueue(sse("done", { ok: false }));
          return;
        }

        // A remote SSE stream cannot be verified or linked to a canonical turn
        // before it emits arbitrary chunks. Do not forward that stream, or
        // replay a failed streaming POST as a second request. Use exactly one
        // trace-bound dedicated JSON response and deliver it as final SSE only
        // after the same private-session checks and canonical import as chat.
        const fallbackScope = {project_id:chatCtx.project_id, thread_id:requestThreadId, user_id:chatCtx.user.id};
        const fallbackBinding = await assertAgiPrivateThreadAccess({...fallbackScope, expected_binding:{session_id:primaryFallbackSessionId}});
        dedicatedRequestStarted = true;
        const upstream = await fetch(`${baseUrl}/api/v1/chat`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${key}`,
            "X-Hocker-Source": "hocker.one.realtime-production-gate-fallback",
          },
          body: JSON.stringify(safeContext(parsed.data, productionGateContext, {
            ...fallbackScope, user_email:chatCtx.user.email ?? null, trace_id:requestTraceId,
          })),
          signal: abort.signal,
          cache: "no-store",
        });

        const data = (await upstream.json().catch(() => ({}))) as NovaChatResponse;
        if (!upstream.ok || data.ok !== true || typeof data.reply !== "string" || !data.reply.trim() ||
            (data.thread_id && data.thread_id !== requestThreadId) ||
            (data.project_id && data.project_id !== chatCtx.project_id)) {
          controller.enqueue(sse("error", {
            ok:false,error:"No se pudo confirmar el resultado de la solicitud a NOVA.",
            retry_automatically: false, reconciliation_required: true,
          }));
          controller.enqueue(sse("done", {ok:false}));
          return;
        }
        if (clientSignal.aborted) return;
        await assertAgiPrivateThreadAccess({...fallbackScope, expected_binding:fallbackBinding});
        const persistedFallback = await persistDedicatedNovaFallbackTurn({
          ...fallbackScope,
          binding:fallbackBinding,
          user_message:parsed.data.message,
          assistant_message:data.reply,
          request_trace_id:requestTraceId,
          provider:data.provider ?? null,
          model:data.model ?? null,
          meta:{dedicated_trace_id:data.trace_id ?? null, imported_at:new Date().toISOString()},
        });
        await assertAgiPrivateThreadAccess({...fallbackScope, expected_binding:{session_id:fallbackBinding.session_id}});
        if (clientSignal.aborted) return;
        controller.enqueue(sse("message", {
          ok:true, type:"final", content:data.reply, actions:[],
          meta:{...productionGateContext, dedicated_fallback_used:true, fallback_memory_imported:true,
            persisted:persistedFallback, request_trace_id:requestTraceId},
          transport:"single_response",
        }));

        controller.enqueue(sse("done", { ok: true }));
      } catch (error) {
        const isTimeout = error instanceof Error && error.name === "AbortError";
        const isClientDisconnect = clientSignal.aborted;
        if (isClientDisconnect) {
          // Client left, no need to send error events
          return;
        }
        controller.enqueue(sse("error", { ok: false, error: error instanceof AgiPrivateSessionAccessError
          ? "No se pudo verificar el acceso a esta conversación."
          : dedicatedRequestStarted || primaryOutcomeUncertain ? "No se pudo confirmar el resultado de la solicitud a NOVA."
          : isTimeout ? "Timeout: NOVA excedió 55s." : "Fallo realtime con NOVA.",
          ...(dedicatedRequestStarted || primaryOutcomeUncertain ? {retry_automatically: false, reconciliation_required: true} : {}),
        }));
        controller.enqueue(sse("done", { ok: false }));
      } finally {
        clearTimeout(timeout);
        clientSignal.removeEventListener("abort", onClientDisconnect);
        try { controller.close(); } catch { /* already closed */ }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
