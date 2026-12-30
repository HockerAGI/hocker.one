import { randomUUID } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { isReservedSreRenewalInput } from "@/lib/syntia-specialist-evidence";
import { requireOwnerOrInternal } from "@/lib/hocker-owner-api-gate";
import { ACTION_SCOPES, HOCKER_MEMORY_MIRROR_API_VERSION, RETENTION_TIERS, RISK_LEVELS, SOURCE_TYPES, UPDATE_TYPES, agiArray, agiName, auditEvent, bool, canonicalKey, hash, intRange, jsonObject, optText, pick, sb, stringArray, text, upsertErrorPattern } from "@/lib/hocker-memory-mirror";

export const dynamic = "force-dynamic";

type SubmitInput = Record<string, unknown>;
type DatabaseFailure = { code?: string } | null | undefined;

function isWriteConflict(error: DatabaseFailure): boolean {
  return error?.code === "55P03";
}

function caughtDatabaseFailure(error: unknown): DatabaseFailure {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? { code: error.code } : null;
}

export async function POST(req: NextRequest) {
  const traceId = randomUUID();
  const gate = requireOwnerOrInternal(req, traceId);
  if (gate) return gate;

  const input = (await req.json().catch(() => ({}))) as SubmitInput;
  if(isReservedSreRenewalInput(input))return NextResponse.json({ok:false,trace_id:traceId,reason:"renewal_server_only"},{status:403});
  const projectId = text(input.project_id, "hocker-one", 80);
  const sourceAgiId = agiArray(input.source_agi_id || input.agi_id)[0];

  if (!sourceAgiId) return NextResponse.json({ ok: false, trace_id: traceId, reason: "invalid_source_agi_id" }, { status: 400 });

  const title = text(input.learning_title || input.title, "", 220);
  const summary = text(input.learning_summary || input.summary, "", 3000);
  if (!title || !summary) return NextResponse.json({ ok: false, trace_id: traceId, reason: "learning_title_and_summary_required" }, { status: 400 });

  if (bool(input.contains_sensitive_data, false)) {
    await auditEvent({ projectId, level: "warn", type: "memory_mirror.learning.blocked_sensitive", message: `Aprendizaje bloqueado por datos sensibles: ${sourceAgiId}`, data: { trace_id: traceId, source_agi_id: sourceAgiId, title } });
    return NextResponse.json({ ok: false, trace_id: traceId, executed: false, reason: "sensitive_data_not_allowed", message: "No se registró el aprendizaje porque declara datos sensibles. Debe resumirse sin PII/secretos." }, { status: 422 });
  }

  const updateType = pick(input.update_type, UPDATE_TYPES, "agi_observation");
  const sourceType = pick(input.source_type, SOURCE_TYPES, "agi_observation");
  const riskLevel = pick(input.risk_level, RISK_LEVELS, "medium");
  const retentionTier = pick(input.retention_tier, RETENTION_TIERS, "hot");
  const actionScope = pick(input.action_scope, ACTION_SCOPES, "recommendation");
  const appliesToAgiIds = agiArray(input.applies_to_agi_ids || input.suggested_targets, [sourceAgiId]);
  const suggestedTargets = agiArray(input.suggested_targets, appliesToAgiIds);
  const sourcePlatform = optText(input.source_platform, 80);
  const clientId = optText(input.client_id, 120);
  const sourceHash = optText(input.source_hash, 128) || hash([projectId, sourceAgiId, updateType, sourceType, sourcePlatform, input.source_url, title, summary, clientId, input.brand_id, input.campaign_id, input.content_id]);
  const semanticHash = optText(input.semantic_hash, 128) || hash([title, summary, updateType, appliesToAgiIds]);
  const canonicalMemoryKey = optText(input.canonical_memory_key, 240) || canonicalKey({ agi: sourceAgiId, type: updateType, platform: sourcePlatform, client: clientId, title });

  const db = sb();
  const { data: existing, error: existingError } = await db.from("agi_learning_events").select("id,times_seen,status,canonical_memory_key,submitted_by,evidence").eq("project_id", projectId).eq("source_hash", sourceHash).maybeSingle();
  if (existingError) return NextResponse.json({ ok: false, trace_id: traceId,
    reason: isWriteConflict(existingError) ? "memory_write_conflict" : "duplicate_check_failed",
    stage: "lookup_learning", retry_automatically: false, reconciliation_required: false,
  }, { status: isWriteConflict(existingError) ? 409 : 500 });
  if (existing?.id) {
    if(isReservedSreRenewalInput(existing))return NextResponse.json({ok:false,trace_id:traceId,reason:"renewal_server_only"},{status:403});
    const now = new Date().toISOString();

    // These are separate database statements. Never claim a complete
    // propagation, or replay the counters, on a BUSY/unknown statement result.
    const confirmed = { learning_seen: false, memory_touched: 0, feed_touched: 0 };
    const incomplete = (stage: string, error: DatabaseFailure, attemptedWrite = false) => {
      const busy = isWriteConflict(error);
      return NextResponse.json({
        ok: false, trace_id: traceId,
        reason: busy ? "memory_write_conflict" : "learning_propagation_unconfirmed",
        stage, learning_event_id: existing.id, confirmed,
        retry_automatically: false,
        reconciliation_required: confirmed.learning_seen || confirmed.memory_touched > 0 ||
          confirmed.feed_touched > 0 || (attemptedWrite && !busy),
      }, { status: busy ? 409 : 500 });
    };

    const { data: learningSeen, error: learningSeenError } = await db
      .from("agi_learning_events")
      .update({
        last_seen_at: now,
        times_seen: Number(existing.times_seen || 0) + 1,
      })
      .eq("project_id", projectId).eq("source_hash", sourceHash).eq("id", existing.id)
      .select("id").maybeSingle();
    if (learningSeenError || learningSeen?.id !== existing.id)
      return incomplete("record_learning_seen", learningSeenError, true);
    confirmed.learning_seen = true;

    const { data: existingMemory, error: memoryLookupError } = await db
      .from("agi_memory_mirror")
      .select("id,times_seen")
      .eq("project_id", projectId)
      .eq("source_hash", sourceHash);
    if (memoryLookupError || !Array.isArray(existingMemory))
      return incomplete("lookup_memory", memoryLookupError);

    for (const memory of existingMemory) {
      const { data: memorySeen, error: memorySeenError } = await db
        .from("agi_memory_mirror")
        .update({
          last_seen_at: now,
          times_seen: Number(memory.times_seen || 0) + 1,
        })
        .eq("project_id", projectId).eq("source_hash", sourceHash).eq("id", memory.id)
        .select("id").maybeSingle();
      if (memorySeenError || memorySeen?.id !== memory.id)
        return incomplete("record_memory_seen", memorySeenError, true);
      confirmed.memory_touched++;
    }

    const { data: existingFeed, error: feedLookupError } = await db
      .from("agi_update_feed")
      .select("id,times_seen")
      .eq("project_id", projectId)
      .eq("source_hash", sourceHash);
    if (feedLookupError || !Array.isArray(existingFeed))
      return incomplete("lookup_feed", feedLookupError);

    for (const feed of existingFeed) {
      const { data: feedSeen, error: feedSeenError } = await db
        .from("agi_update_feed")
        .update({
          last_seen_at: now,
          times_seen: Number(feed.times_seen || 0) + 1,
        })
        .eq("project_id", projectId).eq("source_hash", sourceHash).eq("id", feed.id)
        .select("id").maybeSingle();
      if (feedSeenError || feedSeen?.id !== feed.id)
        return incomplete("record_feed_seen", feedSeenError, true);
      confirmed.feed_touched++;
    }

    let errorPatternId: string | null = null;
    const errorPattern = optText(input.error_pattern, 1000);

    if (bool(input.prevents_error, false) && errorPattern) {
      try {
        errorPatternId = await upsertErrorPattern({
          projectId,
          agiId: sourceAgiId,
          appliesTo: appliesToAgiIds,
          platform: sourcePlatform,
          clientId,
          brandId: optText(input.brand_id, 120),
          campaignId: optText(input.campaign_id, 160),
          contentId: optText(input.content_id, 160),
          profileId: optText(input.profile_id, 160),
          title,
          errorPattern,
          preventionRule: text(input.recommended_action, summary, 1500),
          severity: riskLevel,
          canonicalKey: canonicalMemoryKey,
        });
      } catch (error) {
        return incomplete("upsert_error_pattern", caughtDatabaseFailure(error), true);
      }
    }

    await auditEvent({
      projectId,
      type: "memory_mirror.learning.duplicate_seen",
      message: `Aprendizaje duplicado detectado y propagado: ${sourceAgiId}`,
      data: {
        trace_id: traceId,
        learning_event_id: existing.id,
        source_agi_id: sourceAgiId,
        source_hash: sourceHash,
        memory_touched: confirmed.memory_touched,
        feed_touched: confirmed.feed_touched,
        error_pattern_id: errorPatternId,
      },
    });

    return NextResponse.json({
      ok: true,
      trace_id: traceId,
      duplicate: true,
      learning_event_id: existing.id,
      status: existing.status,
      memory_touched: confirmed.memory_touched,
      feed_touched: confirmed.feed_touched,
      error_pattern_id: errorPatternId,
      message: "Aprendizaje duplicado detectado. Se actualizó last_seen/times_seen en learning, memory, feed y patrón de error si aplica.",
    });
  }

  const { data: inserted, error } = await db.from("agi_learning_events").insert({
    project_id: projectId, source_agi_id: sourceAgiId, source_agi_name: agiName(sourceAgiId), source_module: optText(input.source_module, 160),
    learning_title: title, learning_summary: summary, learning_category: text(input.learning_category, "general", 120), evidence: jsonObject(input.evidence),
    suggested_targets: suggestedTargets, applies_to_agi_ids: appliesToAgiIds, applies_to_modules: stringArray(input.applies_to_modules), risk_level: riskLevel,
    status: "pending_review", update_type: updateType, source_type: sourceType, source_name: optText(input.source_name, 180), source_url: optText(input.source_url, 500),
    source_platform: sourcePlatform, source_hash: sourceHash, semantic_hash: semanticHash, canonical_memory_key: canonicalMemoryKey,
    client_id: clientId, brand_id: optText(input.brand_id, 120), campaign_id: optText(input.campaign_id, 160), content_id: optText(input.content_id, 160), profile_id: optText(input.profile_id, 160),
    confidence_score: intRange(input.confidence_score, 3, 1, 5), freshness_score: intRange(input.freshness_score, 3, 1, 5), valid_from: optText(input.valid_from, 80) || new Date().toISOString(),
    expires_at: optText(input.expires_at, 80), prevents_error: bool(input.prevents_error, false), error_pattern: optText(input.error_pattern, 1000), recommended_action: optText(input.recommended_action, 1500),
    action_scope: actionScope, requires_owner_approval: bool(input.requires_owner_approval, true), official_source: bool(input.official_source, sourceType === "official_source"), retention_tier: retentionTier,
    contains_sensitive_data: false, sensitive_data_note: optText(input.sensitive_data_note, 500), submitted_by: text(input.submitted_by, "hocker-one", 160),
  }).select("id,status,source_hash,canonical_memory_key").single();

  if (error || !inserted?.id) return NextResponse.json({ ok: false, trace_id: traceId,
    reason: isWriteConflict(error) ? "memory_write_conflict" : "failed_to_insert_learning_event",
    stage: "insert_learning", retry_automatically: false, reconciliation_required: !isWriteConflict(error),
  }, { status: isWriteConflict(error) ? 409 : 500 });

  let errorPatternId: string | null = null;
  const errorPattern = optText(input.error_pattern, 1000);
  if (bool(input.prevents_error, false) && errorPattern) {
    try {
      errorPatternId = await upsertErrorPattern({ projectId, agiId: sourceAgiId, appliesTo: appliesToAgiIds, platform: sourcePlatform, clientId, brandId: optText(input.brand_id, 120), campaignId: optText(input.campaign_id, 160), contentId: optText(input.content_id, 160), profileId: optText(input.profile_id, 160), title, errorPattern, preventionRule: text(input.recommended_action, summary, 1500), severity: riskLevel, canonicalKey: canonicalMemoryKey });
    } catch (error) {
      const busy = isWriteConflict(caughtDatabaseFailure(error));
      return NextResponse.json({ ok: false, trace_id: traceId,
        reason: busy ? "memory_write_conflict" : "learning_propagation_unconfirmed",
        stage: "upsert_error_pattern", learning_event_id: inserted.id, confirmed_status: inserted.status,
        retry_automatically: false, reconciliation_required: true,
      }, { status: busy ? 409 : 500 });
    }
  }

  await auditEvent({ projectId, type: "memory_mirror.learning.submitted", message: `Aprendizaje enviado a revisión: ${sourceAgiId}`, data: { trace_id: traceId, learning_event_id: inserted?.id, source_agi_id: sourceAgiId, applies_to_agi_ids: appliesToAgiIds, canonical_memory_key: canonicalMemoryKey, error_pattern_id: errorPatternId } });
  return NextResponse.json({ ok: true, trace_id: traceId, executed: false, dry_run_execution: true, learning_event_id: inserted?.id, status: inserted?.status, source_hash: inserted?.source_hash, canonical_memory_key: inserted?.canonical_memory_key, error_pattern_id: errorPatternId, message: "Aprendizaje registrado como pendiente. No se compartió con otras AGIs hasta revisión.", version: HOCKER_MEMORY_MIRROR_API_VERSION });
}
