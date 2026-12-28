import { randomUUID } from "crypto";
import { json, parseBody, parseQuery, requireProjectRole, toApiError } from "@/app/api/_lib";
import { readSpecialistResearchStatus, queueCuratedSpecialistResearch, queueSreSpecialistRenewal } from "@/lib/syntia-specialist-research";
import { readSyntiaReviewPilot, readSyntiaSecondReviewPilot, runOwnerSyntiaSecondReviewPilot, readSreRenewalReview, runOwnerSreRenewalReview } from "@/lib/syntia-review-pilot";
import { VERTX_REVIEW_PREPARATION } from "@/lib/syntia-review-pilot-contract";
import { requireOwnerAal2Api } from "@/lib/owner-session-gate";
import {
  decideSyntiaMemoryReview,
  getSyntiaMemoryReviewGatePublicContext,
  listSyntiaMemoryReviewQueue,
} from "@/lib/syntia-memory-review-gate";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const query = parseQuery(req);
    const projectId = query.get("project_id") || "hocker-one";
    const ctx = await requireProjectRole(projectId, ["owner", "admin", "operator", "viewer"]);
    const [snapshot, specialistResearch, specialistAdvisory, secondTrial, renewalReview] = await Promise.all([
      listSyntiaMemoryReviewQueue(ctx.project_id, Number(query.get("limit") || 50)),
      readSpecialistResearchStatus(ctx.project_id),
      ctx.project_id==="hocker-one"?readSyntiaReviewPilot():Promise.resolve(null),
      ctx.project_id==="hocker-one"?readSyntiaSecondReviewPilot():Promise.resolve(null),
      ctx.project_id==="hocker-one"?readSreRenewalReview():Promise.resolve(null),
    ]);

    return json({
      ...snapshot,
      specialist_research: specialistResearch,
      specialist_advisory: specialistAdvisory,
      specialist_advisory_second_trial: secondTrial,
      specialist_renewal_review: renewalReview,
      specialist_vertx_preparation: ctx.project_id==="hocker-one"?VERTX_REVIEW_PREPARATION:null,
      role: ctx.role,
      message: "Memory Review Gate 12.7H leído con seguridad. GET no publica memoria.",
    });
  } catch (e) {
    const err = toApiError(e);
    return json(err.body, err.status);
  }
}

export async function POST(req: Request) {
  const traceId = randomUUID();

  try {
    const input = await parseBody(req);
    const projectId = String(input.project_id || "hocker-one");
    const ownerGate = await requireOwnerAal2Api(projectId);
    if (!ownerGate.ok) return ownerGate.response;

    const action = String(input.action || "decision").trim().toLowerCase();

    if (action === "list") {
      return json(await listSyntiaMemoryReviewQueue(projectId));
    }

    if (action === "queue_specialist_research" || action === "run_specialist_advisory_v2" || action === "queue_sre_specialist_renewal" || action === "run_sre_renewal_review") {
      // Same verified Owner AAL2 boundary. The server chooses the fixed curated inputs.
      const origin=req.headers.get("origin"),host=req.headers.get("host");
      let sameOrigin=false;
      try{
        const parsed=origin?new URL(origin):null;
        sameOrigin=Boolean(parsed&&host&&parsed.host===host&&parsed.origin===origin&&
          (parsed.protocol==="https:"||(process.env.VERCEL_ENV!=="production"&&parsed.protocol==="http:")));
      }catch{sameOrigin=false;}
      if(!sameOrigin)return json({ok:false,reason:"origin_not_allowed"},403);
      if(input.confirm!==true)return json({ok:false,reason:"confirmation_required"},400);
      if(action==="run_specialist_advisory_v2"){
        // No caller-specified proposal, key, provider, model or tools are accepted.
        if(projectId!=="hocker-one"||input.project_id!=="hocker-one"||input.action!==action||
          Object.keys(input).sort().join(",")!=="action,confirm,project_id")
          return json({ok:false,reason:"second_pilot_fixed_scope_required"},400);
        const advisory=await runOwnerSyntiaSecondReviewPilot(ownerGate.userId);
        return json({ok:advisory.status==="verified_advisory",...advisory},advisory.status==="verified_advisory"?200:409);
      }
      if(action==="queue_sre_specialist_renewal"){
        if(projectId!=="hocker-one"||input.project_id!=="hocker-one"||input.action!==action||
          Object.keys(input).sort().join(",")!=="action,confirm,project_id")
          return json({ok:false,reason:"renewal_fixed_scope_required"},400);
        const renewal=await queueSreSpecialistRenewal(projectId);
        return json(renewal,renewal.ok?200:409);
      }
      if(action==="run_sre_renewal_review"){
        // The renewed proposal, review method and inputs are selected exclusively by the server.
        if(projectId!=="hocker-one"||input.project_id!=="hocker-one"||input.action!==action||
          Object.keys(input).sort().join(",")!=="action,confirm,project_id")
          return json({ok:false,reason:"renewal_review_fixed_scope_required"},400);
        const review=await runOwnerSreRenewalReview(ownerGate.userId);
        return json({ok:review.status==="verified_renewal_review",...review},review.status==="verified_renewal_review"?200:409);
      }
      const result = await queueCuratedSpecialistResearch(projectId);
      return json(result, result.ok ? 200 : 409);
    }

    if (action !== "decision") {
      return json(
        {
          ok: false,
          trace_id: traceId,
          reason: "unsupported_memory_review_action",
          allowed_actions: ["list", "decision", "queue_specialist_research", "run_specialist_advisory_v2", "queue_sre_specialist_renewal", "run_sre_renewal_review"],
          public_context: getSyntiaMemoryReviewGatePublicContext(),
        },
        400,
      );
    }

    const result = await decideSyntiaMemoryReview(
      { ...input, project_id: projectId },
      "session_owner",
      traceId,
    );

    return json(result, Number(result.http_status || 200));
  } catch (e) {
    const err = toApiError(e);
    return json({ ...err.body, trace_id: traceId }, err.status);
  }
}

