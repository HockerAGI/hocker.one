import { createHash } from "node:crypto";
import { deploymentIdFromRestRow } from "@/lib/vercel-deployment-id";

import { getAgiCertificationSnapshot } from "@/lib/agi-certification";
import { assessGithubInventory } from "@/lib/github-continuity-inventory";
import { createContextBridgeCheckpoint } from "@/lib/context-bridge";
import { createAdminSupabase } from "@/lib/supabase-admin";
import {
  getVercelDeploymentById,
  getVercelProductionAlias,
  hasVercelRuntimeToken,
  listVercelDeployments,
} from "@/lib/vercel-runtime-executor";

const PROJECT_ID = "hocker-one";
const DEFAULT_GITHUB_OWNER = "HockerAGI";
const FOCUS_REPOSITORIES = new Set(["hocker.one", "nova.agi", "hocker-node-agent"]);
// Existing production project; the Vercel REST client uses already configured
// server-only VERCEL_TOKEN and VERCEL_TEAM_ID. No new provider or credentials.
const HOCKER_ONE_VERCEL_PROJECT_ID = "prj_QoUSRUZj4LQmB3qoRF3bnoFOFQPz";

type GithubRepository = {
  id: number;
  name: string;
  full_name: string;
  private: boolean;
  visibility?: string;
  archived: boolean;
  default_branch: string;
  pushed_at?: string | null;
  updated_at?: string | null;
  html_url?: string;
  owner?: { login?: string };
};

type GithubRef = {
  object?: { sha?: string };
};

type GithubPull = {
  number: number;
  title?: string;
  draft?: boolean;
  updated_at?: string;
  head?: { sha?: string; ref?: string };
  base?: { ref?: string };
};

type RepositorySnapshot = {
  id: number;
  name: string;
  full_name: string;
  visibility: string;
  archived: boolean;
  default_branch: string;
  head_sha: string | null;
  pushed_at: string | null;
  updated_at: string | null;
};

type ContinuitySourceResult = {
  source: "github" | "supabase" | "vercel";
  ok: boolean;
  revision?: string;
  checkpoint_id?: string | null;
  error?: string;
};

export type ProjectContinuityResult = {
  ok: boolean;
  reconciled_at: string;
  sources: ContinuitySourceResult[];
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function sha256(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function githubToken(): string {
  const token = process.env.HOCKER_GITHUB_TOKEN ?? process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  if (!token) throw new Error("github_continuity_token_missing");
  return token;
}

async function githubRequest<T>(path: string): Promise<T> {
  const response = await fetch(`https://api.github.com${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${githubToken()}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "hocker-one-continuity/1.0",
    },
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(`github_continuity_http_${response.status}`);
  }

  return (await response.json()) as T;
}

async function listOwnerRepositories(owner: string): Promise<GithubRepository[]> {
  const all: GithubRepository[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const batch = await githubRequest<GithubRepository[]>(
      `/user/repos?affiliation=owner&visibility=all&sort=full_name&direction=asc&per_page=100&page=${page}`,
    );
    all.push(...batch.filter((repo) => repo.owner?.login === owner));
    if (batch.length < 100) break;
  }
  return all;
}

async function readRepositoryHead(owner: string, repository: GithubRepository): Promise<string | null> {
  try {
    const ref = await githubRequest<GithubRef>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository.name)}/git/ref/heads/${encodeURIComponent(repository.default_branch)}`,
    );
    return ref.object?.sha ?? null;
  } catch {
    return null;
  }
}

async function listOpenPulls(owner: string, repository: string): Promise<GithubPull[]> {
  return githubRequest<GithubPull[]>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/pulls?state=open&per_page=100&sort=updated&direction=desc`,
  );
}

function previousRepositorySnapshots(cursor: unknown): RepositorySnapshot[] {
  const repositories = asRecord(cursor).repositories;
  if (!Array.isArray(repositories)) return [];
  return repositories
    .map((value) => asRecord(value))
    .filter((value) => typeof value.id === "number" && typeof value.full_name === "string")
    .map((value) => ({
      id: Number(value.id),
      name: String(value.name ?? ""),
      full_name: String(value.full_name),
      visibility: String(value.visibility ?? "unknown"),
      archived: value.archived === true,
      default_branch: String(value.default_branch ?? "main"),
      head_sha: typeof value.head_sha === "string" ? value.head_sha : null,
      pushed_at: typeof value.pushed_at === "string" ? value.pushed_at : null,
      updated_at: typeof value.updated_at === "string" ? value.updated_at : null,
    }));
}

function lifecycleDelta(previous: RepositorySnapshot[], current: RepositorySnapshot[]) {
  if (previous.length === 0) {
    return { baseline: true, added: [], removed: [], renamed: [], changed: [] };
  }

  const before = new Map(previous.map((repo) => [repo.id, repo]));
  const after = new Map(current.map((repo) => [repo.id, repo]));
  const added = current.filter((repo) => !before.has(repo.id)).map((repo) => repo.full_name);
  const removed = previous.filter((repo) => !after.has(repo.id)).map((repo) => repo.full_name);
  const renamed: Array<{ from: string; to: string }> = [];
  const changed: string[] = [];

  for (const repo of current) {
    const old = before.get(repo.id);
    if (!old) continue;
    if (old.full_name !== repo.full_name) renamed.push({ from: old.full_name, to: repo.full_name });
    if (
      old.head_sha !== repo.head_sha
      || old.archived !== repo.archived
      || old.pushed_at !== repo.pushed_at
    ) {
      changed.push(repo.full_name);
    }
  }

  return { baseline: false, added, removed, renamed, changed };
}

async function latestGithubCursor(): Promise<unknown> {
  const supabase = createAdminSupabase();
  const { data, error } = await supabase
    .from("context_bridge_checkpoints")
    .select("cursor")
    .eq("project_id", PROJECT_ID)
    .eq("source_id", "github.ecosystem")
    .order("observed_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data?.cursor ?? {};
}

async function reconcileGithub(): Promise<ContinuitySourceResult> {
  const owner = process.env.GITHUB_OWNER ?? DEFAULT_GITHUB_OWNER;
  const repositories = await listOwnerRepositories(owner);
  const snapshots: RepositorySnapshot[] = await Promise.all(
    repositories.map(async (repo) => ({
      id: repo.id,
      name: repo.name,
      full_name: repo.full_name,
      visibility: repo.visibility ?? (repo.private ? "private" : "public"),
      archived: repo.archived,
      default_branch: repo.default_branch,
      head_sha: await readRepositoryHead(owner, repo),
      pushed_at: repo.pushed_at ?? null,
      updated_at: repo.updated_at ?? null,
    })),
  );
  snapshots.sort((left, right) => left.full_name.localeCompare(right.full_name));

  const focus = Object.fromEntries(
    await Promise.all(
      snapshots
        .filter((repo) => FOCUS_REPOSITORIES.has(repo.name))
        .map(async (repo) => {
          const pulls = await listOpenPulls(owner, repo.name);
          return [repo.name, {
            head_sha: repo.head_sha,
            open_prs: pulls.map((pull) => ({
              number: pull.number,
              title: pull.title ?? "",
              draft: pull.draft === true,
              head_sha: pull.head?.sha ?? null,
              head_ref: pull.head?.ref ?? null,
              base_ref: pull.base?.ref ?? null,
              updated_at: pull.updated_at ?? null,
            })),
          }] as const;
        }),
    ),
  );

  const previous = previousRepositorySnapshots(await latestGithubCursor());
  const lifecycle = lifecycleDelta(previous, snapshots);
  const revision = sha256({ repositories: snapshots, focus });
  const openItems: string[] = [];
  if (lifecycle.removed.length > 0) {
    openItems.push(`Verificar que la desaparición de repos sea intencional: ${lifecycle.removed.join(", ")}`);
  }
  const inventory = assessGithubInventory(snapshots, FOCUS_REPOSITORIES);
  if (inventory.unverifiedHeads.length > 0) {
    openItems.push("Hay repositorios cuyo SHA de la rama por defecto no pudo verificarse: " + inventory.unverifiedHeads.join(", "));
  }
  if (inventory.missingCore.length > 0) {
    openItems.push("Repositorios core ausentes o duplicados en el inventario: " + inventory.missingCore.join(", "));
  }

  const checkpoint = await createContextBridgeCheckpoint({
    project_id: PROJECT_ID,
    source_id: "github.ecosystem",
    provider: "github",
    observed_at: new Date().toISOString(),
    source_kind: "git_code",
    external_ref: `github://${owner}/repositories`,
    source_revision: revision,
    summary: `Inventario GitHub reconciliado: ${snapshots.length} repositorios. Cambios desde el checkpoint anterior: +${lifecycle.added.length} / -${lifecycle.removed.length} / renombrados ${lifecycle.renamed.length} / actividad ${lifecycle.changed.length}.`,
    decisions: [],
    open_items: openItems,
    canonical_refs: snapshots.map((repo) => ({
      kind: "repository" as const,
      ref: `https://github.com/${repo.full_name}`,
      revision: repo.head_sha ?? repo.pushed_at ?? "head-unverified",
    })),
    cursor: {
      repositories: snapshots,
      lifecycle,
      focus,
      source: "github-api",
    },
    capabilities: [{
      capability_key: "github.repository_inventory",
      access_mode: "read_only",
      status: inventory.verified ? "verified" : "partial",
      mutates_external: false,
      owner_gate_required: false,
      evidence_ref: `github://${owner}/repositories`,
    }],
  }, "continuity-reconciler:github");

  return {
    source: "github",
    ok: inventory.verified,
    revision,
    checkpoint_id: checkpoint.content_hash,
    ...(inventory.verified ? {} : { error: "github_continuity_inventory_incomplete" }),
  };
}

async function reconcileSupabase(): Promise<ContinuitySourceResult> {
  const certification = await getAgiCertificationSnapshot(PROJECT_ID);
  const entries = certification.entries.map((entry) => ({
    agi_id: entry.agi_id,
    passed: entry.passed,
    total: entry.total,
    certified_for_current_scope: entry.certified_for_current_scope,
    missing: entry.missing,
  }));
  const guarded = certification.entries.filter((entry) => entry.checks.allow_actions_guarded).length;
  const runtimeEval = certification.entries.filter((entry) => entry.checks.individual_eval_suite).length;
  const toolEval = certification.entries.filter((entry) => entry.checks.tool_runtime_evidence).length;
  const runtimeEvidence = certification.entries.filter((entry) => entry.checks.runtime_evidence).length;
  const revision = sha256({
    version: certification.version,
    eval_suite_version: certification.eval_suite_version,
    tool_eval_version: certification.tool_eval_version,
    entries,
  });

  const checkpoint = await createContextBridgeCheckpoint({
    project_id: PROJECT_ID,
    source_id: "supabase.agi-evidence",
    provider: "supabase",
    observed_at: new Date().toISOString(),
    source_kind: "production_state",
    external_ref: "supabase://hocker-one/agi-certification",
    source_revision: revision,
    summary: `Evidencia AGI: ${certification.entries.length}/16 perfiles evaluados por la matriz, ${guarded}/${certification.entries.length} fail-closed, ${runtimeEval}/${certification.entries.length} con eval runtime, ${toolEval}/${certification.entries.length} con tool-eval y ${certification.certified}/${certification.entries.length} certificados para su alcance actual.`,
    decisions: [],
    open_items: [
      ...(runtimeEval < certification.entries.length ? ["Completar evidencia runtime-eval mediante el flujo Owner + AAL2; no insertar resultados manualmente."] : []),
      ...(toolEval < certification.entries.length ? ["Completar evidencia tool-eval read-only mediante el flujo gobernado."] : []),
    ],
    canonical_refs: [{
      kind: "evidence",
      ref: "supabase://hocker-one/agi-certification",
      revision: certification.version,
    }],
    cursor: {
      certification_version: certification.version,
      checked_at: certification.checked_at,
      source: certification.source,
      registered: certification.entries.length,
      guarded,
      runtime_eval_evidence: runtimeEval,
      tool_eval_evidence: toolEval,
      runtime_evidence: runtimeEvidence,
      certified: certification.certified,
      pending: certification.pending,
      entries,
    },
    capabilities: [{
      capability_key: "supabase.agi_certification_read",
      access_mode: "read_only",
      status: certification.source === "supabase+code" ? "verified" : "partial",
      mutates_external: false,
      owner_gate_required: false,
      evidence_ref: "supabase://hocker-one/agi-certification",
    }],
  }, "continuity-reconciler:supabase");

  return {
    source: "supabase",
    ok: true,
    revision,
    checkpoint_id: checkpoint.content_hash,
  };
}

type VercelDeploymentEvidence = {
  environment: "production";
  project_id: string;
  git_commit_sha: string;
  git_commit_ref: "main";
  deployment_id: string;
  deployment_url: string;
  production_url: string;
  region: string | null;
  verification_method: "vercel_rest_and_github_main" | "vercel_rest_by_id_and_github_main";
};

/**
 * Reuse the existing server-only Vercel REST adapter and GitHub read token.
 * A current READY production deployment must match the real repository main.
 */
type VercelEvidenceCheck = {
  deployment: VercelDeploymentEvidence | null;
  failure: string | null;
};

function vercelRestFailureCode(error: unknown): string {
  const status = typeof error === "object" && error !== null &&
    "httpStatus" in error ? Number(error.httpStatus) : null;
  if (status === 401) return "vercel_rest_http_401";
  if (status === 403) return "vercel_rest_http_403";
  if (status === 404) return "vercel_rest_http_404";
  if (typeof status === "number" && Number.isInteger(status) && status >= 500) {
    return "vercel_rest_http_5xx";
  }
  return "vercel_rest_transport_or_permission_unverified";
}

async function verifyReadyDeployment(
  row: Record<string, unknown>,
  method: VercelDeploymentEvidence["verification_method"],
  expectedMainSha: string,
): Promise<VercelEvidenceCheck> {
  const projectId = String(row.projectId ?? row.project_id ?? HOCKER_ONE_VERCEL_PROJECT_ID);
  const state = String(row.state ?? row.readyState ?? "");
  const target = String(row.target ?? "");
  const id = deploymentIdFromRestRow(row) ?? "";
  const host = String(row.url ?? "");
  const metadata = asRecord(row.meta);
  const sha = String(metadata.githubCommitSha ?? "");
  const gitRef = String(metadata.githubCommitRef ?? "");
  const gitOrg = String(metadata.githubOrg ?? "HockerAGI");
  const gitRepo = String(metadata.githubRepo ?? "hocker.one");
  if (state !== "READY") return { deployment: null, failure: "vercel_production_not_ready" };
  if (target !== "production") return { deployment: null, failure: "vercel_deployment_target_not_production" };
  if (projectId !== HOCKER_ONE_VERCEL_PROJECT_ID) {
    return { deployment: null, failure: "vercel_production_project_mismatch" };
  }
  if (!/^dpl_[A-Za-z0-9]+$/.test(id) ||
    !/^hocker-[a-z0-9-]+-hockeragi\.vercel\.app$/.test(host) ||
    !/^[a-f0-9]{40}$/.test(sha) ||
    gitRef !== "main" || gitOrg !== "HockerAGI" || gitRepo !== "hocker.one") {
    return { deployment: null, failure: "vercel_production_identity_unverified" };
  }
  if (sha !== expectedMainSha) {
    return { deployment: null, failure: "vercel_production_main_sha_mismatch" };
  }
  // Production can be rolled back to another SHA without changing this
  // deployment's READY state. The *live alias* must point to this exact ID.
  // A Vercel GitHub check or deployment detail alone cannot satisfy this gate.
  let alias: Record<string, unknown>;
  try {
    alias = asRecord(await getVercelProductionAlias({
      project_id: HOCKER_ONE_VERCEL_PROJECT_ID,
    }));
  } catch (error) {
    return { deployment: null, failure: vercelRestFailureCode(error) };
  }
  const aliasedDeployment = asRecord(alias.deployment);
  if (alias.alias !== "hockerone.vercel.app" ||
      alias.projectId !== HOCKER_ONE_VERCEL_PROJECT_ID ||
      alias.deploymentId !== id ||
      aliasedDeployment.id !== id ||
      (aliasedDeployment.url != null && aliasedDeployment.url !== host) ||
      alias.deletedAt != null || alias.redirect != null) {
    return { deployment: null, failure: "vercel_production_alias_not_current" };
  }
  return {
    deployment: {
      environment: "production",
      project_id: HOCKER_ONE_VERCEL_PROJECT_ID,
      git_commit_sha: sha,
      git_commit_ref: "main",
      deployment_id: id,
      deployment_url: "https://" + host,
      production_url: "https://hockerone.vercel.app",
      region: null,
      verification_method: method,
    },
    failure: null,
  };
}

/**
 * Two methods, both requiring authenticated Vercel REST and exact GitHub main:
 * - filtered production list (preferred),
 * - when list access fails, derive a candidate ID from the current SHA's
 *   official Vercel GitHub status; re-read THAT ID using authenticated REST.
 * BOTH paths ALSO verify the live production alias assignment via Vercel REST
 * to prevent stale READY deployments after Instant Rollback.
 * A GitHub success status alone NEVER verifies production or fills a checkpoint.
 */
async function readVercelProductionEvidence(): Promise<VercelEvidenceCheck> {
  if (!hasVercelRuntimeToken()) {
    return { deployment: null, failure: "vercel_rest_token_missing_in_production" };
  }
  let mainSha: string;
  try {
    const main = await githubRequest<GithubRef>("/repos/HockerAGI/hocker.one/git/ref/heads/main");
    mainSha = String(main.object?.sha ?? "");
    if (!/^[a-f0-9]{40}$/.test(mainSha)) {
      return { deployment: null, failure: "vercel_github_main_unavailable" };
    }
  } catch {
    return { deployment: null, failure: "vercel_github_main_unavailable" };
  }

  let listFailure = "vercel_production_list_empty";
  try {
    const response = asRecord(await listVercelDeployments({
      project_id: HOCKER_ONE_VERCEL_PROJECT_ID,
      target: "production",
    }));
    const rows = Array.isArray(response.deployments) ? response.deployments : [];
    // The newest production release must be READY; do not select an older one.
    const latestProduction = rows.map(asRecord).find((row) => row.target === "production");
    if (latestProduction) {
      if (latestProduction.state !== "READY") {
        return { deployment: null, failure: "vercel_production_not_ready" };
      }
      return verifyReadyDeployment(latestProduction, "vercel_rest_and_github_main", mainSha);
    }
  } catch (error) {
    listFailure = vercelRestFailureCode(error);
  }

  // Fallback never uses a guessed deployment. Read the provider's GitHub commit
  // status, validate its project-scoped URL, then require an independent Vercel
  // REST GET of that exact deployment, including production/READY/SHA checks.
  let candidateId: string | null = null;
  try {
    const statuses = await githubRequest<{
      statuses?: Array<{ context?: string; state?: string; target_url?: string }>;
    }>("/repos/HockerAGI/hocker.one/commits/" + mainSha + "/status");
    const item = statuses.statuses?.find((s) =>
      s.context === "Vercel" && s.state === "success" &&
      /^https:\/\/vercel\.com\/hockeragi\/hocker-one\/[A-Za-z0-9]+$/.test(s.target_url ?? ""),
    );
    if (item?.target_url) candidateId = "dpl_" + item.target_url.split("/").at(-1);
  } catch {
    return { deployment: null, failure: listFailure };
  }
  if (!candidateId) return { deployment: null, failure: listFailure };
  try {
    const record = asRecord(await getVercelDeploymentById({ deployment_id: candidateId }));
    const validated = await verifyReadyDeployment(
      record, "vercel_rest_by_id_and_github_main", mainSha,
    );
    if (deploymentIdFromRestRow(record) !== candidateId) {
      return { deployment: null, failure: "vercel_production_deployment_id_mismatch" };
    }
    return validated;
  } catch (error) {
    const idFailure = vercelRestFailureCode(error);
    return { deployment: null, failure: idFailure === "vercel_rest_http_404"
      ? idFailure : listFailure === "vercel_production_list_empty" ? idFailure : listFailure };
  }
}

async function reconcileVercel(): Promise<ContinuitySourceResult> {
  const runtime = {
    environment: process.env.VERCEL_ENV ?? null,
    project_id: process.env.VERCEL_PROJECT_ID ?? null,
    git_commit_sha: process.env.VERCEL_GIT_COMMIT_SHA ?? null,
    git_commit_ref: process.env.VERCEL_GIT_COMMIT_REF ?? null,
    deployment_url: process.env.VERCEL_URL ? "https://" + process.env.VERCEL_URL : null,
    production_url: process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? "https://" + process.env.VERCEL_PROJECT_PRODUCTION_URL
      : null,
    region: process.env.VERCEL_REGION ?? null,
  };
  // The historical runtime metadata was null in production. Verify the
  // actual deployment via authenticated REST, not incomplete environment data.
  const evidenceCheck = await readVercelProductionEvidence();
  const verifiedDeployment = evidenceCheck.deployment;
  const verified = verifiedDeployment !== null;
  const deployment = verifiedDeployment ?? runtime;
  const revision = verifiedDeployment?.git_commit_sha ?? sha256(runtime);
  const observedAt = new Date().toISOString();
  const checkpoint = await createContextBridgeCheckpoint({
    project_id: PROJECT_ID,
    source_id: "vercel.hocker-one-runtime",
    provider: "vercel",
    source_kind: "production_state",
    // Explicit observation timestamp participates in the checkpoint hash.
    // Database conflict deduplication otherwise keeps an old observed_at.
    observed_at: observedAt,
    external_ref: verifiedDeployment?.deployment_url ?? "vercel://hocker-one/runtime",
    source_revision: revision,
    summary: verifiedDeployment
      ? "Vercel production READY, SHA " + verifiedDeployment.git_commit_sha + " verificado frente a GitHub main, deployment " + verifiedDeployment.deployment_id + "."
      : "Vercel Production no verificado: " + (evidenceCheck.failure ?? "vercel_evidence_unavailable") + ".",
    decisions: [],
    open_items: verifiedDeployment
      ? []
      : ["Verificar REST autenticado, producción READY y SHA de GitHub main; no usar metadata incompleta. Código: " +
          (evidenceCheck.failure ?? "vercel_evidence_unavailable")],
    canonical_refs: verifiedDeployment ? [{
      kind: "production",
      ref: verifiedDeployment.deployment_url,
      revision: verifiedDeployment.git_commit_sha,
    }] : [],
    cursor: deployment,
    capabilities: [{
      capability_key: "vercel.runtime_metadata",
      access_mode: "read_only",
      status: verified ? "verified" : "partial",
      mutates_external: false,
      owner_gate_required: false,
      evidence_ref: verifiedDeployment?.deployment_url ?? "vercel://hocker-one/runtime",
    }],
  }, "continuity-reconciler:vercel");
  return {
    source: "vercel",
    ok: verified,
    revision,
    checkpoint_id: checkpoint.content_hash,
    ...(verified ? {} : { error: evidenceCheck.failure ?? "vercel_production_rest_verification_unavailable" }),
  };
}

function failedSource(source: ContinuitySourceResult["source"], reason: unknown): ContinuitySourceResult {
  return {
    source,
    ok: false,
    error: reason instanceof Error ? reason.message : "continuity_source_failed",
  };
}

export async function reconcileProjectContinuity(): Promise<ProjectContinuityResult> {
  const reconciledAt = new Date().toISOString();
  const [github, supabase, vercel] = await Promise.allSettled([
    reconcileGithub(),
    reconcileSupabase(),
    reconcileVercel(),
  ]);

  const sources: ContinuitySourceResult[] = [
    github.status === "fulfilled" ? github.value : failedSource("github", github.reason),
    supabase.status === "fulfilled" ? supabase.value : failedSource("supabase", supabase.reason),
    vercel.status === "fulfilled" ? vercel.value : failedSource("vercel", vercel.reason),
  ];

  return {
    ok: sources.every((source) => source.ok),
    reconciled_at: reconciledAt,
    sources,
  };
}
