import { createHash, randomUUID } from "node:crypto";
import {
  MCP_PROVIDER_IDS,
  assertMcpReadToolPolicy,
  isKnownMcpProviderId,
  isReadOnlyMcpTool,
  type McpProviderId,
} from "@/lib/mcp/mcp-policy";
import { getMcpRegistry } from "@/lib/mcp/mcp-registry";
import { hasGitHubRuntimeToken } from "@/lib/github-runtime-executor";
import { NOVA_GITHUB_PROPOSAL_TOOL, parseNovaGithubCodeProposal, serializeNovaGithubProposalArgs } from "@/lib/nova-github-proposal";
import { normalizeGitHubListCommitsArguments } from "@/lib/mcp/mcp-github-read-arguments";
import { resolveCanonicalAgiId } from "@/lib/hocker-agi-operational";
import { createServerlessAgiTask } from "@/lib/serverless-agi-runtime";
import {
  inspectNovaDelegationReadiness,
  novaDelegationDispatchConfigured,
} from "@/lib/nova-agi-delegation-gate";
import type { AgiNativeTool, AgiToolCall, AgiToolResult } from "@/lib/agi-model-providers/types";
import { getHockerCapabilitiesContract } from "@/lib/hocker-capabilities-contract";

type JsonRecord = Record<string, unknown>;

type NativeToolOwnership = { owner_agi: string | null; support_agis: string[]; capability_keys: string[] };

function ownershipForProvider(providerId: string): NativeToolOwnership {
  const capabilities = getHockerCapabilitiesContract().capabilities.filter((capability) =>
    capability.tool_keys.some((toolKey) => toolKey === providerId),
  );
  return {
    owner_agi: capabilities[0]?.owner_agi ?? null,
    support_agis: [...new Set(capabilities.flatMap((capability) => capability.support_agis))].slice(0, 12),
    capability_keys: capabilities.map((capability) => capability.key).slice(0, 12),
  };
}

export type AgiMcpToolCall = {
  id: string;
  provider: McpProviderId;
  tool: string;
  qualified_name: string;
  args: JsonRecord;
};

export type AgiMcpToolResult = {
  id: string;
  name: string;
  executed: boolean;
  needs_approval: boolean;
  result: {
    ok: boolean;
    data?: unknown;
    error?: string;
  };
};

export type AgiMcpEnvelope = {
  reply: string;
  tool_calls: AgiMcpToolCall[];
};

const MAX_TOOL_CALLS = 8;
const MAX_TOOL_ARGS_BYTES = 16 * 1024;
const MAX_TOOL_RESULT_BYTES = 24 * 1024;
const MAX_DELEGATION_FANOUT = 8;
const ROOT_DELEGATION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
type RootDelegationScope = { project_id: string; parent_run_id: string; source_agi_id?: string | null };
type RootDelegationBudget = {
  check: (scope: RootDelegationScope) => string | null;
  reserve: (scope: RootDelegationScope) => number;
};

/** Request-local budget shared across every model follow-up round. Only a
 * verified NOVA chat root may dispatch; request/model counters are not trusted.
 * This intentionally does not claim cross-process atomic DB accounting. */
export function createRootDelegationBudget(projectId: string): RootDelegationBudget {
  let parentId: string | null = null;
  let attempts = 0;
  const check = (scope: RootDelegationScope): string | null => {
    if (!projectId || scope.project_id !== projectId || scope.source_agi_id !== "nova" ||
        !ROOT_DELEGATION_UUID.test(scope.parent_run_id) ||
        (parentId !== null && parentId !== scope.parent_run_id)) return "AGI_DELEGATION_BUDGET_SCOPE_INVALID";
    return attempts >= MAX_DELEGATION_FANOUT ? "AGI_DELEGATION_LIMIT_REACHED" : null;
  };
  return Object.freeze({
    check,
    reserve: (scope: RootDelegationScope) => {
      const error = check(scope);
      if (error) throw new Error(error);
      parentId = scope.parent_run_id;
      // Count attempts before writes, including an uncertain write or replay.
      return ++attempts;
    },
  });
}

const SAFE_TOOL = /^[a-z0-9_.:-]+$/i;
const SAFE_NATIVE_TOOL = /^[a-zA-Z0-9_-]{1,64}$/;
const SENSITIVE_KEY = /(authorization|cookie|password|passwd|secret|token|api[_-]?key|private[_-]?key)/i;
const PROVIDERS = new Set<string>(MCP_PROVIDER_IDS);

const SENSITIVE_TEXT_PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[redacted-private-key]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi, "Bearer [redacted]"],
  [/\bsk-(?:proj-)?[A-Za-z0-9_-]{12,}\b/g, "[redacted-openai-key]"],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "[redacted-github-token]"],
  [/\bAIza[0-9A-Za-z_-]{20,}\b/g, "[redacted-google-key]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[redacted-aws-key]"],
  [/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{12,}\b/g, "[redacted-stripe-key]"],
  [/\bwhsec_[A-Za-z0-9_-]{12,}\b/g, "[redacted-webhook-secret]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[redacted-jwt]"],
];

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};
}

function hasSensitiveKey(value: unknown, depth = 0): boolean {
  if (depth > 8) return true;
  if (Array.isArray(value)) return value.some((item) => hasSensitiveKey(item, depth + 1));
  if (!value || typeof value !== "object") return false;
  return Object.entries(value as JsonRecord).some(
    ([key, child]) => SENSITIVE_KEY.test(key) || hasSensitiveKey(child, depth + 1),
  );
}

function sanitizeTextValue(value: string): string {
  let text = value;
  for (const [pattern, replacement] of SENSITIVE_TEXT_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  text = text.replace(
    /((?:api[_-]?key|secret|token|password|passwd|authorization)\s*[:=]\s*["']?)[^\s"',;}{]{8,}/gi,
    "$1[redacted]",
  );
  return text.length > 12_000 ? `${text.slice(0, 11_999)}…` : text;
}

function sanitizeResult(value: unknown, qualifiedName: string, depth = 0): unknown {
  if (depth > 8) return "[truncated]";
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => sanitizeResult(item, qualifiedName, depth + 1));
  if (!value || typeof value !== "object") {
    if (typeof value === "string") return sanitizeTextValue(value);
    return value;
  }

  const output: JsonRecord = {};
  for (const [key, child] of Object.entries(value as JsonRecord)) {
    if (SENSITIVE_KEY.test(key)) {
      output[key] = "[redacted]";
      continue;
    }
    if (/^vercel\.(env\.list|list_env|list_environment_variables)$/i.test(qualifiedName) && key.toLowerCase() === "value") {
      output[key] = "[redacted]";
      continue;
    }
    output[key] = sanitizeResult(child, qualifiedName, depth + 1);
  }
  return output;
}

function normalizeToolCall(raw: unknown): AgiMcpToolCall | null {
  const item = asRecord(raw);
  const qualified = String(item.name ?? item.tool ?? item.function ?? "").trim();
  if (!qualified || qualified.length > 180 || !SAFE_TOOL.test(qualified)) return null;
  const separator = qualified.indexOf(".");
  if (separator < 1) return null;

  const provider = qualified.slice(0, separator).toLowerCase();
  const tool = qualified.slice(separator + 1);
  if (!isKnownMcpProviderId(provider) || !tool || !SAFE_TOOL.test(tool)) return null;

  const rawArgs = item.args ?? item.arguments ?? item.input ?? {};
  const args = asRecord(rawArgs);
  if (Buffer.byteLength(JSON.stringify(args), "utf8") > MAX_TOOL_ARGS_BYTES) return null;
  if (hasSensitiveKey(args)) return null;

  return {
    id: String(item.id ?? `tc_${randomUUID()}`).slice(0, 160),
    provider: provider as McpProviderId,
    tool,
    qualified_name: `${provider}.${tool}`,
    args,
  };
}

export function parseAgiMcpEnvelope(text: string): AgiMcpEnvelope {
  const clean = String(text ?? "").trim();
  if (!clean) return { reply: "", tool_calls: [] };

  const calls: AgiMcpToolCall[] = [];
  const push = (raw: unknown) => {
    if (calls.length >= MAX_TOOL_CALLS) return;
    const normalized = normalizeToolCall(raw);
    if (normalized) calls.push(normalized);
  };

  try {
    const parsed = JSON.parse(clean) as JsonRecord;
    if (Array.isArray(parsed.tool_calls)) parsed.tool_calls.forEach(push);
    return {
      reply: String(parsed.reply ?? parsed.message ?? "").trim() || (calls.length ? "" : clean),
      tool_calls: calls,
    };
  } catch {
    // Continue with delimited/inline compatibility parsing.
  }

  const blockPattern = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi;
  let match: RegExpExecArray | null;
  while (calls.length < MAX_TOOL_CALLS && (match = blockPattern.exec(clean)) !== null) {
    try {
      push(JSON.parse(String(match[1] ?? "").trim()));
    } catch {
      // Malformed tool block is ignored rather than executed.
    }
  }

  if (!calls.length) {
    const inline = /\{[^{}]*"(?:name|tool)"\s*:\s*"[^"]+"[^{}]*\}/g;
    while (calls.length < MAX_TOOL_CALLS && (match = inline.exec(clean)) !== null) {
      try {
        push(JSON.parse(match[0]));
      } catch {
        // Ignore malformed inline candidate.
      }
    }
  }

  const reply = clean
    .replace(blockPattern, "")
    .replace(/\{[^{}]*"tool_calls"\s*:\s*\[[\s\S]*?\]\s*\}/g, "")
    .trim();
  return { reply: reply || (calls.length ? "" : clean), tool_calls: calls };
}

function ownerGateDraft(call: AgiMcpToolCall): JsonRecord {
  return {
    draft_id: randomUUID(),
    action_type: "mcp.execute",
    tool_key: "mcp",
    provider: call.provider,
    tool: call.tool,
    args: call.args,
    requires_approval: true,
    execution_target: "hocker.one.owner-gate",
  };
}

async function ensureRegistry() {
  const registry = getMcpRegistry();
  if (!registry.isInitialized) await registry.initializeAll();
  return registry;
}

export async function buildAgiMcpPromptBlock(allow_actions = false): Promise<string> {
  const registry = await ensureRegistry();
  const status = registry.getStatus();
  const connected = new Set(status.providers.filter((item) => item.connected).map((item) => item.id));
  const lines: string[] = [];

  for (const provider of status.providers) {
    if (!connected.has(provider.id)) continue;
    for (const tool of (status.tools[provider.id] ?? []).slice(0, 80)) {
      const mode = isReadOnlyMcpTool(provider.id as McpProviderId, tool.name) ? "READ" : "OWNER_GATE";
      lines.push(`- ${provider.id}.${tool.name} [${mode}]: ${String(tool.description ?? "").replace(/\s+/g, " ").slice(0, 220)}`);
    }
  }

  if (allow_actions && hasGitHubRuntimeToken()) {
    lines.push("github.propose_code_change [OWNER_GATE LOCAL]: propuesta de edición REAL sobre 1-3 archivos src/ o docs/ existentes; usa changes[] para varios archivos y los SHA reales de cada uno; solo rama nova/, no ejecuta escrituras aquí.");
  }
  if (!lines.length) return "MCP: no hay herramientas conectadas; no inventes datos de integraciones.";

  return [
    "═══ HOCKER MCP TOOLS ═══",
    "Usa herramientas para consultar estado real cuando corresponda. Nunca inventes una lectura que pueda verificarse.",
    "Para invocarlas responde con un JSON válido: {\"reply\":\"mensaje natural\",\"tool_calls\":[{\"name\":\"provider.tool\",\"args\":{...}}]}",
    "Máximo 8 tool_calls. READ puede ejecutarse automáticamente. OWNER_GATE nunca se ejecuta aquí: sólo prepara un borrador para aprobación en Hocker One.",
    "Para modificar un archivo existente primero usa GitHub get_file_contents y conserva su sha; después usa update_file/create_or_update_file con ese SHA. Usa create_file para archivos nuevos. Nunca sobrescribas un archivo existente sin SHA observado.",
    ...lines,
    "No incluyas credenciales, tokens, passwords, cookies ni secretos en argumentos.",
    "═══ END HOCKER MCP TOOLS ═══",
  ].join("\n");
}

export async function executeAgiMcpToolCalls(
  calls: AgiMcpToolCall[],
  options: {
    project_id: string; allow_actions: boolean;
    parent_run_id?: string | null; source_agi_id?: string | null;
    oidc_token?: string | null; delegation_block_reason?: string | null;
    created_by?: string | null;
    delegation_budget?: RootDelegationBudget;
  },
): Promise<AgiMcpToolResult[]> {
  const registry = await ensureRegistry();
  const status = registry.getStatus();
  const results: AgiMcpToolResult[] = [];

  for (const call of calls.slice(0, MAX_TOOL_CALLS)) {
    if (call.provider === "agi" && call.tool === "delegate") {
      const target = resolveCanonicalAgiId(call.args.agi_id);
      const subject = String(call.args.subject ?? "").trim();
      const body = String(call.args.body ?? "").trim();
      const parentRunId = String(options.parent_run_id ?? "").trim() || null;
      const depth = 0; // only direct children of the verified NOVA root
      const writePolicy = String(call.args.write_policy ?? "read_only").trim();
      // Queue insertion is a material database change even for read-only
      // specialist work. Do not let a viewer or an unverified worker dispatch.
      const blocked = !options.allow_actions
        ? "AGI_DELEGATION_OWNER_ACTION_REQUIRED"
        : options.delegation_block_reason
          ? options.delegation_block_reason
          : !parentRunId
            ? "AGI_DELEGATION_PARENT_RUN_REQUIRED"
            : !novaDelegationDispatchConfigured()
              ? "AGI_DELEGATION_DISPATCH_DISABLED"
              : null;
      if (blocked) {
        results.push({ id: call.id, name: call.qualified_name, executed: false,
          needs_approval: false, result: { ok: false, error: blocked } });
        continue;
      }
      if (!target || !subject || !body) {
        results.push({ id: call.id, name: call.qualified_name, executed: false, needs_approval: false, result: { ok: false, error: "AGI_DELEGATION_FIELDS_REQUIRED" } });
        continue;
      }
      if (target === "shadows") {
        results.push({ id: call.id, name: call.qualified_name, executed: false,
          needs_approval: false, result: { ok: false, error: "AGI_PROFILE_NOT_OPERATIONAL: shadows" } });
        continue;
      }
      // Native schema omits these fields. Legacy envelopes may send numeric
      // zero, but cannot set their own counters, reset or coerce values.
      if (["delegation_depth", "delegation_fanout"].some((key) =>
        Object.hasOwn(call.args, key) && call.args[key] !== 0)) {
        results.push({ id: call.id, name: call.qualified_name, executed: false, needs_approval: false, result: { ok: false, error: "AGI_DELEGATION_MODEL_COUNTERS_FORBIDDEN" } });
        continue;
      }
      const scope = { project_id: options.project_id, parent_run_id: parentRunId ?? "", source_agi_id: options.source_agi_id };
      const budget = options.delegation_budget;
      const budgetError = budget ? budget.check(scope) : "AGI_DELEGATION_BUDGET_REQUIRED";
      if (budgetError || !budget) {
        results.push({ id: call.id, name: call.qualified_name, executed: false, needs_approval: false, result: { ok: false, error: budgetError ?? "AGI_DELEGATION_BUDGET_REQUIRED" } });
        continue;
      }
      if (!["read_only","owner_gate"].includes(writePolicy)) {
        results.push({ id: call.id, name: call.qualified_name, executed: false, needs_approval: false, result: { ok: false, error: "AGI_DELEGATION_POLICY_INVALID" } });
        continue;
      }
      try {
        const readiness = await inspectNovaDelegationReadiness(options.project_id, options.oidc_token);
        if (!readiness.ready) throw new Error(readiness.reason);
        const fanout = budget.reserve(scope) - 1;
        const delegated = await createServerlessAgiTask({
          project_id: options.project_id, to_agi: target, subject, body,
          // Reuse the existing (project_id,idempotency_key) unique constraint
          // to prevent a retried tool call from creating duplicate AGI tasks.
          idempotency_key: "nova-delegate:" + createHash("sha256")
            .update(JSON.stringify([parentRunId, call.id, target])).digest("hex"),
          intent: String(call.args.intent ?? "analysis"), priority: String(call.args.priority ?? "normal"),
          write_policy: writePolicy,
          created_by: options.created_by ?? null,
          context: { ...(asRecord(call.args.context)), parent_run_id: parentRunId, source_agi_id: options.source_agi_id ?? "nova",
            target_agi_ids: Array.isArray(call.args.target_agi_ids) ? call.args.target_agi_ids.slice(0,12) : [target],
            delegation_depth: depth + 1, delegation_fanout: fanout + 1 },
          parent_run_id: parentRunId, delegation_depth: depth + 1, delegation_fanout: fanout + 1,
        });
        results.push({ id: call.id, name: call.qualified_name, executed: true, needs_approval: writePolicy === "owner_gate", result: { ok: true, data: delegated } });
      } catch (error) {
        results.push({ id: call.id, name: call.qualified_name, executed: false, needs_approval: false, result: { ok: false, error: error instanceof Error ? error.message : "AGI_DELEGATION_FAILED" } });
      }
      continue;
    }
    // Local Hocker ONE proposal, never forwarded to the remote read-only GitHub MCP.
    // The outer /api/nova/chat role gate and the existing Owner Gate control
    // materialization and eventual execution in the governed GitHub worker.
    if (call.provider === "github" && call.tool === NOVA_GITHUB_PROPOSAL_TOOL) {
      if (!options.allow_actions || !hasGitHubRuntimeToken()) {
        results.push({
          id: call.id, name: call.qualified_name, executed: false, needs_approval: false,
          result: { ok: false, error: "NOVA_GITHUB_PROPOSAL_NOT_AUTHORIZED" },
        });
        continue;
      }
      try {
        const proposal = parseNovaGithubCodeProposal(call.args);
        results.push({
          id: call.id, name: call.qualified_name, executed: false, needs_approval: true,
          result: {
            ok: false, error: "GITHUB_CHANGE_REQUIRES_OWNER_GATE",
            data: {
              ...ownerGateDraft(call),
              tool_key: "github",
              action_type: "github.propose_code_change",
              args: serializeNovaGithubProposalArgs(proposal),
            },
          },
        });
      } catch (error) {
        results.push({
          id: call.id, name: call.qualified_name, executed: false, needs_approval: false,
          result: { ok: false, error: error instanceof Error ? error.message : "NOVA_GITHUB_PROPOSAL_REJECTED" },
        });
      }
      continue;
    }

    const providerState = status.providers.find((item) => item.id === call.provider);
    const toolExists = (status.tools[call.provider] ?? []).some((tool) => tool.name === call.tool);
    if (!providerState?.configured || !providerState.connected || !toolExists) {
      results.push({
        id: call.id,
        name: call.qualified_name,
        executed: false,
        needs_approval: false,
        result: { ok: false, error: "MCP_TOOL_NOT_CONNECTED" },
      });
      continue;
    }

    if (!isReadOnlyMcpTool(call.provider, call.tool)) {
      const draft = options.allow_actions ? ownerGateDraft(call) : undefined;
      results.push({
        id: call.id,
        name: call.qualified_name,
        executed: false,
        needs_approval: Boolean(draft),
        result: {
          ok: false,
          error: draft ? "MCP_MUTATION_REQUIRES_HOCKER_ONE_OWNER_GATE" : "MCP_MUTATION_NOT_AUTHORIZED",
          data: draft,
        },
      });
      continue;
    }

    let authorizedArgs = call.args;
    try {
      // Authorization must check the same resolved repository sent to GitHub.
      // Never authorize aliases as the default Hocker repo and later rewrite
      // their outbound target into a different owner namespace.
      authorizedArgs = call.provider === "github" && call.tool === "list_commits"
        ? normalizeGitHubListCommitsArguments(call.args)
        : call.args;
      assertMcpReadToolPolicy(call.provider, call.tool, authorizedArgs);
    } catch {
      results.push({
        id: call.id,
        name: call.qualified_name,
        executed: false,
        needs_approval: false,
        result: { ok: false, error: "MCP_READ_BLOCKED_BY_POLICY" },
      });
      continue;
    }

    try {
      const raw = await registry.executeTool(call.provider, call.tool, authorizedArgs);
      results.push({
        id: call.id,
        name: call.qualified_name,
        executed: true,
        needs_approval: false,
        result: { ok: true, data: sanitizeResult(raw, call.qualified_name) },
      });
    } catch {
      results.push({
        id: call.id,
        name: call.qualified_name,
        executed: false,
        needs_approval: false,
        result: {
          ok: false,
          error: "MCP_TOOL_EXECUTION_FAILED",
        },
      });
    }
  }
  return results;
}

export function collectAgiMcpDeferredActions(results: AgiMcpToolResult[]): JsonRecord[] {
  return results
    .filter((item) => item.needs_approval && !item.executed)
    .map((item) => asRecord(item.result.data))
    .filter((item) => Object.keys(item).length > 0)
    .slice(0, MAX_TOOL_CALLS);
}

export function buildAgiMcpResultBlock(results: AgiMcpToolResult[]): string {
  const rows = results.map((item) => ({
    name: item.name,
    ok: item.result.ok,
    executed: item.executed,
    needs_approval: item.needs_approval,
    data: item.result.data,
    error: item.result.error,
  }));
  const json = JSON.stringify(rows, null, 2);
  const bounded = Buffer.byteLength(json, "utf8") <= MAX_TOOL_RESULT_BYTES
    ? json
    : `${json.slice(0, MAX_TOOL_RESULT_BYTES - 1)}…`;
  return [
    "Resultados reales de herramientas HOCKER:",
    bounded,
    "Responde ahora de forma natural usando sólo estos datos. No inventes valores faltantes. Si una acción requiere Owner Gate, dilo sin afirmar que ya se ejecutó.",
  ].join("\n\n");
}


function nativeToolName(provider: string, tool: string): string {
  const raw = `hocker__${provider}__${tool}`.replace(/[^a-zA-Z0-9_-]/g, "_");
  return raw.slice(0, 64);
}

function nativeToolDefinitionsFromStatus(status: ReturnType<ReturnType<typeof getMcpRegistry>["getStatus"]>): AgiNativeTool[] {
  const definitions: AgiNativeTool[] = [];
  for (const provider of status.providers.filter((item) => item.connected)) {
    for (const tool of status.tools[provider.id] ?? []) {
      const qualifiedName = `${provider.id}.${tool.name}`;
      const name = nativeToolName(provider.id, tool.name);
      if (!SAFE_NATIVE_TOOL.test(name)) continue;
      const parameters = tool.inputSchema && typeof tool.inputSchema === "object" && !Array.isArray(tool.inputSchema)
        ? tool.inputSchema
        : { type: "object", properties: {} };
      const ownership = ownershipForProvider(provider.id);
      definitions.push({
        name,
        qualified_name: qualifiedName,
        description: String(tool.description ?? `${qualifiedName} MCP tool`).slice(0, 900),
        parameters,
        metadata: ownership,
      });
    }
  }
  definitions.unshift({
    name: "hocker__agi__delegate",
    qualified_name: "agi.delegate",
    description: "Delegate analysis to a canonical HOCKER specialist AGI. Internal, project-scoped and bounded.",
    parameters: {
      type: "object",
      properties: {
        agi_id: { type: "string" }, subject: { type: "string" }, body: { type: "string" },
        intent: { type: "string" },
        priority: { type: "string", enum: ["low", "normal", "high", "critical"] },
        write_policy: { type: "string", enum: ["read_only", "owner_gate"] },
        context: { type: "object" },
        target_agi_ids: { type: "array", items: { type: "string" } }
      },
      required: ["agi_id","subject","body","intent","priority","write_policy"],
      additionalProperties: false
    },
    metadata: { owner_agi: "nova", support_agis: [], capability_keys: ["automatic_agi_router"] }
  });
  return definitions.slice(0, 96);
}

export async function buildAgiNativeMcpTools(query?: string, allow_actions = false): Promise<AgiNativeTool[]> {
  const registry = await ensureRegistry();
  const status = registry.getStatus();
  // A queued specialist task is a REAL DB write, not a read-only tool call.
  // Hide the capability unless explicitly enabled and Owner-authorized.
  const all = nativeToolDefinitionsFromStatus(status).filter((tool) =>
    tool.qualified_name !== "agi.delegate" ||
    (allow_actions && novaDelegationDispatchConfigured()));
  const clean = String(query ?? "").trim().toLowerCase();
  if (!clean) return all;

  const words = clean.split(/\s+/).filter(Boolean).slice(0, 8);
  const engineeringIntent =
    /\b(app|aplicaci[oó]n|plataforma|proyecto|sitio|web|portal|sistema|repo|repositorio|c[oó]digo|codigo|bug|error|issue|fix|corrige|corregir|modifica|modificar|actualiza|actualizar|refactor|integra|integrar|implementa|implementar)\b/i.test(clean);

  if (engineeringIntent && allow_actions && hasGitHubRuntimeToken()) {
    all.unshift({
      name: "hocker__github__propose_code_change",
      qualified_name: "github.propose_code_change",
      description: "Hocker ONE LOCAL Owner-Gated proposal: update 1-3 existing src/ or docs/ files. Obtain real main commit SHA and each target file blob SHA via read-only GitHub first. Provide changes[] for multiple files, or path/expected_file_sha/content for legacy single-file requests. Max 12 KiB combined file content. New nova/ branch; creates guarded branch -> one edit per file -> draft PR only after separate Owner approvals. Never directly writes GitHub.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          repository: { type: "string", description: "Exact: HockerAGI/hocker.one, HockerAGI/nova.agi, or HockerAGI/hocker-node-agent" },
          branch: { type: "string", description: "A fresh nova/ branch. Never main." },
          expected_base_sha: { type: "string", description: "Real 40-character Git commit SHA of main obtained from GitHub list_commits." },
          path: { type: "string", description: "Existing src/ or docs/ file path." },
          expected_file_sha: { type: "string", description: "Real blob SHA from GitHub get_file_contents for main." },
          content: { type: "string", description: "Legacy one-file form: COMPLETE revised file source, not a diff, under 12 KiB." },
          changes: {
            type: "array", minItems: 1, maxItems: 3,
            description: "Preferred multi-file form: 1-3 existing files, each with real main blob SHA and complete revised source. Do not mix with path/expected_file_sha/content; max 12 KiB total.",
            items: {
              type: "object", additionalProperties: false,
              properties: {
                path: { type: "string" },
                expected_file_sha: { type: "string" },
                content: { type: "string" },
              },
              required: ["path", "expected_file_sha", "content"],
            },
          },
          commit_message: { type: "string" },
          pr_title: { type: "string" },
          pr_body: { type: "string", description: "Summary, risk, tests, and rollback details." },
        },
        required: ["repository", "branch", "expected_base_sha", "commit_message", "pr_title", "pr_body"],
      },
      metadata: ownershipForProvider("github"),
    });
  }

  const matching = all.filter((tool) => {
    const haystack = `${tool.qualified_name} ${tool.name} ${tool.description ?? ""}`.toLowerCase();
    return words.some((word) => haystack.includes(word));
  });

  if (!engineeringIntent) {
    // Specialist requests are not necessarily engineering prompts. Expose
    // authorized delegation alongside relevant reads, never to AAL1/viewers.
    const delegate = all.find((tool) => tool.qualified_name === "agi.delegate");
    return delegate
      ? [delegate, ...matching.filter((tool) => tool.qualified_name !== "agi.delegate")].slice(0, 32)
      : matching.slice(0, 32);
  }

  const preferredEngineeringTools = [
    "get_repository",
    "list_commits",
    "list_tree",
    "get_file_contents",
    "search_code",
    "list_branches",
    "list_pull_requests",
    "get_pull_request",
    "get_workflow_run",
    "list_workflows",
    "get_workflow_runs",
    "create_branch",
    "create_or_update_file",
    "update_file",
    "create_pull_request",
    "propose_code_change",
  ];

  const preferredVercelDiagnostics = [
    "get_project",
    "list_deployments",
    "get_deployment",
    "get_deployment_build_logs",
    "get_runtime_logs",
  ];

  const preferredSupabaseDiagnostics = [
    "list_tables",
    "get_table_schema",
    "list_functions",
    "get_logs",
  ];

  const preferred = [
    all.find((tool) => tool.qualified_name === "agi.delegate"),
    ...preferredEngineeringTools.map((name) => all.find((tool) => tool.qualified_name === `github.${name}`)),
    ...preferredVercelDiagnostics.map((name) => all.find((tool) => tool.qualified_name === `vercel.${name}`)),
    ...preferredSupabaseDiagnostics.map((name) => all.find((tool) => tool.qualified_name === `supabase.${name}`)),
  ].filter((tool): tool is AgiNativeTool => Boolean(tool));

  const deduped = new Map<string, AgiNativeTool>();
  for (const tool of [...preferred, ...matching]) {
    if (!deduped.has(tool.qualified_name)) deduped.set(tool.qualified_name, tool);
  }

  return [...deduped.values()].slice(0, 40);
}

export function resolveNativeMcpTool(name: string): { provider: McpProviderId; tool: string; qualified_name: string } | null {
  const match = String(name ?? "").match(/^hocker__([^_]+)__([a-z0-9_.:-]+)$/i);
  if (!match) return null;
  const provider = String(match[1] ?? "").toLowerCase();
  const tool = String(match[2] ?? "");
  if (!PROVIDERS.has(provider) || !tool) return null;
  return {
    provider: provider as McpProviderId,
    tool,
    qualified_name: `${provider}.${tool}`,
  };
}

export function toLegacyAgiMcpToolCalls(toolCalls: AgiToolCall[]): AgiMcpToolCall[] {
  return toolCalls.map((call) => ({
    id: call.id,
    provider: call.qualified_name.split(".")[0] as McpProviderId,
    tool: call.qualified_name.split(".").slice(1).join("."),
    qualified_name: call.qualified_name,
    args: call.args,
  }));
}

export function nativeResultsToLegacy(results: AgiToolResult[]): AgiMcpToolResult[] {
  return results.map((item) => ({
    id: item.id,
    name: item.qualified_name,
    executed: item.ok,
    needs_approval: false,
    result: item.ok ? { ok: true, data: item.result } : { ok: false, error: "NATIVE_TOOL_EXECUTION_FAILED" },
  }));
}
