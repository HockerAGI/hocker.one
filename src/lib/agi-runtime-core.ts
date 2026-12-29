import { createHash } from "node:crypto";
import { isGitHubRuntimeIdentityConfigured } from "@/lib/github-runtime-identity";
import { HOCKER_AGI_CANON, HOCKER_AGI_CANON_VERSION, HOCKER_AGI_IDS } from "@/lib/hocker-agi-canon";
import {
  HOCKER_AGI_ALIASES,
  agiToolKeys,
  requireCanonicalAgiId,
  canonicalAgiMeta,
  canonicalAgentRows,
} from "@/lib/hocker-agi-operational";
import { createAdminSupabase } from "@/lib/supabase-admin";

export type RuntimeToolStatusKind =
  | "configured"
  | "connected"
  | "partial"
  | "missing"
  | "blocked"
  | "missing_key"
  | "missing_code";

type JsonObject = Record<string, unknown>;

type RuntimeToolCategory =
  | "core"
  | "code"
  | "data"
  | "cloud"
  | "ads"
  | "payments"
  | "domain"
  | "security"
  | "media"
  | "jobs"
  | "observability"
  | "notifications";

type RuntimeToolImplementation =
  | "executor_ready"
  | "code_only"
  | "partial_env_detected"
  | "missing_credentials"
  | "missing_key"
  | "missing_code"
  | "configured"
  | "connected"
  | "partial"
  | "missing"
  | "blocked";

type EnvGroup = {
  label: string;
  any_of: string[];
  required?: boolean;
};

export type RuntimeTool = {
  tool_key: string;
  name: string;
  provider: string;
  category: RuntimeToolCategory;
  required_env: string[];
  optional_env?: string[];
  env_groups?: EnvGroup[];
  supports_read: boolean;
  supports_write: boolean;
  supports_realtime: boolean;
  implementation_status: RuntimeToolImplementation;
  owner_gate_required: boolean;
  dry_run_first: boolean;
  safe_note: string;
  next_step: string;
};

export type RuntimeToolStatus = RuntimeTool & {
  status: RuntimeToolStatusKind;
  status_label: "Conectado" | "Parcial" | "Falta llave" | "Falta código" | "Bloqueado";
  status_hint: string;
  configured_env_count: number;
  env_present: string[];
  missing_env: string[];
  missing_groups: string[];
  alias_hits: Record<string, string[]>;
  execution_enabled: boolean;
};

const TOOL_CATALOG: RuntimeTool[] = [
  {
    tool_key: "ai_gateway",
    name: "Vercel AI Gateway",
    provider: "Vercel",
    category: "core",
    required_env: [],
    env_groups: [
      {
        label: "AI Gateway credential",
        any_of: ["VERCEL_OIDC_TOKEN", "AI_GATEWAY_API_KEY"],
        required: true,
      },
    ],
    optional_env: ["AI_GATEWAY_MODEL_AUTO", "AI_GATEWAY_MODEL_FAST"],
    supports_read: true,
    supports_write: false,
    supports_realtime: true,
    dry_run_first: false,
    owner_gate_required: false,
    implementation_status: "executor_ready",
    next_step: "Validar una inferencia real y conservar evidencia de proveedor, modelo y hashes.",
    safe_note: "Inferencia serverless real. No habilita acciones externas.",
  },
  {
    tool_key: "nova_orchestrator",
    name: "NOVA Orquestador",
    provider: "NOVA",
    category: "core",
    required_env: ["NOVA_AGI_URL", "NOVA_ORCHESTRATOR_KEY"],
    supports_read: true,
    supports_write: true,
    supports_realtime: true,
    dry_run_first: true,
    owner_gate_required: true,
    implementation_status: "code_only",
    next_step: "Mantener como upstream opcional; el runtime serverless usa AI Gateway como ruta verificada.",
    safe_note: "Chat, criterio, ruteo y decisiones bajo control.",
  },
  {
    tool_key: "supabase",
    name: "Supabase",
    provider: "Supabase",
    category: "data",
    required_env: ["SUPABASE_SERVICE_ROLE_KEY"],
    optional_env: ["SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"],
    supports_read: true,
    supports_write: true,
    supports_realtime: true,
    dry_run_first: true,
    owner_gate_required: true,
    implementation_status: "executor_ready",
    next_step: "Usar únicamente RPCs y escrituras auditadas con RLS, idempotencia y Owner Gate.",
    safe_note: "Datos, memoria, tareas, auditoría y estado.",
  },
  {
    tool_key: "github",
    name: "GitHub",
    provider: "GitHub",
    category: "code",
    required_env: [],
    env_groups: [{
      label: "GitHub runtime identity",
      any_of: ["HOCKER_GITHUB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN", "HOCKER_GITHUB_APP_ID"],
      required: true,
    }],
    optional_env: [
      "HOCKER_GITHUB_APP_INSTALLATION_ID",
      "HOCKER_GITHUB_APP_PRIVATE_KEY",
      "HOCKER_GITHUB_APP_REPOSITORIES",
      "HOCKER_GITHUB_REPO",
      "GITHUB_REPOSITORY",
    ],
    supports_read: true,
    supports_write: true,
    supports_realtime: false,
    dry_run_first: true,
    owner_gate_required: true,
    implementation_status: "executor_ready",
    next_step: "Lectura real habilitada. Escritura sólo por branch/PR y Owner Gate.",
    safe_note: "Repos, commits, ramas y revisión de código.",
  },
  {
    tool_key: "vercel",
    name: "Vercel",
    provider: "Vercel",
    category: "cloud",
    required_env: ["VERCEL_TOKEN"],
    optional_env: ["VERCEL_PROJECT_ID", "VERCEL_ORG_ID", "VERCEL_TEAM_ID", "VERCEL_OIDC_TOKEN"],
    supports_read: true,
    supports_write: true,
    supports_realtime: false,
    dry_run_first: true,
    owner_gate_required: true,
    implementation_status: "executor_ready",
    next_step: "Executor Vercel disponible: lectura controlada y escritura sólo por cola + Owner Gate.",
    safe_note: "Deploys, dominios, logs y estado de producción.",
  },
  {
    tool_key: "trigger",
    name: "Trigger.dev",
    provider: "Trigger.dev",
    category: "jobs",
    required_env: ["TRIGGER_SECRET_KEY"],
    optional_env: ["TRIGGER_API_KEY"],
    supports_read: true,
    supports_write: true,
    supports_realtime: false,
    dry_run_first: true,
    owner_gate_required: true,
    implementation_status: "code_only",
    next_step: "Validar jobs reales con idempotencia y evidencia.",
    safe_note: "Jobs, tareas programadas y ejecución controlada.",
  },
  {
    tool_key: "langfuse",
    name: "Langfuse",
    provider: "Langfuse",
    category: "observability",
    required_env: ["LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY"],
    optional_env: ["LANGFUSE_HOST", "LANGFUSE_BASE_URL"],
    supports_read: true,
    supports_write: true,
    supports_realtime: false,
    dry_run_first: true,
    owner_gate_required: true,
    implementation_status: "code_only",
    next_step: "Validar ingestión real de trazas sin secretos ni contenido sensible.",
    safe_note: "Trazas, auditoría, evaluación y observabilidad.",
  },
  {
    tool_key: "openai",
    name: "OpenAI",
    provider: "OpenAI",
    category: "core",
    required_env: ["OPENAI_API_KEY"],
    supports_read: true,
    supports_write: false,
    supports_realtime: true,
    dry_run_first: false,
    owner_gate_required: false,
    implementation_status: "code_only",
    next_step: "El runtime productivo usa AI Gateway; esta integración directa permanece cerrada.",
    safe_note: "Proveedor directo no utilizado por el worker verificado.",
  },
  {
    tool_key: "gemini",
    name: "Gemini",
    provider: "Google",
    category: "core",
    required_env: ["GEMINI_API_KEY"],
    optional_env: ["GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"],
    supports_read: true,
    supports_write: false,
    supports_realtime: true,
    dry_run_first: false,
    owner_gate_required: false,
    implementation_status: "code_only",
    next_step: "El runtime productivo usa Gemini mediante AI Gateway, no llamadas directas.",
    safe_note: "Proveedor directo no utilizado por el worker verificado.",
  },
  {
    tool_key: "meta_ads",
    name: "Meta Ads",
    provider: "Meta",
    category: "ads",
    required_env: ["META_ACCESS_TOKEN", "META_AD_ACCOUNT_ID"],
    optional_env: ["FACEBOOK_ACCESS_TOKEN", "META_APP_ID", "META_APP_SECRET"],
    supports_read: true,
    supports_write: true,
    supports_realtime: false,
    dry_run_first: true,
    owner_gate_required: true,
    implementation_status: "code_only",
    next_step: "Conectar reportes primero; escritura de campañas después con Owner Gate.",
    safe_note: "Campañas, audiencias, anuncios y reportes.",
  },
  {
    tool_key: "google_ads",
    name: "Google Ads",
    provider: "Google",
    category: "ads",
    required_env: ["GOOGLE_ADS_DEVELOPER_TOKEN"],
    optional_env: [
      "GOOGLE_ADS_CLIENT_ID",
      "GOOGLE_ADS_CLIENT_SECRET",
      "GOOGLE_ADS_REFRESH_TOKEN",
      "GOOGLE_ADS_CUSTOMER_ID",
    ],
    supports_read: true,
    supports_write: true,
    supports_realtime: false,
    dry_run_first: true,
    owner_gate_required: true,
    implementation_status: "code_only",
    next_step: "Conectar reportes primero; escritura de campañas después con Owner Gate.",
    safe_note: "Campañas, búsqueda, performance y reportes.",
  },
  {
    tool_key: "tiktok_ads",
    name: "TikTok Ads",
    provider: "TikTok",
    category: "ads",
    required_env: ["TIKTOK_ACCESS_TOKEN"],
    optional_env: ["TIKTOK_APP_ID", "TIKTOK_SECRET", "TIKTOK_ADVERTISER_ID"],
    supports_read: true,
    supports_write: true,
    supports_realtime: false,
    dry_run_first: true,
    owner_gate_required: true,
    implementation_status: "code_only",
    next_step: "Conectar reportes primero; escritura de campañas después con Owner Gate.",
    safe_note: "Campañas TikTok, creatividades y reportes.",
  },
  {
    tool_key: "linkedin_ads",
    name: "LinkedIn Ads",
    provider: "LinkedIn",
    category: "ads",
    required_env: ["LINKEDIN_ACCESS_TOKEN"],
    optional_env: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"],
    supports_read: true,
    supports_write: true,
    supports_realtime: false,
    dry_run_first: true,
    owner_gate_required: true,
    implementation_status: "code_only",
    next_step: "Conectar reportes primero; escritura de campañas después con Owner Gate.",
    safe_note: "Campañas B2B, audiencias y reportes.",
  },
  {
    tool_key: "stripe",
    name: "Stripe",
    provider: "Stripe",
    category: "payments",
    required_env: ["STRIPE_SECRET_KEY"],
    optional_env: ["STRIPE_WEBHOOK_SECRET", "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY"],
    supports_read: true,
    supports_write: true,
    supports_realtime: false,
    dry_run_first: true,
    owner_gate_required: true,
    implementation_status: "code_only",
    next_step: "Mantener pagos bloqueados hasta contar con Payment Gate, doble aprobación y auditoría.",
    safe_note: "Pagos, clientes, facturación y eventos.",
  },
  {
    tool_key: "paypal",
    name: "PayPal",
    provider: "PayPal",
    category: "payments",
    required_env: ["PAYPAL_CLIENT_ID", "PAYPAL_CLIENT_SECRET"],
    optional_env: ["PAYPAL_WEBHOOK_ID"],
    supports_read: true,
    supports_write: true,
    supports_realtime: false,
    dry_run_first: true,
    owner_gate_required: true,
    implementation_status: "code_only",
    next_step: "Mantener pagos bloqueados hasta contar con Payment Gate, doble aprobación y auditoría.",
    safe_note: "Pagos, órdenes, capturas y estado.",
  },
  {
    tool_key: "d24",
    name: "D24",
    provider: "D24",
    category: "payments",
    required_env: ["D24_API_KEY", "D24_SECRET_KEY"],
    optional_env: ["D24_MERCHANT_ID"],
    supports_read: true,
    supports_write: true,
    supports_realtime: false,
    dry_run_first: true,
    owner_gate_required: true,
    implementation_status: "code_only",
    next_step: "Mantener operaciones Chido bloqueadas hasta cerrar gates legales y financieros.",
    safe_note: "Pasarela de pagos para Chido Casino.",
  },
  {
    tool_key: "namecheap",
    name: "Namecheap",
    provider: "Namecheap",
    category: "domain",
    required_env: ["NAMECHEAP_API_USER", "NAMECHEAP_API_KEY"],
    optional_env: ["NAMECHEAP_USERNAME", "NAMECHEAP_CLIENT_IP"],
    supports_read: true,
    supports_write: true,
    supports_realtime: false,
    dry_run_first: true,
    owner_gate_required: true,
    implementation_status: "code_only",
    next_step: "Conectar lectura de dominios antes de permitir cambios.",
    safe_note: "Dominios y disponibilidad.",
  },
  {
    tool_key: "hetzner",
    name: "Hetzner",
    provider: "Hetzner",
    category: "cloud",
    required_env: ["HETZNER_TOKEN"],
    optional_env: ["HCLOUD_TOKEN", "HETZNER_API_TOKEN"],
    supports_read: true,
    supports_write: true,
    supports_realtime: false,
    dry_run_first: true,
    owner_gate_required: true,
    implementation_status: "code_only",
    next_step: "Conectar health y lectura antes de habilitar cambios.",
    safe_note: "Servidor, red, backups y health.",
  },
  {
    tool_key: "heygen",
    name: "HeyGen",
    provider: "HeyGen",
    category: "media",
    required_env: ["HEYGEN_API_KEY"],
    supports_read: true,
    supports_write: true,
    supports_realtime: false,
    dry_run_first: true,
    owner_gate_required: true,
    implementation_status: "code_only",
    next_step: "Conectar jobs con evidencia antes de afirmar generación de video.",
    safe_note: "Videos, avatares y assets.",
  },
  {
    tool_key: "email",
    name: "Email / Resend / SMTP",
    provider: "Email",
    category: "notifications",
    required_env: ["RESEND_API_KEY"],
    optional_env: ["SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD"],
    supports_read: true,
    supports_write: true,
    supports_realtime: false,
    dry_run_first: true,
    owner_gate_required: true,
    implementation_status: "code_only",
    next_step: "Conectar envío transaccional con consentimiento, opt-out y logs.",
    safe_note: "Alertas owner y notificaciones transaccionales.",
  },
];

function envValue(key: string): string {
  return String(process.env[key] ?? "").trim();
}

function hasEnv(key: string): boolean {
  return envValue(key).length > 0;
}

function statusFor(tool: RuntimeTool): RuntimeToolStatus {
  const missing = tool.required_env.filter((key) => !hasEnv(key));
  const configuredRequired = tool.required_env.length - missing.length;
  const optionalHits = (tool.optional_env ?? []).filter(hasEnv);

  const aliasHits: Record<string, string[]> = {};
  const missingGroups: string[] = [];
  let configuredGroupSignals = 0;

  for (const group of tool.env_groups ?? []) {
    const hits = group.any_of.filter(hasEnv);
    aliasHits[group.label] = hits;
    configuredGroupSignals += hits.length;
    if ((group.required ?? true) && hits.length === 0) missingGroups.push(group.label);
  }

  // GitHub App requires app ID + installation ID + valid PEM together;
  // a single ID must never enable assignments or execution.
  const hasCredentials = tool.tool_key === "github"
    ? isGitHubRuntimeIdentityConfigured()
    : missing.length === 0 && missingGroups.length === 0;
  const hasAnySignal =
    configuredRequired > 0 || optionalHits.length > 0 || configuredGroupSignals > 0;

  let status: RuntimeToolStatusKind;
  let statusLabel: RuntimeToolStatus["status_label"];
  let statusHint: string;

  if (tool.implementation_status === "blocked") {
    status = "blocked";
    statusLabel = "Bloqueado";
    statusHint = "La integración está bloqueada por política.";
  } else if (
    tool.implementation_status === "code_only" ||
    tool.implementation_status === "missing_code"
  ) {
    status = "missing_code";
    statusLabel = "Falta código";
    statusHint = hasCredentials
      ? "Las credenciales pueden existir, pero no hay executor productivo verificado."
      : "Faltan executor productivo y credenciales completas.";
  } else if (tool.tool_key === "ai_gateway" && hasCredentials) {
    status = "partial";
    statusLabel = "Parcial";
    statusHint = "Credencial detectada. Falta una inferencia real verificada antes de marcar AI Gateway como conectado.";
  } else if (hasCredentials) {
    status = "connected";
    statusLabel = "Conectado";
    statusHint = "Credenciales mínimas detectadas y executor disponible para validación controlada.";
  } else if (hasAnySignal) {
    status = "partial";
    statusLabel = "Parcial";
    statusHint = "Hay señales parciales. Faltan credenciales o permisos.";
  } else {
    status = "missing_key";
    statusLabel = "Falta llave";
    statusHint = "Sin credenciales suficientes para ejecutar.";
  }

  return {
    ...tool,
    status,
    status_label: statusLabel,
    status_hint: statusHint,
    configured_env_count: configuredRequired + optionalHits.length + configuredGroupSignals,
    env_present: [],
    missing_env: missing,
    missing_groups: missingGroups,
    alias_hits: aliasHits,
    execution_enabled:
      hasCredentials &&
      tool.implementation_status === "executor_ready" &&
      tool.tool_key !== "ai_gateway",
  };
}

export function getRuntimeToolCatalog(): RuntimeToolStatus[] {
  return TOOL_CATALOG.map(statusFor);
}

export function getRuntimeToolSummary() {
  const tools = getRuntimeToolCatalog();
  return {
    checked_at: new Date().toISOString(),
    counts: {
      total: tools.length,
      connected: tools.filter((tool) => tool.status === "connected").length,
      partial: tools.filter((tool) => tool.status === "partial").length,
      missing_key: tools.filter((tool) => tool.status === "missing_key").length,
      missing_code: tools.filter((tool) => tool.status === "missing_code").length,
      blocked: tools.filter((tool) => tool.status === "blocked").length,
      executor_ready: tools.filter((tool) => tool.execution_enabled).length,
    },
    tools,
  };
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }

  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  }

  return JSON.stringify(value ?? null);
}

function buildAgiActionIdempotencyKey(input: {
  project_id: string;
  agi_id: string;
  tool_key?: string | null;
  action_type: string;
  title: string;
  payload?: JsonObject;
}): string {
  const source = stableJson({
    project_id: input.project_id,
    agi_id: requireCanonicalAgiId(input.agi_id),
    tool_key: input.tool_key ?? null,
    action_type: input.action_type,
    title: input.title,
    payload: input.payload ?? {},
  });

  return `agi_action:${createHash("sha256").update(source).digest("hex")}`;
}

function getAdminSupabase() {
  return createAdminSupabase();
}

async function safeCount(
  sb: ReturnType<typeof createAdminSupabase>,
  table: string,
  project_id: string,
): Promise<{ count: number; ok: boolean; error?: string }> {
  const { count, error } = await sb
    .from(table)
    .select("*", { count: "exact", head: true })
    .eq("project_id", project_id);
  if (error) return { count: 0, ok: false, error: error.message };
  return { count: count ?? 0, ok: true };
}

function nonCanonicalAliases(): string[] {
  return Object.keys(HOCKER_AGI_ALIASES).filter((alias) => {
    const normalized = alias.replace(/-/g, "_");
    return !HOCKER_AGI_IDS.includes(normalized as (typeof HOCKER_AGI_IDS)[number]);
  });
}

export async function syncAgiRuntimeCatalog(
  project_id: string,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const sb = getAdminSupabase();
    const now = new Date().toISOString();
    const tools = getRuntimeToolCatalog();
    const { data: gatewayChecks, error: gatewayCheckError } = await sb
      .from("agi_integration_checks")
      .select("status,configured,last_checked_at")
      .eq("project_id", project_id)
      .eq("tool_key", "ai_gateway")
      .order("last_checked_at", { ascending: false })
      .limit(1);
    if (gatewayCheckError) throw gatewayCheckError;

    const gatewayHealthy =
      gatewayChecks?.[0]?.status === "healthy" &&
      gatewayChecks?.[0]?.configured === true;
    const effectiveTools = tools.map((tool) =>
      tool.tool_key === "ai_gateway" && gatewayHealthy
        ? {
            ...tool,
            status: "connected" as const,
            status_label: "Conectado" as const,
            status_hint: "Inferencia real verificada y registrada en agi_integration_checks.",
            execution_enabled: true,
          }
        : tool,
    );
    const agents = canonicalAgentRows(project_id, now);
    const canonRows = HOCKER_AGI_CANON.map((agi) => ({
      id: agi.id,
      name: agi.name,
      description: agi.role,
      version: HOCKER_AGI_CANON_VERSION,
      tags: [agi.domain, ...agi.modules],
      meta: canonicalAgiMeta(agi),
    }));

    const toolRows = effectiveTools.map((tool) => ({
      tool_key: tool.tool_key,
      name: tool.name,
      provider: tool.provider,
      category: tool.category,
      status: tool.status,
      requires_secret_keys: [
        ...tool.required_env,
        ...(tool.env_groups ?? []).flatMap((group) => group.any_of),
      ],
      supports_read: tool.supports_read,
      supports_write: tool.supports_write,
      supports_realtime: tool.supports_realtime,
      meta: {
        safe_note: tool.safe_note,
        optional_env: tool.optional_env ?? [],
        env_groups: tool.env_groups ?? [],
        env_present: tool.env_present,
        missing_env: tool.missing_env,
        missing_groups: tool.missing_groups,
        status_label: tool.status_label,
        status_hint: tool.status_hint,
        implementation_status: tool.implementation_status,
        execution_enabled: tool.execution_enabled,
        owner_gate_required: tool.owner_gate_required,
        dry_run_first: tool.dry_run_first,
        next_step: tool.next_step,
      },
      created_at: now,
      updated_at: now,
    }));

    const toolByKey = new Map(effectiveTools.map((tool) => [tool.tool_key, tool]));
    const agentTools = agents.flatMap((agent) =>
      agiToolKeys(requireCanonicalAgiId(agent.agi_id)).map((tool_key) => {
        const tool = toolByKey.get(tool_key);
        const boundedInfra = project_id === "hocker-one" && requireCanonicalAgiId(agent.agi_id) === "hostia" && (tool_key === "vercel" || tool_key === "cloudflare");
        // Bounded infrastructure must not be executable through the general catalog.
        const planned = requireCanonicalAgiId(agent.agi_id) === "shadows" || boundedInfra;

        return {
          project_id,
          agi_id: requireCanonicalAgiId(agent.agi_id),
          tool_key,
          permission_level: agent.agi_id === "nova" ? "admin_guarded" : "read_guarded",
          enabled: Boolean(tool?.execution_enabled && !planned),
          policy: {
            owner_gate_required: boundedInfra ? true : tool?.owner_gate_required ?? true,
            dry_run_first: tool?.dry_run_first ?? true,
            writes_blocked_by_default: true,
            normalized_status: tool?.status ?? "missing_code",
            implementation_status: tool?.implementation_status ?? "missing_code",
            execution_enabled: boundedInfra ? false : tool?.execution_enabled ?? false,
            next_step: tool?.next_step ?? "Registrar herramienta.",
          },
          created_at: now,
          updated_at: now,
        };
      }),
    );

    const aliases = nonCanonicalAliases();
    if (aliases.length > 0) {
      const aliasTools = await sb
        .from("agi_agent_tools")
        .delete()
        .eq("project_id", project_id)
        .in("agi_id", aliases);
      if (aliasTools.error) throw aliasTools.error;

      const aliasAgents = await sb
        .from("agi_agents")
        .delete()
        .eq("project_id", project_id)
        .in("agi_id", aliases);
      if (aliasAgents.error) throw aliasAgents.error;
    }

    const canon = await sb.from("agis").upsert(canonRows, { onConflict: "id" });
    if (canon.error) throw canon.error;

    const a = await sb.from("agi_agents").upsert(agents, { onConflict: "project_id,agi_id" });
    if (a.error) throw a.error;

    const t = await sb.from("agi_tools").upsert(toolRows, { onConflict: "tool_key" });
    if (t.error) throw t.error;

    // Do not overwrite a scope-specific operator grant or revocation during catalog sync.
    // Initialize missing HOSTIA rows disabled; any later scoped grant must be explicit.
    const isBoundedInfra = (row: (typeof agentTools)[number]) =>
      row.project_id === "hocker-one" && row.agi_id === "hostia" && (row.tool_key === "vercel" || row.tool_key === "cloudflare");
    const ordinaryAssignments = agentTools.filter(row=>!isBoundedInfra(row));
    const boundedAssignments = agentTools.filter(isBoundedInfra);
    const at = await sb
      .from("agi_agent_tools")
      .upsert(ordinaryAssignments, { onConflict: "project_id,agi_id,tool_key" });
    if (at.error) throw at.error;
    if (boundedAssignments.length) {
      const scoped = await sb.from("agi_agent_tools").upsert(boundedAssignments, {
        onConflict: "project_id,agi_id,tool_key", ignoreDuplicates: true,
      });
      if (scoped.error) throw scoped.error;
    }

    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "No se pudo sincronizar el runtime AGI.",
    };
  }
}

export async function getAgiRuntimeSummary(project_id: string) {
  const toolSummary = getRuntimeToolSummary();
  const tools = toolSummary.tools;
  const sync = await syncAgiRuntimeCatalog(project_id);

  try {
    const sb = getAdminSupabase();
    const [agents, tasks, runs, actions, feedback, threads] = await Promise.all([
      safeCount(sb, "agi_agents", project_id),
      safeCount(sb, "agi_tasks", project_id),
      safeCount(sb, "agi_runs", project_id),
      safeCount(sb, "agi_action_queue", project_id),
      safeCount(sb, "agi_feedback", project_id),
      safeCount(sb, "agi_chat_threads", project_id),
    ]);

    const { data: recentActions } = await sb
      .from("agi_action_queue")
      .select("id,agi_id,tool_key,action_type,title,status,risk_level,dry_run,created_at")
      .eq("project_id", project_id)
      .order("created_at", { ascending: false })
      .limit(8);

    return {
      ok: true,
      project_id,
      canon_version: HOCKER_AGI_CANON_VERSION,
      checked_at: new Date().toISOString(),
      schema_ready: [agents, tasks, runs, actions, feedback, threads].every((item) => item.ok),
      catalog_synced: sync.ok,
      sync_error: sync.error ?? null,
      counts: {
        agents: agents.count || HOCKER_AGI_CANON.length,
        canonical_agents_expected: HOCKER_AGI_CANON.length,
        tasks: tasks.count,
        runs: runs.count,
        actions: actions.count,
        feedback: feedback.count,
        threads: threads.count,
        tools_total: toolSummary.counts.total,
        tools_configured: toolSummary.counts.connected,
        tools_connected: toolSummary.counts.connected,
        tools_executor_ready: toolSummary.counts.executor_ready,
        tools_partial: toolSummary.counts.partial,
        tools_missing_key: toolSummary.counts.missing_key,
        tools_missing_code: toolSummary.counts.missing_code,
        tools_blocked: toolSummary.counts.blocked,
        tools_missing:
          toolSummary.counts.missing_key +
          toolSummary.counts.missing_code +
          toolSummary.counts.blocked,
      },
      integrations: tools.map((tool) => ({
        tool_key: tool.tool_key,
        name: tool.name,
        provider: tool.provider,
        category: tool.category,
        status: tool.status,
        status_label: tool.status_label,
        status_hint: tool.status_hint,
        supports_read: tool.supports_read,
        supports_write: tool.supports_write,
        supports_realtime: tool.supports_realtime,
        configured_env_count: tool.configured_env_count,
        env_present: tool.env_present,
        missing_env: tool.missing_env,
        missing_groups: tool.missing_groups,
        safe_note: tool.safe_note,
        next_step: tool.next_step,
        implementation_status: tool.implementation_status,
        execution_enabled: tool.execution_enabled,
      })),
      recent_actions: recentActions ?? [],
      message: sync.ok
        ? "Canon de 16 AGIs sincronizado. Sólo se habilitan herramientas con credenciales y executor verificado."
        : "El canon está definido, pero la sincronización de Supabase falló.",
    };
  } catch (error) {
    return {
      ok: false,
      project_id,
      canon_version: HOCKER_AGI_CANON_VERSION,
      checked_at: new Date().toISOString(),
      schema_ready: false,
      catalog_synced: sync.ok,
      sync_error: sync.error ?? null,
      counts: {
        agents: HOCKER_AGI_CANON.length,
        canonical_agents_expected: HOCKER_AGI_CANON.length,
        tasks: 0,
        runs: 0,
        actions: 0,
        feedback: 0,
        threads: 0,
        tools_total: toolSummary.counts.total,
        tools_configured: toolSummary.counts.connected,
        tools_connected: toolSummary.counts.connected,
        tools_executor_ready: toolSummary.counts.executor_ready,
        tools_partial: toolSummary.counts.partial,
        tools_missing_key: toolSummary.counts.missing_key,
        tools_missing_code: toolSummary.counts.missing_code,
        tools_blocked: toolSummary.counts.blocked,
        tools_missing:
          toolSummary.counts.missing_key +
          toolSummary.counts.missing_code +
          toolSummary.counts.blocked,
      },
      integrations: tools,
      recent_actions: [],
      message: error instanceof Error ? error.message : "No se pudo leer el runtime AGI.",
    };
  }
}

export async function enqueueAgiAction(input: {
  project_id: string;
  agi_id: string;
  tool_key?: string | null;
  action_type: string;
  title: string;
  payload?: JsonObject;
  risk_level?: string;
  dry_run?: boolean;
  requires_approval?: boolean;
  created_by?: string | null;
}) {
  const agiId = requireCanonicalAgiId(input.agi_id);
  if (agiId === "shadows") {
    throw new Error("SHADOWS_ACTION_BLOCKED_UNTIL_EPHEMERAL_SANDBOX");
  }
  const sb = getAdminSupabase();

  const dryRun = input.dry_run ?? true;
  const requiresApproval = input.requires_approval ?? true;
  const status = requiresApproval ? "needs_approval" : dryRun ? "dry_run_queued" : "queued";
  const normalizedInput = { ...input, agi_id: agiId };
  const idempotencyKey = buildAgiActionIdempotencyKey(normalizedInput);

  const existing = await sb
    .from("agi_action_queue")
    .select("*")
    .eq("project_id", input.project_id)
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();

  if (existing.error) throw new Error(existing.error.message);
  if (existing.data) return existing.data;

  const row = {
    project_id: input.project_id,
    agi_id: agiId,
    tool_key: input.tool_key ?? null,
    action_type: input.action_type,
    title: input.title,
    payload: input.payload ?? {},
    risk_level: input.risk_level ?? "medium",
    dry_run: dryRun,
    requires_approval: requiresApproval,
    status,
    created_by: input.created_by ?? null,
    idempotency_key: idempotencyKey,
    attempt_count: 0,
    max_attempts: 3,
  };

  const { data, error } = await sb.from("agi_action_queue").insert(row).select("*").single();

  if (error) {
    const duplicate = await sb
      .from("agi_action_queue")
      .select("*")
      .eq("project_id", input.project_id)
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();

    if (!duplicate.error && duplicate.data) return duplicate.data;
    throw new Error(error.message);
  }

  if (!data) throw new Error("No se pudo crear acción AGI.");
  return data;
}
