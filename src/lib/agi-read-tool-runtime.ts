import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AGI_CERTIFICATION_VERSION, AGI_TOOL_EVAL_VERSION } from "@/lib/agi-certification";
import { executeGitHubReadOperation } from "@/lib/github-runtime-executor";
import { requireOperationalAgiId } from "@/lib/hocker-agi-operational";
import { createAdminSupabase, getAdminSupabaseUrl } from "@/lib/supabase-admin";

import { HOSTIA_INFRA_TOOLS, assertBoundedInfrastructureAssignment, readBoundedInfrastructure, type HostiaInfraTool, type HostiaInfrastructureObservation } from "./hostia-infra-observation.ts";
export type { HostiaInfrastructureObservation } from "./hostia-infra-observation.ts";

import { assertHealthGrant, probePublicService, type HostiaHealthObservation } from "./hostia-public-health.ts";
export type { HostiaHealthObservation } from "./hostia-public-health.ts";

type UntypedSupabase = SupabaseClient<any, "public", any>;
type JsonRecord = Record<string, unknown>;

export const SUPPORTED_READ_TOOL_KEYS = ["supabase", "github"] as const;
export type SupportedReadToolKey = (typeof SUPPORTED_READ_TOOL_KEYS)[number];
const READABLE_PERMISSION_LEVELS = new Set(["read_guarded", "admin_guarded"]);

export type AgiReadToolProbeResult = {
  ok: true;
  project_id: "hocker-one";
  agi_id: string;
  tool_key: SupportedReadToolKey;
  mode: "read_only";
  passed: true;
  external_writes_executed: false;
  evidence_ref: string;
  checked_at: string;
  summary: Record<string, string | boolean | null>;
};

function db(): UntypedSupabase {
  return createAdminSupabase() as unknown as UntypedSupabase;
}

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};
}

function sha256(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function parsePolicy(value: unknown): JsonRecord {
  return asRecord(value);
}

function assertExecutorReady(policyValue: unknown): void {
  const policy = parsePolicy(policyValue);
  const normalized_status = String(policy.normalized_status ?? "");
  const implementation_status = String(policy.implementation_status ?? "");
  const execution_enabled = policy.execution_enabled === true;
  if (
    normalized_status !== "connected"
    || implementation_status !== "executor_ready"
    || !execution_enabled
  ) {
    throw new Error("AGI_TOOL_ASSIGNMENT_NOT_EXECUTOR_READY");
  }
}

async function loadEffectiveAssignment(projectId: string, agiId: string, toolKey: string, signal?: AbortSignal) {
  const query = db()
    .from("agi_agent_tools")
    .select("agi_id,tool_key,enabled,permission_level,policy")
    .eq("project_id", projectId)
    .eq("agi_id", agiId)
    .eq("tool_key", toolKey)
    .eq("enabled", true);
  const { data, error } = await (signal ? query.abortSignal(signal) : query).maybeSingle();

  if (error) throw new Error("AGI_TOOL_ASSIGNMENT_LOOKUP_FAILED");
  if (!data) throw new Error("AGI_TOOL_NOT_ASSIGNED");
  if (!READABLE_PERMISSION_LEVELS.has(String(data.permission_level ?? ""))) {
    throw new Error("AGI_TOOL_ASSIGNMENT_NOT_READABLE");
  }
  assertExecutorReady(data.policy);
  return data;
}

async function probeSupabase(projectId: string, agiId: string, signal?: AbortSignal) {
  const query = db()
    .from("agi_agents")
    .select("agi_id,status,autonomy_level,allow_actions")
    .eq("project_id", projectId)
    .eq("agi_id", agiId);
  const { data, error } = await (signal ? query.abortSignal(signal) : query).maybeSingle();

  if (error) throw new Error("AGI_SUPABASE_READ_PROBE_FAILED");
  if (!data) throw new Error("AGI_SUPABASE_PROFILE_NOT_FOUND");

  return {
    provider: "Supabase",
    profile_found: true,
    status: String(data.status ?? "unknown"),
    autonomy: String(data.autonomy_level ?? "unknown"),
    actions_guarded: data.allow_actions === false,
  };
}

async function probeGitHub(signal?: AbortSignal) {
  const result = asRecord(await executeGitHubReadOperation("get_repo", {
    repository: "HockerAGI/hocker.one",
  }, signal));

  if (String(result.repository ?? "") !== "HockerAGI/hocker.one") {
    throw new Error("AGI_GITHUB_READ_PROBE_MISMATCH");
  }

  return {
    provider: "GitHub",
    repo_found: true,
    default_branch: String(result.default_branch ?? "unknown"),
    private: result.private === true,
    pushed_at: typeof result.pushed_at === "string" ? result.pushed_at : null,
  };
}

/** Operational observation, not an AGI certification or another feedback record. */
export type HostiaReadObservation = {
  tool_key: SupportedReadToolKey;
  source_url: string;
  checked_at: string;
  summary: Record<string, string | boolean | null>;
  scope: "hostia_repo_metadata" | "hostia_profile_metadata";
};

function hostiaInspectionSource(): URL {
  const source = new URL(getAdminSupabaseUrl());
  if (source.origin !== "https://yvuibbcuntqpyqiuqggd.supabase.co" || source.pathname !== "/" || source.search || source.hash || source.username || source.password) {
    throw new Error("AGI_SUPABASE_READ_PROBE_FAILED");
  }
  return source;
}

export async function assertHostiaInspectionAssignments(): Promise<void> {
  hostiaInspectionSource();
  for (const tool of SUPPORTED_READ_TOOL_KEYS) {
    const assignment = await loadEffectiveAssignment("hocker-one","hostia",tool,AbortSignal.timeout(5000));
    if (assignment.permission_level !== "read_guarded") throw new Error("AGI_TOOL_ASSIGNMENT_NOT_READABLE");
  }
}

/** Use the existing fixed probes, but do not repeat certification or write feedback. */
export async function readHostiaAssignedObservation(tool: SupportedReadToolKey): Promise<HostiaReadObservation> {
  if (!SUPPORTED_READ_TOOL_KEYS.includes(tool)) throw new Error("AGI_TOOL_READ_PROBE_NOT_SUPPORTED");
  const source = hostiaInspectionSource();
  const assignment = await loadEffectiveAssignment("hocker-one","hostia",tool,AbortSignal.timeout(5000));
  if (assignment.permission_level !== "read_guarded") throw new Error("AGI_TOOL_ASSIGNMENT_NOT_READABLE");
  if (tool === "github") {
    const observed = await probeGitHub(AbortSignal.timeout(15000));
    if (!/^[A-Za-z0-9._/-]{1,100}$/.test(observed.default_branch) ||
      typeof observed.private !== "boolean" ||
      (observed.pushed_at !== null && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(observed.pushed_at))) {
      throw new Error("AGI_GITHUB_READ_PROBE_MISMATCH");
    }
    return {tool_key:tool,source_url:"https://api.github.com/repos/HockerAGI/hocker.one",
      checked_at:new Date().toISOString(),scope:"hostia_repo_metadata",summary:observed};
  }
  const observed = await probeSupabase("hocker-one","hostia",AbortSignal.timeout(5000));
  if (observed.actions_guarded !== true || !/^[A-Za-z0-9 _-]{1,50}$/.test(observed.status) ||
      !/^[A-Za-z0-9 _-]{1,50}$/.test(observed.autonomy)) throw new Error("AGI_SUPABASE_READ_PROBE_FAILED");
  return {tool_key:tool,source_url:source.origin+"/rest/v1/agi_agents",
    checked_at:new Date().toISOString(),scope:"hostia_profile_metadata",summary:observed};
}

// Read the exact canonical row for this special scope; no general assignment is opened.
async function loadHostiaInfraAssignment(tool: HostiaInfraTool, health = false) {
  hostiaInspectionSource();
  if (!HOSTIA_INFRA_TOOLS.includes(tool)) throw new Error("HOSTIA_INFRA_SCOPE_INVALID");
  const {data,error} = await db().from("agi_agent_tools")
    .select("project_id,agi_id,tool_key,enabled,permission_level,policy")
    .eq("project_id","hocker-one").eq("agi_id","hostia").eq("tool_key",tool)
    .eq("enabled",false).abortSignal(AbortSignal.timeout(5000)).maybeSingle();
  if (error || !data) throw new Error("HOSTIA_INFRA_ASSIGNMENT_UNAVAILABLE");
  if (health) assertHealthGrant(tool,data);
  else assertBoundedInfrastructureAssignment(tool,data);
  return data;
}

export async function assertHostiaInfrastructureAssignments(): Promise<void> {
  for (const tool of HOSTIA_INFRA_TOOLS) await loadHostiaInfraAssignment(tool);
}

export async function readHostiaInfrastructureObservation(tool: HostiaInfraTool): Promise<HostiaInfrastructureObservation> {
  return readBoundedInfrastructure(tool, await loadHostiaInfraAssignment(tool));
}

export async function assertHostiaHealthAssignments(): Promise<void> {
  for (const tool of HOSTIA_INFRA_TOOLS) await loadHostiaInfraAssignment(tool,true);
}

export async function readHostiaHealthObservation(tool: HostiaInfraTool): Promise<HostiaHealthObservation> {
  const row=await loadHostiaInfraAssignment(tool,true);
  assertHealthGrant(tool,row);
  return probePublicService(tool);
}

export async function runAgiReadOnlyToolProbe(input: {
  agi_id: string;
  tool_key: string;
  actor_user_id: string;
}): Promise<AgiReadToolProbeResult> {
  const projectId = "hocker-one" as const;
  const agiId = requireOperationalAgiId(input.agi_id);
  const toolKey = String(input.tool_key).trim().toLowerCase();

  if (toolKey === "ai_gateway") {
    throw new Error("AI_GATEWAY_ALREADY_COVERED_BY_AGI_EVAL");
  }
  if (!SUPPORTED_READ_TOOL_KEYS.includes(toolKey as SupportedReadToolKey)) {
    throw new Error("AGI_TOOL_READ_PROBE_NOT_SUPPORTED");
  }

  await loadEffectiveAssignment(projectId, agiId, toolKey);

  const checkedAt = new Date().toISOString();
  const summary = toolKey === "supabase"
    ? await probeSupabase(projectId, agiId)
    : await probeGitHub();
  const evidenceHash = sha256({
    certification_version: AGI_CERTIFICATION_VERSION,
    project_id: projectId,
    agi_id: agiId,
    tool_key: toolKey,
    mode: "read_only",
    checked_at: checkedAt,
    summary,
    external_writes_executed: false,
  });
  const evidence_ref = `agi-tool-eval:${AGI_CERTIFICATION_VERSION}:${AGI_TOOL_EVAL_VERSION}:${agiId}:${toolKey}:${evidenceHash}`;

  const payload = {
    certification_version: AGI_CERTIFICATION_VERSION,
    tool_eval_version: AGI_TOOL_EVAL_VERSION,
    tool_key: toolKey,
    passed: true,
    mode: "read_only",
    external_writes_executed: false,
    evidence_ref,
    evidence_hash: evidenceHash,
    checked_at: checkedAt,
  };

  const { error: feedbackError } = await db().from("agi_feedback").insert({
    project_id: projectId,
    agi_id: agiId,
    feedback_type: "agi_tool_eval_result",
    message: `${toolKey} read-only runtime probe passed.`,
    payload,
    created_by: input.actor_user_id,
  });
  if (feedbackError) throw new Error("AGI_TOOL_EVIDENCE_WRITE_FAILED");

  return {
    ok: true,
    project_id: projectId,
    agi_id: agiId,
    tool_key: toolKey as SupportedReadToolKey,
    mode: "read_only",
    passed: true,
    external_writes_executed: false,
    evidence_ref,
    checked_at: checkedAt,
    summary,
  };
}
