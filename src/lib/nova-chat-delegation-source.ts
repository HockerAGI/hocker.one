import "server-only";
import { createAdminSupabase } from "@/lib/supabase-admin";
import { isChatDelegationSource, type ChatDelegationSource } from "@/lib/nova-chat-delegation-contract";
const PROJECT = "hocker-one";

export async function assertChatSource(source: ChatDelegationSource, ownerId: string) {
  const sb = createAdminSupabase();
  const {data, error} = await sb.from("agi_messages")
    .select("id,session_id,trace_id,project_id,agi_id,role,content,source:agi_sessions!inner(id,thread_id,user_id,project_id,agi_id,channel,surface,status,consent_state,retention_policy)")
    .eq("id", source.message_id).eq("session_id", source.session_id)
    .eq("project_id", PROJECT).eq("role", "user").eq("agi_id", "nova")
    .eq("source.user_id", ownerId).eq("source.project_id", PROJECT).maybeSingle();
  if (error || !isChatDelegationSource(data, source, ownerId)) throw new Error("FREE_DELEGATION_CHAT_SOURCE_INVALID");
}
