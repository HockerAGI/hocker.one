import { CF_FREE_ACCOUNT, CF_FREE_MODEL } from "./cloudflare-zero-credit-policy.ts";

/** Metadata only: never run a model, expose a token, or attest billing. */
export async function probeCloudflareWorkersAiReadiness(
  env: NodeJS.ProcessEnv = process.env,
  fetcher: typeof fetch = fetch,
) {
  const result = (state: string, verified_read = false) => ({
    state, verified_read, model: CF_FREE_MODEL,
    inference_verified: false, billing_verified: false, model_requests: 0,
  });
  if (env.VERCEL_ENV !== "production") return result("production_required");
  const token = String(env.CLOUDFLARE_WORKERS_AI_API_TOKEN ?? "").trim();
  if (!token || env.CLOUDFLARE_ACCOUNT_ID !== CF_FREE_ACCOUNT) return result("not_configured");
  const url = new URL("https://api.cloudflare.com/client/v4/accounts/" + CF_FREE_ACCOUNT + "/ai/models/search");
  url.searchParams.set("search", CF_FREE_MODEL.split("/").pop()!);
  url.searchParams.set("per_page", "10");
  try {
    const response = await fetcher(url, {
      method: "GET", headers: { Authorization: "Bearer " + token, Accept: "application/json" },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
    });
    if (response.status === 401 || response.status === 403) return result("authentication_rejected");
    if (!response.ok) return result("provider_unavailable");
    const body: unknown = await response.json();
    if (!body || typeof body !== "object" || !("success" in body) || body.success !== true ||
        !("result" in body) || !Array.isArray(body.result)) return result("invalid_response");
    const found = body.result.some((entry: unknown) => Boolean(entry && typeof entry === "object" &&
      "name" in entry && entry.name === CF_FREE_MODEL));
    return found ? result("verified_read", true) : result("model_not_listed");
  } catch {
    return result("provider_unavailable");
  }
}
