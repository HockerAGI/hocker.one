import { z } from "zod";
import { enqueueAgiAction } from "@/lib/agi-runtime-core";
import { resolveCanonicalAgiId } from "@/lib/hocker-agi-operational";
import { listAgiActions } from "@/lib/agi-action-execution";
import { json, parseBody, parseQuery, requireProjectRole, toApiError } from "@/app/api/_lib";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RuntimeActionInput = {
  project_id: string;
  agi_id: string;
  tool_key?: string | null;
  action_type: string;
  title: string;
  payload: Record<string, unknown>;
  risk_level: "low" | "medium" | "high" | "critical";
  dry_run: boolean;
  requires_approval: boolean;
};

const ActionSchema = z.object({
  project_id: z.string().min(1).default(process.env.NEXT_PUBLIC_HOCKER_PROJECT_ID || "hocker-one"),
  agi_id: z.string().min(1),
  tool_key: z.string().min(1).nullable().optional(),
  action_type: z.string().min(1),
  title: z.string().min(1),
  payload: z.record(z.string(), z.unknown()).default({}),
  risk_level: z.enum(["low", "medium", "high", "critical"]).default("medium"),
  dry_run: z.boolean().default(true),
  requires_approval: z.boolean().default(true),
});

export async function GET(req: Request): Promise<Response> {
  try {
    const query = parseQuery(req);
    const projectId = query.get("project_id") || process.env.NEXT_PUBLIC_HOCKER_PROJECT_ID || "hocker-one";
    const status = query.get("status") || undefined;
    const toolKey = query.get("tool_key") || undefined;
    const actionId = query.get("action_id") || undefined;
    if (actionId && !z.string().uuid().safeParse(actionId).success) {
      return json({ ok: false, error: "INVALID_ACTION_ID" }, 400);
    }
    const limit = Number(query.get("limit") || 30);
    const offset = Number(query.get("offset") || 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000) {
      return json({ ok: false, error: "INVALID_ACTION_QUEUE_OFFSET" }, 400);
    }
    const ctx = await requireProjectRole(projectId, ["owner", "admin", "operator", "viewer"]);
    const actions = await listAgiActions({ project_id: ctx.project_id, status, tool_key: toolKey, limit, offset, action_id: actionId });

    return json({
      ok: true,
      project_id: ctx.project_id,
      count: actions.length,
      offset,
      actions,
      message: "Cola Herramientas reales leída con seguridad. Las escrituras reales requieren aprobación owner.",
    });
  } catch (error) {
    const apiError = toApiError(error);
    return json(apiError.payload, apiError.status);
  }
}

export async function POST(req: Request): Promise<Response> {
  try {
    const body = await parseBody(req);
    const parsed = ActionSchema.parse(body) as RuntimeActionInput;
    const ctx = await requireProjectRole(parsed.project_id, ["owner", "admin", "operator"]);

    const agiId = resolveCanonicalAgiId(parsed.agi_id);
    if (!agiId) return json({ok:false,error:"AGI_PROFILE_ID_INVALID"},400);
    const item = await enqueueAgiAction({
      project_id: ctx.project_id,
      agi_id: agiId,
      tool_key: parsed.tool_key ?? null,
      action_type: parsed.action_type,
      title: parsed.title,
      payload: parsed.payload,
      risk_level: parsed.risk_level,
      dry_run: parsed.dry_run,
      requires_approval: parsed.requires_approval,
      created_by: ctx.user.id,
    });

    return json(
      {
        ok: true,
        item,
        message: item.requires_approval ? "Acción AGI creada en revisión. No ejecuta nada sin aprobación." : "Acción AGI creada en cola segura.",
      },
      201,
    );
  } catch (error) {
    const apiError = toApiError(error);
    return json(apiError.payload, apiError.status);
  }
}
