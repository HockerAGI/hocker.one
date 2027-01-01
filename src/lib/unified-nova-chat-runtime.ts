import { randomUUID } from "node:crypto";
import { NOVA_PROFILE, novaConversationStyle } from "@/lib/novaPersona";
import { getVerifiedAgiRuntimeSummary } from "@/lib/verified-agi-runtime";
import { HOCKER_AGI_CANON_VERSION } from "@/lib/hocker-agi-canon";
import {
  buildCanonicalProfilePrompt,
  requireCanonicalAgi,
  routeChatProfile,
} from "@/lib/hocker-agi-operational";
import { buildAgiInferenceContext } from "@/lib/agi-context-builder";
import { completeAgi, configuredAgiRoutes } from "@/lib/agi-model-router";
import { CF_MAX_INPUT_CHARS, fitFreeNovaMessages, novaChatFreeOnlyRequest, novaProjectOverviewRequest, novaPrivatePreferenceRecallRequest, novaPrivatePriorPreferenceRecallRequest } from "@/lib/cloudflare-zero-credit-policy";
import { privatePreferenceKind, privatePreferenceReply } from "@/lib/nova-private-continuity";
import {
  buildAgiMcpPromptBlock,
  buildAgiMcpResultBlock,
  buildAgiNativeMcpTools,
  collectAgiMcpDeferredActions,
  createRootDelegationBudget,
  executeAgiMcpToolCalls,
  parseAgiMcpEnvelope,
  toLegacyAgiMcpToolCalls,
  type AgiMcpToolResult,
} from "@/lib/agi-mcp-runtime";
import {
  appendAgiMessage,
  assertAgiPrivateSessionAccess,
  checkpointNovaPrivatePreference,
  ensureAgiSession,
  loadAgiConversationContext,
  readPriorNovaPrivatePreference,
  syncAgiTurnToLegacyNova,
} from "@/lib/agi-session-store";
import { extractLearningCandidate } from "@/lib/agi-learning-extractor";
import { createAdminSupabase } from "@/lib/supabase-admin";
import {
  inspectNovaDelegationReadiness,
  persistVerifiedNovaDelegationParent,
} from "@/lib/nova-agi-delegation-gate";
import type { AgiCompletionResult, AgiModelMessage, AgiToolCall, AgiToolResult } from "@/lib/agi-model-providers/types";

type JsonRecord = Record<string, unknown>;

type UsageRecord = {
  project_id: string;
  thread_id: string;
  completion: AgiCompletionResult;
  trace_id: string;
  phase: string;
  session_id: string;
};

function db() {
  return createAdminSupabase();
}

function safeText(value: unknown, max = 20_000): string {
  const text = String(value ?? "").replace(/\u0000/g, "").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

async function recordIntermediateUsage(input: UsageRecord): Promise<void> {
  const { error } = await db().from("llm_usage").insert({
    project_id: input.project_id,
    thread_id: input.thread_id,
    provider: input.completion.provider,
    model: input.completion.model,
    tokens_in: input.completion.usage.tokens_in,
    tokens_out: input.completion.usage.tokens_out,
    meta: {
      trace_id: input.trace_id,
      phase: input.phase,
      agi_session_id: input.session_id,
      route: input.completion.route,
      route_attempts: input.completion.attempts,
      runtime: "hocker-one-unified",
    },
  });
  if (error) throw new Error(`AGI_INTERMEDIATE_USAGE_PERSIST_FAILED: ${error.message}`);
}

function combinedAttempts(...completions: AgiCompletionResult[]): JsonRecord[] {
  return completions.flatMap((completion, completionIndex) =>
    completion.attempts.map((attempt) => ({
      ...attempt,
      completion_index: completionIndex,
    })),
  );
}

const MAX_MCP_FOLLOW_UPS = 2;
const INITIAL_MCP_TIMEOUT_MS = 28_000;
const FOLLOW_UP_MCP_TIMEOUT_MS = 12_000;

function mcpSummary(results: AgiMcpToolResult[]) {
  return {
    parsed: results.length,
    executed: results.filter((item) => item.executed).length,
    deferred: results.filter((item) => item.needs_approval && !item.executed).length,
    failed: results.filter((item) => !item.executed && !item.needs_approval).length,
  };
}

function publicReplyFromToolEnvelope(input: {
  raw_text: string;
  reply: string;
  tool_call_count: number;
  phase: "initial" | "post-tool";
}): string {
  const reply = safeText(input.reply);
  if (reply) return reply;
  if (input.tool_call_count > 0) {
    return input.phase === "post-tool"
      ? "La consulta adicional requiere otra operación de herramienta. No ejecuté una segunda ronda automáticamente; puedo continuar con la evidencia ya obtenida o preparar la siguiente acción para revisión."
      : "";
  }
  return safeText(input.raw_text);
}

/**
 * One authoritative routing decision used by execution and both API fallback
 * guards. Never infer "free-only" from a smaller subset of these conditions.
 */
export function decideNovaChatRoutes(input: {
  project_id: string;
  message: string;
  allow_actions?: boolean;
  tools_requested?: string[];
}): { webSearchRequired: boolean; engineeringTask: boolean; freeOnlyChat: boolean } {
  const specialistId = routeChatProfile(input.message);
  const engineeringTask = /\b(app|aplicaci[oó]n|plataforma|proyecto|sitio|web|portal|sistema|repo|repositorio|c[oó]digo|codigo|bug|error|issue|fix|corrige|corregir|modifica|modificar|actualiza|actualizar|refactor|integra|integrar|implementa|implementar|github|branch|rama|pull request|commit)\b/i.test(input.message);
  // Repository lifecycle requests must use the tool-capable engineering route.
  // "SHA actual" and "auditoría" describe local GitHub verification, not
  // external web research. Otherwise the model router excludes AI Gateway
  // and can fail before NOVA proposes any Owner Gate actions.
  const internalGitHubWorkflow = /\b(github|repo|repositorio|branch|rama|pull request|commit|owner gate)\b/i.test(input.message)
    && /\b(prepara|preparar|ejecuta|ejecutar|crea|crear|corrige|corregir|modifica|modificar|actualiza|actualizar|verifica|verificar|comprueba|certifica|certificación|certificacion)\b/i.test(input.message);
  // Explicit research still requires native web-search support, including
  // when the investigation concerns GitHub. Ambiguous freshness does not.
  const explicitResearch = /\b(investiga|investigación|investigacion|compara|benchmark|fuentes|citas|latest|research)\b/i.test(input.message);
  const contextualFreshness = /\b(actual|reciente|hoy|auditoría|auditoria)\b/i.test(input.message);
  const webSearchRequired = input.message.trim().length > 0 && (
    specialistId === "curvewind"
    || explicitResearch
    || (contextualFreshness && !internalGitHubWorkflow)
  );
  const freeOnlyChat = !engineeringTask && !webSearchRequired && specialistId !== "curvewind" &&
    novaChatFreeOnlyRequest({
      project_id: input.project_id, message: input.message,
      allow_actions: input.allow_actions,
      tools_requested: Boolean(input.tools_requested?.length),
    });
  return { webSearchRequired, engineeringTask, freeOnlyChat };
}

// The only compatibility-fallback signal: the canonical user anchor exists,
// but no provider or model tool call can have started. Other failures are
// potentially ambiguous and must be reconciled rather than replayed.
export class NovaPrimaryUnavailableBeforeInferenceError extends Error {
  readonly sessionId: string;

  constructor(sessionId: string) {
    super("AGI_INFERENCE_NOT_CONFIGURED");
    this.name = "NovaPrimaryUnavailableBeforeInferenceError";
    this.sessionId = sessionId;
  }
}

export async function runToolEnabledUnifiedNovaChat(params: {
  project_id: string;
  thread_id?: string | null;
  message: string;
  user_id: string;
  user_email?: string | null;
  context_data?: JsonRecord;
  allow_actions?: boolean;
  tools_requested?: string[];
  oidc_token?: string | null;
  trace_id?: string | null;
}): Promise<JsonRecord> {
  if (!params.user_id) throw new Error("NOVA_CHAT_AUTH_REQUIRED");
  if (!safeText(params.message)) throw new Error("NOVA_CHAT_MESSAGE_REQUIRED");

  const threadId = params.thread_id || randomUUID();
  const traceId = params.trace_id || randomUUID();
  const selectedProfileId = routeChatProfile(params.message);
  const specialist = requireCanonicalAgi(selectedProfileId);
  const nova = requireCanonicalAgi("nova");

  // Persist the user turn before any provider call. This is the crash/retry recovery anchor.
  const session = await ensureAgiSession({
    thread_id: threadId,
    project_id: params.project_id,
    user_id: params.user_id,
    agi_id: "nova",
    title: params.message.slice(0, 120),
    channel: "hocker-one",
    surface: "nova-chat",
  });

  const privateScope = {session_id:session.session_id, project_id:params.project_id, agi_id:"nova", user_id:params.user_id};
  await assertAgiPrivateSessionAccess(privateScope);
  const userMessage = await appendAgiMessage({
    session_id: session.session_id,
    project_id: params.project_id,
    agi_id: "nova",
    message_key: `${traceId}:user`,
    role: "user",
    content: params.message,
    trace_id: traceId,
    meta: {
      user_email: params.user_email ?? null,
      internal_specialist_agi: specialist.id,
      runtime: "hocker-one-unified",
      canon_version: HOCKER_AGI_CANON_VERSION,
    },
  });

  const { webSearchRequired, engineeringTask, freeOnlyChat } = decideNovaChatRoutes(params);
  // Exact preference questions use the same owner-scoped source resolver as context assembly.
  // No model completion, token usage row, tool execution or shared learning is fabricated.
  const recallKind = freeOnlyChat ? novaPrivatePreferenceRecallRequest(params.message) : null;
  const priorRecallKind = freeOnlyChat ? novaPrivatePriorPreferenceRecallRequest(params.message) : null;
  if (recallKind || priorRecallKind) {
    const prior = priorRecallKind ? await readPriorNovaPrivatePreference({session_id: session.session_id,
      project_id: params.project_id, user_id: params.user_id, kind: priorRecallKind}) : null;
    let answer: {reply: string; sourceId: string | null};
    if (prior) {
      answer = prior;
    } else if (recallKind) {
      const conversation = await loadAgiConversationContext({session_id: session.session_id, project_id: params.project_id, agi_id: "nova", user_id: params.user_id, limit: 1});
      answer = privatePreferenceReply(conversation.private_preference_context, recallKind);
    } else {
      throw new Error("NOVA_PRIVATE_RECALL_INVALID");
    }
    const evidence = answer.sourceId ? ["message:" + answer.sourceId] : [];
    const readMeta = {route: prior ? "local-private-prior-preference-read" : "local-private-preference-read", runtime: "hocker-one-unified",
      ...(prior ? {private_preference_scope: "explicit_request_only", private_preference_source_session_id: prior.sourceSessionId, private_preference_result: prior.status} : {}),
      scoped_cloudflare_free_only: true, model_requests: 0, verified_execution: false,
      private_preference_source_id: answer.sourceId, context_evidence_refs: evidence,
      owner_gate_only: true};
    await assertAgiPrivateSessionAccess(privateScope);
    const localAssistant = await appendAgiMessage({session_id: session.session_id, project_id: params.project_id,
      agi_id: "nova", message_key: traceId + ":assistant", role: "assistant", content: answer.reply,
      trace_id: traceId, meta: readMeta});
    let legacySync: unknown;
    try {
      legacySync = await syncAgiTurnToLegacyNova({session_id: session.session_id, user_message_id: userMessage.id, assistant_message_id: localAssistant.id});
    } catch { legacySync = {state: "pending_reconcile", canonical_persistence_intact: true}; }
    await assertAgiPrivateSessionAccess(privateScope);
    return {ok: true, project_id: params.project_id, thread_id: threadId, session_id: session.session_id,
      reply: answer.reply, intent: "general", agi_id: "nova", actions: [], trace_id: traceId,
      provider: null, model: null, citations: [],
      meta: {...readMeta, provider_independent: true,
        persisted: {session_id: session.session_id, user_message_id: userMessage.id, assistant_message_id: localAssistant.id, legacy_sync: legacySync},
        mcp: {parsed: 0, executed: 0, deferred: 0, failed: 0, deferred_actions: [], tool_names: []},
        controls: {allow_write: false, requested_actions: false, enqueued_actions: [], action_policy: "owner_gate_only"}}};
  }
  const routes = configuredAgiRoutes(params.oidc_token, { free_only: freeOnlyChat });
  if (!routes.length) throw new NovaPrimaryUnavailableBeforeInferenceError(session.session_id);

  // Free-only chat neither exposes nor executes external tools.
  const nativeMcpTools = freeOnlyChat ? [] : await buildAgiNativeMcpTools(params.message, Boolean(params.allow_actions));

  // This is an authorized project-scoped read, not a model tool call.
  // Never use caller-supplied context as proof of live status.
  const overviewRequested = freeOnlyChat && novaProjectOverviewRequest(params.message);
  let overviewEvidence = "";
  if (overviewRequested) {
    const summary = await getVerifiedAgiRuntimeSummary(params.project_id, { allowProtectedReads: true });
    const verified = summary.count_verified;
    const facts = {
      checked_at: summary.checked_at,
      agents_registered: verified.agents ? summary.counts.agents : null,
      tasks_historical: verified.tasks ? summary.counts.tasks : null,
      runs_historical: verified.runs ? summary.counts.runs : null,
      actions_historical: verified.actions ? summary.counts.actions : null,
      database_read_verified: summary.service_status.supabase.status === "online",
      dedicated_runtime_status: summary.service_status.nova.status,
    };
    overviewEvidence = "Lectura real del proyecto Hocker One (no de todas las apps): " + JSON.stringify(facts) +
      ". Resume los datos disponibles con lenguaje natural. null significa no verificado. Los conteos históricos no prueban agentes activos ni tareas pendientes. No declares salud global, memoria activa, facturación ni lanzamiento certificado. No preguntes por subáreas antes de ofrecer este resumen.";
  }

  // Reserve persona, specialist, current request and overview before building context.
  const freeSystemBudget = Math.min(4300, CF_MAX_INPUT_CHARS - NOVA_PROFILE.systemPrompt.length -
    (specialist.id !== nova.id ? buildCanonicalProfilePrompt(specialist).length : 0) -
    overviewEvidence.length - params.message.trim().length - 1200);
  const [context, mcpPrompt] = await Promise.all([
    buildAgiInferenceContext({
      agi_id: "nova",
      project_id: params.project_id,
      session_id: session.session_id,
      user_id: params.user_id,
      operational_context: params.context_data ?? {},
      context_budget: freeOnlyChat ? 8000 : undefined,
      strict_system_budget: freeOnlyChat ? freeSystemBudget : undefined,
    }),
    freeOnlyChat ? Promise.resolve("") : buildAgiMcpPromptBlock(Boolean(params.allow_actions)),
  ]);

  const system = [
    context.system,
    `Identidad pública: NOVA (${nova.id}).`,
    `Perfil especializado interno seleccionado: ${specialist.name} (${specialist.id}).`,
    specialist.id !== nova.id ? buildCanonicalProfilePrompt(specialist) : "",
    "La identidad pública siempre es NOVA. El perfil especializado sólo orienta el análisis interno.",
    "No menciones proveedores, modelos, créditos, cuotas, balance, fallback ni infraestructura interna en la respuesta pública.",
    "Las acciones externas nunca se ejecutan desde inferencia; toda mutación requiere Hocker One Owner Gate.",
    NOVA_PROFILE.systemPrompt,
    novaConversationStyle(context.messages),
    overviewEvidence,
    mcpPrompt,
  ].filter(Boolean).join("\n\n");

  const assembledMessages: AgiModelMessage[] = [{ role: "system", content: system }, ...context.messages];
  if (freeOnlyChat && (context.messages.at(-1)?.role !== "user" || context.messages.at(-1)?.content !== params.message.trim().replace(/\u0000/g, ""))) {
    throw new Error("NOVA_CHAT_CONTEXT_CHANGED");
  }
  const baseMessages: AgiModelMessage[] = freeOnlyChat ? fitFreeNovaMessages(assembledMessages) : assembledMessages;

  const assertContextStillEligible = () => assertAgiPrivateSessionAccess({...privateScope,expected_revision:context.session_revision});
  await assertContextStillEligible();
  const first = await completeAgi({
    messages: baseMessages,
    timeout_ms: engineeringTask ? INITIAL_MCP_TIMEOUT_MS : 40_000,
    oidc_token: params.oidc_token,
    tools: nativeMcpTools,
    free_only: freeOnlyChat,
    web_search: webSearchRequired,
    web_max_uses: webSearchRequired ? 8 : undefined,
  });

  const maxFollowUps = engineeringTask ? MAX_MCP_FOLLOW_UPS : 1;
  let currentCompletion = first;
  let currentEnvelope = freeOnlyChat ? { reply: first.text, tool_calls: [] } : parseAgiMcpEnvelope(first.text);
  let currentNativeCalls = freeOnlyChat ? [] : (first.tool_calls ?? []);
  let finalCompletion = first;
  let finalReply = publicReplyFromToolEnvelope({
    raw_text: first.text,
    reply: first.tool_calls.length ? first.text : currentEnvelope.reply,
    tool_call_count: currentNativeCalls.length || currentEnvelope.tool_calls.length,
    phase: "initial",
  });
  const allToolResults: AgiMcpToolResult[] = [];
  let verifiedNovaParentRunId: string | null = null;
  const delegationBudget = createRootDelegationBudget(params.project_id);

  for (let followUp = 0; followUp <= maxFollowUps; followUp += 1) {
    await assertContextStillEligible();
    const resolvedCalls = freeOnlyChat ? [] : currentNativeCalls.length > 0
      ? toLegacyAgiMcpToolCalls(currentNativeCalls)
      : currentEnvelope.tool_calls;

    const delegationRequested = resolvedCalls.some((call) =>
      call.provider === "agi" && call.tool === "delegate");
    let delegationBlockReason: string | null = null;
    if (delegationRequested && !verifiedNovaParentRunId && params.allow_actions) {
      // Only a real provider completion can be the parent of specialist work.
      // Fail closed BEFORE any root run insert if the existing worker has not
      // demonstrated recent real execution or dispatch is not approved.
      const readiness = await inspectNovaDelegationReadiness(params.project_id, params.oidc_token);
      if (!readiness.ready) {
        delegationBlockReason = readiness.reason;
      } else {
        try {
          verifiedNovaParentRunId = await persistVerifiedNovaDelegationParent({
            project_id: params.project_id,
            trace_id: traceId,
            session_id: session.session_id,
            user_message_id: userMessage.id,
            completion: first,
          });
        } catch {
          delegationBlockReason = "AGI_DELEGATION_PARENT_PROVENANCE_PERSIST_FAILED";
        }
      }
    }
    await assertContextStillEligible();
    const roundResults = resolvedCalls.length
      ? await executeAgiMcpToolCalls(resolvedCalls, {
          project_id: params.project_id,
          allow_actions: Boolean(params.allow_actions),
          parent_run_id: verifiedNovaParentRunId,
          delegation_budget: delegationBudget,
          source_agi_id: "nova",
          created_by: params.user_id,
          oidc_token: params.oidc_token,
          delegation_block_reason: delegationBlockReason,
        })
      : [];

    allToolResults.push(...roundResults);
    finalReply = publicReplyFromToolEnvelope({
      raw_text: currentCompletion.text,
      reply: currentCompletion.tool_calls?.length ? currentCompletion.text : currentEnvelope.reply,
      tool_call_count: resolvedCalls.length,
      phase: followUp === 0 ? "initial" : "post-tool",
    });

    const executedReads = roundResults.some((item) => item.executed);
    const hasMoreRounds = executedReads && resolvedCalls.length > 0 && followUp < maxFollowUps;
    if (!hasMoreRounds) break;

    await recordIntermediateUsage({
      project_id: params.project_id,
      thread_id: threadId,
      completion: currentCompletion,
      trace_id: traceId,
      phase: "mcp-planning-" + String(followUp + 1),
      session_id: session.session_id,
    });

    const nativeToolResults: AgiToolResult[] = roundResults.map((item) => {
      const native = currentNativeCalls.find((call) => call.id === item.id);
      return {
        id: item.id,
        name: native?.name ?? item.name.replace(".", "__"),
        qualified_name: item.name,
        result: item.result,
        ok: item.executed,
      };
    });

    const followUpMessages: AgiModelMessage[] = [
      ...baseMessages,
      {
        role: "assistant",
        content: currentCompletion.text || currentEnvelope.reply || "Voy a consultar las herramientas disponibles.",
      },
      { role: "user", content: buildAgiMcpResultBlock(roundResults) },
    ];

    await assertContextStillEligible();
    finalCompletion = await completeAgi({
      messages: followUpMessages,
      timeout_ms: FOLLOW_UP_MCP_TIMEOUT_MS,
      oidc_token: params.oidc_token,
      tools: nativeMcpTools,
    free_only: freeOnlyChat,
      tool_calls: currentNativeCalls,
      tool_results: nativeToolResults,
      web_search: webSearchRequired,
      web_max_uses: webSearchRequired ? 8 : undefined,
    });

    currentCompletion = finalCompletion;
    currentEnvelope = parseAgiMcpEnvelope(finalCompletion.text);
    currentNativeCalls = finalCompletion.tool_calls ?? [];
  }

  const toolResults = allToolResults;
  if (!finalReply) {
    const githubCommitReadFailed = toolResults.some((item) =>
      item.name === "github.list_commits" && !item.executed);
    finalReply = toolResults.some((item) => item.needs_approval)
      ? "Preparé la solicitud para revisión mediante Owner Gate. No ejecuté ninguna acción."
      : githubCommitReadFailed
        ? "GitHub MCP no completó la consulta de commits. No obtuve un SHA verificable y no modifiqué ningún repositorio."
        : "No pude generar una respuesta verificable con la evidencia disponible.";
  }

  const deferredActions = collectAgiMcpDeferredActions(toolResults);
  await assertContextStillEligible();
  const assistantMessage = await appendAgiMessage({
    session_id: session.session_id,
    project_id: params.project_id,
    agi_id: "nova",
    message_key: `${traceId}:assistant`,
    role: "assistant",
    content: finalReply,
    trace_id: traceId,
    provider: finalCompletion.provider,
    model: finalCompletion.model,
    tokens_in: finalCompletion.usage.tokens_in,
    tokens_out: finalCompletion.usage.tokens_out,
    meta: {
      route: finalCompletion.route,
      scoped_cloudflare_free_only: freeOnlyChat,
      project_overview_read: overviewRequested,
      context_window: {messages_sent: baseMessages.length, input_chars: baseMessages.reduce((n, m) => n + m.content.length, 0)},
      route_attempts: combinedAttempts(first, ...(finalCompletion === first ? [] : [finalCompletion])),
      internal_specialist_agi: specialist.id,
      runtime: "hocker-one-unified",
      canon_version: HOCKER_AGI_CANON_VERSION,
      verified_execution: true,
      owner_gate_only: true,
      mcp: mcpSummary(toolResults),
      web: {
        enabled: webSearchRequired,
        citations: finalCompletion.web_citations,
        provider: finalCompletion.web_citations.length > 0 ? finalCompletion.web_citations[0]?.provider ?? null : null,
      },
    },
  });

  // The unified store is canonical. Legacy NOVA sync is compatibility-only and must never
  // invalidate a conversation that is already durably persisted in agi_sessions/agi_messages.
  let legacySync: unknown;
  try {
    legacySync = await syncAgiTurnToLegacyNova({
      session_id: session.session_id,
      user_message_id: userMessage.id,
      assistant_message_id: assistantMessage.id,
    });
  } catch {
    legacySync = {
      state: "pending_reconcile",
      canonical_persistence_intact: true,
    };
  }

  let privatePreferenceSaved = false;
  if (freeOnlyChat && privatePreferenceKind(params.message)) {
    try {
      privatePreferenceSaved = await checkpointNovaPrivatePreference({session_id: session.session_id,
        project_id: params.project_id, user_id: params.user_id, user_message_id: userMessage.id});
    } catch { /* Chat already persisted. Do not claim the checkpoint succeeded. */ }
  }

  try {
    if (!privatePreferenceKind(params.message)) await extractLearningCandidate({
      project_id: params.project_id,
      session_id: session.session_id,
      assistant_message_id: assistantMessage.id,
      agi_id: "nova",
      user_message: params.message,
      assistant_message: finalReply,
      trace_id: traceId,
    });
  } catch {
    // Learning extraction must never roll back a persisted conversation.
  }

  await assertAgiPrivateSessionAccess(privateScope);
  return {
    ok: true,
    project_id: params.project_id,
    thread_id: threadId,
    session_id: session.session_id,
    reply: finalReply,
    intent: "general",
    agi_id: "nova",
    actions: [],
    trace_id: traceId,
    provider: finalCompletion.provider,
    model: finalCompletion.model,
    citations: finalCompletion.web_citations,
    meta: {
      runtime: "hocker-one-unified",
      provider_independent: true,
      web_search: {
        enabled: webSearchRequired,
        citations_count: finalCompletion.web_citations.length,
      },
      configured_routes: routes,
      internal_specialist_agi: specialist.id,
      route: finalCompletion.route,
      route_attempts: combinedAttempts(first, ...(finalCompletion === first ? [] : [finalCompletion])),
      context_evidence_refs: context.evidence_refs,
      private_preference_saved: privatePreferenceSaved,
      persisted: {
        session_id: session.session_id,
        user_message_id: userMessage.id,
        assistant_message_id: assistantMessage.id,
        legacy_sync: legacySync,
      },
      mcp: {
        ...mcpSummary(toolResults),
        deferred_actions: deferredActions,
        tool_names: toolResults.map((item) => item.name),
      },
      controls: {
        allow_write: false,
        requested_actions: Boolean(params.allow_actions),
        enqueued_actions: [],
        action_policy: "owner_gate_only",
      },
    },
  };
}
