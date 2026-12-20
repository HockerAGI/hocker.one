import { CF_FREE_ACCOUNT, CF_FREE_MODEL } from "./cloudflare-zero-credit-policy.ts";
import { probeCloudflareWorkersAiReadiness } from "./cloudflare-workers-ai-readiness.ts";

// Narrow, production-only observation. Never make general Vercel/Cloudflare assignments executable.
export const HOSTIA_INFRA_TOOLS = ["vercel", "cloudflare"] as const;
export type HostiaInfraTool = typeof HOSTIA_INFRA_TOOLS[number];
export type HostiaInfrastructureObservation = {
  tool_key: HostiaInfraTool;
  source_url: string;
  checked_at: string;
  scope: "hostia_vercel_production_alias" | "hostia_cloudflare_workers_ai_catalog";
  summary: Record<string, string | boolean | null>;
};
const PROJECT_ID = "prj_QoUSRUZj4LQmB3qoRF3bnoFOFQPz";
const TEAM_ID = "team_nEtACFYtjltFLERznYyZ40pK";
const ALIAS = "hockerone.vercel.app";
const DEPLOYMENT_ID = /^dpl_[A-Za-z0-9]{1,80}$/;
const STATES = new Set(["READY","ERROR","CANCELED","QUEUED","BUILDING","INITIALIZING"]);
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function hostiaInfraGrant(tool: HostiaInfraTool) {
  if (!HOSTIA_INFRA_TOOLS.includes(tool)) throw new Error("HOSTIA_INFRA_SCOPE_INVALID");
  return {
    version: "hostia-infra-v1",
    scope: tool === "vercel" ? "vercel_production_alias" : "cloudflare_workers_ai_catalog",
    enabled: true,
    owner_confirmation_required: true,
    external_writes: false,
  };
}
export function assertBoundedInfrastructureAssignment(tool: HostiaInfraTool, assignment: unknown, env: NodeJS.ProcessEnv = process.env) {
  const expected = hostiaInfraGrant(tool);
  const row = record(assignment);
  const policy = record(row.policy), grant = record(policy.bounded_observation);
  if (env.VERCEL_ENV !== "production" || env.AGI_FREE_NOVA_HOSTIA_CHAT_INFRA_ENABLED !== "true" ||
      row.project_id !== "hocker-one" || row.agi_id !== "hostia" || row.tool_key !== tool ||
      row.enabled !== false || row.permission_level !== "read_guarded" ||
      policy.execution_enabled !== false || policy.owner_gate_required !== true || policy.writes_blocked_by_default !== true ||
      Object.keys(grant).length !== Object.keys(expected).length ||
      !Object.entries(expected).every(([key,value]) => grant[key] === value)) {
    throw new Error("HOSTIA_INFRA_SCOPE_NOT_AUTHORIZED");
  }
}

export async function readBoundedInfrastructure(tool: HostiaInfraTool, assignment: unknown, env: NodeJS.ProcessEnv = process.env, fetcher: typeof fetch = fetch): Promise<HostiaInfrastructureObservation> {
  assertBoundedInfrastructureAssignment(tool, assignment, env);
  if (tool === "cloudflare") {
    const result = await probeCloudflareWorkersAiReadiness(env, fetcher);
    if (!result.verified_read || result.model !== CF_FREE_MODEL) throw new Error("HOSTIA_CLOUDFLARE_CATALOG_UNCONFIRMED");
    return {tool_key:tool,scope:"hostia_cloudflare_workers_ai_catalog",source_url:"https://api.cloudflare.com/client/v4/accounts/"+CF_FREE_ACCOUNT+"/ai/models/search",checked_at:new Date().toISOString(),
      summary:{model:result.model,model_listed:true,inference_verified:false,billing_verified:false,worker_health_verified:false,dns_verified:false}};
  }
  const token = String(env.VERCEL_TOKEN ?? "").trim();
  if (!token) throw new Error("HOSTIA_VERCEL_NOT_CONFIGURED");
  // Both endpoints are fixed respectively narrowed by the validated identifier; no caller-controlled URL or query.
  const aliasUrl = "https://api.vercel.com/v4/aliases/"+ALIAS+"?"+new URLSearchParams({projectId:PROJECT_ID,teamId:TEAM_ID});
  const read = async (url: string) => {
    try {
      const response = await fetcher(url,{method:"GET",cache:"no-store",redirect:"error",headers:{Accept:"application/json",Authorization:"Bearer "+token},signal:AbortSignal.timeout(7000)});
      if (!response.ok) throw new Error("response");
      return record(await response.json());
    } catch { throw new Error("HOSTIA_VERCEL_READ_UNCONFIRMED"); }
  };
  const alias = await read(aliasUrl);
  const id = alias.deploymentId;
  if (alias.alias !== ALIAS || alias.projectId !== PROJECT_ID ||
      typeof id !== "string" || !DEPLOYMENT_ID.test(id) ||
      record(alias.deployment).id !== id || alias.redirect != null || alias.deletedAt != null) throw new Error("HOSTIA_VERCEL_ALIAS_MISMATCH");
  const deployment = await read("https://api.vercel.com/v13/deployments/"+id+"?"+new URLSearchParams({teamId:TEAM_ID}));
  const project = record(deployment.project);
  const meta = record(deployment.meta);
  const state = deployment.readyState;
  if ((deployment.id ?? deployment.uid) !== id || (deployment.id !== undefined && deployment.id !== id) ||
      (deployment.uid !== undefined && deployment.uid !== id) ||
      (deployment.projectId ?? project.id) !== PROJECT_ID ||
      (deployment.projectId !== undefined && deployment.projectId !== PROJECT_ID) ||
      (project.id !== undefined && project.id !== PROJECT_ID) ||
      deployment.target !== "production" || meta.githubCommitRef !== "main" ||
      typeof meta.githubCommitSha !== "string" || !/^[a-f0-9]{40}$/.test(meta.githubCommitSha) ||
      typeof state !== "string" || !STATES.has(state)) throw new Error("HOSTIA_VERCEL_DEPLOYMENT_MISMATCH");
  return {tool_key:tool,scope:"hostia_vercel_production_alias",source_url:"https://"+ALIAS,checked_at:new Date().toISOString(),
    summary:{production_alias:ALIAS,project_id:PROJECT_ID,deployment_id:id,deployment_state:state,source_commit:meta.githubCommitSha,uptime_verified:false,endpoints_verified:false}};
}
