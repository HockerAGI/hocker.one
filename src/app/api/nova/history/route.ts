import { novaProtectedAvailability, NOVA_PROTECTED_UNAVAILABLE } from "@/lib/nova-environment";
import { json, parseQuery, requireProjectRole, toApiError } from "@/app/api/_lib";
import { loadAgiConversationContext } from "@/lib/agi-session-store";
import { parseNovaHistoryLimit } from "@/lib/nova-history-query";
import { createAdminSupabase } from "@/lib/supabase-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const MAX_LIMIT = 30;

export async function GET(req: Request): Promise<Response> {
  try {
    const query = parseQuery(req);
    const projectId = query.get("project_id") || process.env.NEXT_PUBLIC_HOCKER_PROJECT_ID || "hocker-one";
    const threadId = query.get("thread_id");
    const ctx = await requireProjectRole(projectId, ["owner", "admin", "operator", "viewer"]);
    if (!novaProtectedAvailability().available) return json({ ok: false, error: NOVA_PROTECTED_UNAVAILABLE }, 503);

    if (threadId) {
      const messageLimit = parseNovaHistoryLimit(query.get("messages"), 24, 60);
      if (messageLimit === null) return json({ ok: false, error: "Parámetro messages inválido." }, 400);
      const db = createAdminSupabase();
      const { data: session, error } = await db.from("agi_sessions")
        .select("id,thread_id,project_id,agi_id,user_id,title,summary,status,created_at,updated_at")
        .eq("project_id", ctx.project_id).eq("agi_id", "nova").eq("thread_id", threadId).eq("user_id", ctx.user.id).maybeSingle();
      if (error || !session) return json({ ok: false, error: "Sesión NOVA no encontrada." }, error ? 500 : 404);
      const conversation = await loadAgiConversationContext({
        session_id: session.id, project_id: ctx.project_id, agi_id: "nova", user_id: ctx.user.id,
        limit: messageLimit,
      });
      return json({ ok: true, session: { id: session.id, thread_id: session.thread_id, project_id: session.project_id, agi_id: session.agi_id, title: session.title, summary: session.summary, status: session.status, created_at: session.created_at, updated_at: session.updated_at }, messages: conversation.recent_messages });
    }

    // Resolve only the latest active, authorized durable conversation of this user.
    // Do not expose history metadata or select another user's session.
    if (query.get("resume") === "1") {
      const db = createAdminSupabase();
      const { data: latest, error } = await db.from("agi_sessions")
        .select("thread_id").eq("project_id", ctx.project_id).eq("agi_id", "nova")
        .eq("user_id", ctx.user.id).eq("channel", "hocker-one").eq("surface", "nova-chat")
        .eq("status", "active").eq("consent_state", "authorized").eq("retention_policy", "durable")
        .order("updated_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle();
      if (error) throw new Error("NOVA_HISTORY_READ_FAILED");
      return json({ ok: true, thread_id: latest?.thread_id ?? null });
    }

    const limit = parseNovaHistoryLimit(query.get("limit"), 20, MAX_LIMIT);
    if (limit === null) return json({ ok: false, error: "Parámetro limit inválido." }, 400);
    const db = createAdminSupabase();
    const { data: sessions, error } = await db.from("agi_sessions")
      .select("id,thread_id,project_id,agi_id,title,summary,status,created_at,updated_at")
      .eq("project_id", ctx.project_id).eq("agi_id", "nova").eq("user_id", ctx.user.id)
      .order("updated_at", { ascending: false }).limit(limit);
    if (error) throw new Error("NOVA_HISTORY_READ_FAILED: " + error.message);
    return json({ ok: true, project_id: ctx.project_id, sessions: sessions ?? [], count: sessions?.length ?? 0 });
  } catch (error) {
    const apiError = toApiError(error);
    return json(apiError.payload, apiError.status);
  }
}
