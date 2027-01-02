import { pathToFileURL } from "node:url";

export const SERVICE = "hocker-nova-coordinator";
export const TITLE = "[HOCKER] NOVA Cron observation missing";
export const MARKER = "<!-- hocker-nova-cron-monitor:v1 -->";
const UNAVAILABLE_TITLE = "[HOCKER] NOVA Cron monitor unavailable";
const UNAVAILABLE_MARKER = "<!-- hocker-nova-cron-monitor-unavailable:v1 -->";
const TELEMETRY_ERRORS = new Set([
  "CRON_ACCOUNT_INVALID", "CRON_CLOUDFLARE_TOKEN_MISSING",
  "CRON_CLOUDFLARE_API_UNAVAILABLE", "CRON_SCHEMA_INVALID",
]);
const LOOKBACK_MS = 50 * 60_000;
const FRESH_MS = 45 * 60_000;
// Observe sample spacing against the existing coordinator's nominal */5
// schedule. This is not proof of every scheduled execution or of uptime.
const NOMINAL_INTERVAL_MS = 5 * 60_000;
const QUERY_LIMIT = 180;

export function assess(events, now = Date.now()) {
  if (!Array.isArray(events) || !Number.isSafeInteger(now) || now < LOOKBACK_MS ||
      now > 8_640_000_000_000_000) throw Error("CRON_SCHEMA_INVALID");
  const start = now - LOOKBACK_MS;
  const valid = events.filter((e) => e?.$metadata?.service === SERVICE &&
    e?.source?.event === "coordinator_observation" &&
    e?.source?.code === "COORDINATOR_OBSERVED" &&
    Number.isSafeInteger(e?.timestamp) &&
    e.timestamp <= now && e.timestamp >= start);
  const samples = [...new Set(valid.map((e) => e.timestamp))].sort((a, b) => a - b);
  const at = samples.at(-1) ?? null;
  const ok = at !== null && now - at <= FRESH_MS;
  // Both window edges matter: a single recent log may leave most of the
  // interval unobserved. Duplicate timestamps are never separate samples.
  let previous = start;
  let largestGap = 0;
  for (const timestamp of samples) {
    largestGap = Math.max(largestGap, timestamp - previous);
    previous = timestamp;
  }
  largestGap = Math.max(largestGap, now - previous);
  const nominalCount = LOOKBACK_MS / NOMINAL_INTERVAL_MS;
  const state = samples.length === 0 ? "unobserved" :
    samples.length < nominalCount ? "sparse" :
      largestGap > NOMINAL_INTERVAL_MS ? "nominal_spacing_exceeded" : "nominal_spacing_observed";
  return { ok, code: ok ? "CRON_OBSERVED" : "CRON_OBSERVATION_MISSING",
    lastObservedAt: at === null ? null : new Date(at).toISOString(),
    coverage: {
      windowStart: new Date(start).toISOString(),
      windowEnd: new Date(now).toISOString(),
      nominalIntervalMinutes: NOMINAL_INTERVAL_MS / 60_000,
      nominalIntervalCount: nominalCount,
      observedSampleCount: samples.length,
      duplicateTimestampCount: valid.length - samples.length,
      largestUnobservedGapMs: largestGap,
      state,
      sourceLimitReached: events.length >= QUERY_LIMIT,
      sourceListingCompletenessVerified: false,
      scheduledExecutionVerified: false,
      uptimeVerified: false,
    },
  };
}

export async function queryTelemetry({ accountId, token, now = Date.now(), fetcher = fetch }) {
  if (!/^[0-9a-f]{32}$/i.test(String(accountId))) throw Error("CRON_ACCOUNT_INVALID");
  if (typeof token !== "string" || token.length < 20) throw Error("CRON_CLOUDFLARE_TOKEN_MISSING");
  const res = await fetcher("https://api.cloudflare.com/client/v4/accounts/" +
    accountId + "/workers/observability/telemetry/query", {
    method: "POST",
    headers: { Authorization: "Bearer " + token,
      "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      dry: true,
      queryId: "hocker-nova-independent-cron-monitor", view: "events",
      limit: QUERY_LIMIT, timeframe: { from: now - LOOKBACK_MS, to: now },
      parameters: { datasets: [], filterCombination: "and",
        filters: [{ key: "$metadata.service", operation: "eq", type: "string", value: SERVICE }],
        limit: QUERY_LIMIT },
    }),
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
  });
  if (res.status !== 200) throw Error("CRON_CLOUDFLARE_API_UNAVAILABLE");
  const response = await res.json().catch(() => { throw Error("CRON_SCHEMA_INVALID"); });
  if (response?.success !== true || !Array.isArray(response?.result?.events?.events)) {
    throw Error("CRON_SCHEMA_INVALID");
  }
  return assess(response.result.events.events, now);
}

export async function syncIncident({ assessment, token, repo, dryRun = true, fetcher = fetch, kind = "observation" }) {
  if (repo !== "HockerAGI/hocker.one") throw Error("CRON_REPO_INVALID");
  if (typeof token !== "string" || token.length < 20) throw Error("CRON_GITHUB_TOKEN_MISSING");
  if (typeof assessment?.ok !== "boolean") throw Error("CRON_ASSESSMENT_INVALID");
  if (!["observation", "availability"].includes(kind)) throw Error("CRON_ASSESSMENT_INVALID");
  const unavailable = kind === "availability";
  const title = unavailable ? UNAVAILABLE_TITLE : TITLE;
  const marker = unavailable ? UNAVAILABLE_MARKER : MARKER;
  const root = "https://api.github.com/repos/" + repo;
  const headers = { Authorization: "Bearer " + token,
    Accept: "application/vnd.github+json", "Content-Type": "application/json",
    "X-GitHub-Api-Version": "2022-11-28" };
  const request = async (method, path, body) => {
    const r = await fetcher(root + path, {
      method, headers, body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(12_000),
      redirect: "error",
    });
    if (!r.ok) throw Error("CRON_GITHUB_API_UNAVAILABLE");
    return r.json();
  };
  // GitHub paginates open issues. Never open duplicates because an existing
  // incident fell outside page one. A very large issue set fails closed.
  let current;
  let complete = false;
  for (let page = 1; page <= 10; page += 1) {
    const issues = await request("GET", "/issues?state=open&per_page=100&page=" + page);
    if (!Array.isArray(issues)) throw Error("CRON_GITHUB_SCHEMA_INVALID");
    // Only manage incidents explicitly created by this monitor. Never close
    // a human-owned issue just because its title happens to match.
    current = issues.find((x) => x && !x.pull_request && x.title === title &&
      typeof x.body === "string" && x.body.includes(marker));
    if (current || issues.length < 100) { complete = true; break; }
  }
  if (!complete) throw Error("CRON_GITHUB_ISSUES_PAGINATION_LIMIT");
  if (dryRun) return { code: "CRON_DRY_RUN", open: Boolean(current) };
  if (!assessment.ok) {
    if (current) return { code: "CRON_INCIDENT_EXISTS", issueNumber: current.number };
    const result = await request("POST", "/issues", {
      title,
      body: unavailable ? marker + "\n\n" +
        "The independent monitor could not obtain valid Cloudflare telemetry. Coordinator status is unknown; this is not proof of a stopped Worker." +
        "\n\nReason: " + (TELEMETRY_ERRORS.has(assessment.reason) ? assessment.reason : "CRON_MONITOR_UNAVAILABLE") +
        "\n\nCheck monitor credentials, configuration and Cloudflare observability availability. No AGI execution or Owner Gate changes." : marker + "\n\n" + "Missing independent coordinator telemetry (not proof of a stopped Worker)." +
        "\n\nStatus: " + assessment.code +
        "\n\nLast observation: " + (assessment.lastObservedAt ?? "None in last 50 minutes") +
        "\n\nCheck Cloudflare cron schedule, observability ingestion and Hocker One logs." +
        "\n\nThis monitor cannot run AGI tasks or change Owner Gate.",
    });
    if (!Number.isInteger(result?.number)) throw Error("CRON_GITHUB_SCHEMA_INVALID");
    return { code: "CRON_INCIDENT_CREATED", issueNumber: result.number };
  }
  if (current) {
    await request("POST", "/issues/" + current.number + "/comments", {
      body: unavailable ? "Automated recovery: the monitor obtained valid telemetry again. Coordinator freshness is assessed separately." :
        "Automated recovery: observed coordinator at " + assessment.lastObservedAt,
    });
    await request("PATCH", "/issues/" + current.number, { state: "closed" });
    return { code: "CRON_INCIDENT_RESOLVED", issueNumber: current.number };
  }
  return { code: "CRON_HEALTHY" };
}

export async function run(env = process.env, fetcher = fetch, now = Date.now()) {
  const dryRun = env.HOCKER_CRON_MONITOR_DRY_RUN === "true";
  if (!dryRun && env.HOCKER_CRON_MONITOR_ENABLED !== "true") throw Error("CRON_NOT_ENABLED");
  const common = { token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY, dryRun, fetcher };
  let assessment;
  try {
    assessment = await queryTelemetry({ accountId: env.HOCKER_CLOUDFLARE_ACCOUNT_ID,
      token: env.HOCKER_CLOUDFLARE_MONITOR_TOKEN, now, fetcher });
  } catch (error) {
    if (dryRun) throw error;
    const reason = TELEMETRY_ERRORS.has(error?.message) ? error.message : "CRON_MONITOR_UNAVAILABLE";
    // Unknown telemetry must never create or resolve a missing-signal incident.
    const unavailable = { ok: false, code: "CRON_MONITOR_UNAVAILABLE", reason, lastObservedAt: null, monitorUnavailable: true };
    const action = await syncIncident({ ...common, assessment: unavailable, kind: "availability" });
    return { ...unavailable, action: action.code, issueNumber: action.issueNumber ?? null };
  }
  const action = await syncIncident({ ...common, assessment });
  const result = { ...assessment, action: action.code, issueNumber: action.issueNumber ?? null };
  if (!dryRun) {
    const recovery = await syncIncident({ ...common, assessment: { ok: true }, kind: "availability" });
    if (recovery.code === "CRON_INCIDENT_RESOLVED") result.monitorRecovery = recovery.code;
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().then((status) => {
    process.stdout.write(JSON.stringify(status) + "\n");
    process.exitCode = status.monitorUnavailable ? 2 : status.ok ? 0 : 1;
  }).catch((error) => {
    const code = /^CRON_[A-Z_]+$/.test(String(error?.message)) ?
      error.message : "CRON_MONITOR_UNAVAILABLE";
    process.stderr.write(code + "\n");
    process.exitCode = 2;
  });
}
