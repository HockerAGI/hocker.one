import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("modern memory review decisions require Owner AAL2 for the target project", async () => {
  const route = await read("src/app/api/agi/runtime/memory/review/route.ts");

  assert.match(route, /requireOwnerAal2Api\(projectId\)/);
  assert.doesNotMatch(route, /requireProjectRole\(projectId, \["owner"\]\)/);
  assert.match(route, /"session_owner"/);
});

test("legacy memory publication cannot use the shared Owner key as a step-up substitute", async () => {
  const route = await read("src/app/api/agi/learning/review/route.ts");

  assert.match(route, /const publishToMemory = input\.publish_to_memory === true/);
  assert.match(route, /if \(publishToMemory\) \{/);
  assert.match(route, /requireOwnerAal2Api\(projectId\)/);
  assert.match(route, /effectiveActor = "session_owner"/);
  assert.match(route, /decideSyntiaMemoryReview\(input, effectiveActor, traceId\)/);
});

test("legacy non-publication reviews retain the existing service gate", async () => {
  const route = await read("src/app/api/agi/learning/review/route.ts");

  assert.match(route, /validateHockerOwnerApiGate\(req\)/);
  assert.match(route, /effectiveActor[\s\S]*= gate\.actor/);
  assert.match(route, /type EffectiveReviewActor = "owner" \| "internal" \| "session_owner" \| "unknown"/);
});

// Real API and memory gate code, with only deployment/DB boundaries stubbed.
// SQLSTATE 55P03 is a known rejected statement, not a signal to replay an
// entire sequence of separately committed PostgREST requests.
test("predicate writer BUSY and unconfirmed readback stop before further writes", async () => {
  const { registerHooks } = await import("node:module");
  const busy = { code: "55P03", message: "fixture lock unavailable" };
  const unique = { code: "23505", message: "fixture duplicate" };
  const unknown = { code: "XX000", message: "fixture unknown failure" };
  const fixture = { steps: [], calls: [] };
  const db = { from(table) {
    let verb = "select", payload;
    const predicates = [];
    const query = {
      select() { return query; }, insert(value) { verb = "insert"; payload = value; return query; },
      update(value) { verb = "update"; payload = value; return query; },
      eq(column, value) { predicates.push([column, value]); return query; },
      in() { return query; }, or() { return query; }, limit() { return query; },
      order() { return query; }, maybeSingle() { return query; }, single() { return query; },
      then(resolve, reject) {
        try {
          if (fixture.race) {
            assert.equal(table, "agi_error_patterns");
            fixture.calls.push([table, verb, predicates, payload]);
            const race = fixture.race;
            if (verb === "select") {
              // Both writers observe the same row before either may update.
              race.readers.push(resolve);
              if (race.readers.length === 2) {
                for (const reader of race.readers) reader({ data: { id: race.row.id, times_seen: race.row.times_seen }, error: null });
              }
              return;
            }
            assert.equal(verb, "update");
            // Model the DB's atomic WHERE recheck against the committed row.
            const matches = predicates.every(([column, value]) => race.row[column] === value);
            if (matches) Object.assign(race.row, payload);
            resolve({ data: matches ? { id: race.row.id, times_seen: race.row.times_seen } : null, error: null });
            return;
          }
          const step = fixture.steps.shift();
          fixture.calls.push([table, verb, predicates]);
          assert.ok(step, "unexpected DB call after stop: " + table + "/" + verb);
          assert.deepEqual([table, verb], step.slice(0, 2));
          resolve({ data: step[2], error: step[3] ?? null });
        } catch (error) { reject(error); }
      },
    };
    return query;
  } };
  const mocks = {
    "next/server": { NextRequest: Request, NextResponse: Response },
    "@/lib/supabase-admin": { createAdminSupabase: () => db },
    "@/lib/hocker-agi-canon": {
      HOCKER_AGI_CANON: [{ id: "nova", name: "NOVA" }, { id: "syntia", name: "SYNTIA" }],
      isHockerAgiId: id => ["nova", "syntia"].includes(id),
    },
    "@/lib/hocker-owner-api-gate": { requireOwnerOrInternal: () => null },
    "@/lib/syntia-specialist-evidence": {
      isReservedSreRenewalInput: () => false, isReservedSreRenewalProposal: () => false,
      reservedSreReviewDenial: () => null, specialistProposalDigest: () => null,
      hasSpecialistSyntiaApproval: () => false,
    },
    "@/lib/syntia-review-pilot": { readSyntiaReviewPilot: async () => { throw new Error("unexpected model/pilot"); } },
  };
  globalThis.__predicateWriterFixture = mocks;
  const hook = registerHooks({ resolve(specifier, context, next) {
    if (specifier === "@/lib/hocker-memory-mirror" || specifier === "@/lib/syntia-memory-write-gate")
      return { url: new URL("../src/lib/" + specifier.split("/").at(-1) + ".ts", import.meta.url).href, shortCircuit: true };
    if (!mocks[specifier]) return next(specifier, context);
    const source = Object.keys(mocks[specifier]).map(key => "export const " + key +
      "=globalThis.__predicateWriterFixture[" + JSON.stringify(specifier) + "][" + JSON.stringify(key) + "];").join("\n");
    return { url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true };
  } });
  let legacy, gate, writeRoute, mirror;
  try {
    legacy = await import("../src/app/api/agi/learning/submit/route.ts");
    gate = await import("../src/lib/syntia-memory-review-gate.ts");
    writeRoute = await import("../src/app/api/agi/runtime/memory/write-gate/route.ts");
    mirror = await import("../src/lib/hocker-memory-mirror.ts");
  } finally { hook.deregister(); delete globalThis.__predicateWriterFixture; }
  const input = { project_id: "hocker-one", source_agi_id: "nova", title: "Scoped evidence", summary: "Fixture only",
    source_hash: "a".repeat(64), canonical_memory_key: "fixture.evidence" };
  const req = body => new Request("https://fixture.invalid/api", { method: "POST", body: JSON.stringify(body) });
  const learning = { id: "learning", project_id: "hocker-one", source_agi_id: "nova", learning_title: "Scoped evidence",
    learning_summary: "Fixture only", learning_category: "general", source_hash: input.source_hash,
    canonical_memory_key: input.canonical_memory_key, status: "pending_review", times_seen: 1 };
  const seen = { id: "learning", times_seen: 1 };
  const start = [["agi_learning_events", "select", learning]];
  const prepare = steps => { fixture.steps = steps.slice(); fixture.calls = []; };
  function done() { assert.equal(fixture.steps.length, 0, "unused scripted calls"); }
  async function legacyCase(steps, extra = {}) {
    prepare(steps);
    const response = await legacy.POST(req({ ...input, ...extra })); done();
    return { status: response.status, body: await response.json() };
  }
  let result = await legacyCase([...start, ["agi_learning_events", "update", null, busy]]);
  assert.equal(result.status, 409);
  assert.equal(result.body.ok, false); assert.equal(result.body.reason, "memory_write_conflict");
  assert.equal(result.body.retry_automatically, false); assert.equal(result.body.reconciliation_required, false);
  assert.deepEqual(result.body.confirmed, { learning_seen: false, memory_touched: 0, feed_touched: 0 });
  assert.ok(fixture.calls[1][2].some(p => p[0] === "project_id" && p[1] === "hocker-one"));

  result = await legacyCase([...start, ["agi_learning_events", "update", seen],
    ["agi_memory_mirror", "select", [{ id: "mirror", times_seen: 1 }]], ["agi_memory_mirror", "update", null, busy]]);
  assert.equal(result.status, 409); assert.equal(result.body.stage, "record_memory_seen");
  assert.equal(result.body.reconciliation_required, true);
  assert.deepEqual(result.body.confirmed, { learning_seen: true, memory_touched: 0, feed_touched: 0 });
  result = await legacyCase([...start, ["agi_learning_events", "update", null]]);
  assert.equal(result.status, 500); assert.equal(result.body.reconciliation_required, true);
  result = await legacyCase([...start, ["agi_learning_events", "update", seen],
    ["agi_memory_mirror", "select", [{ id: "mirror", times_seen: 1 }]], ["agi_memory_mirror", "update", { id: "mirror" }],
    ["agi_update_feed", "select", [{ id: "feed", times_seen: 1 }]], ["agi_update_feed", "update", { id: "feed" }],
    ["events", "insert", null]]);
  assert.equal(result.status, 200); assert.equal(result.body.ok, true);
  assert.equal(result.body.memory_touched, 1); assert.equal(result.body.feed_touched, 1);

  const patternInput = { prevents_error: true, error_pattern: "fixture pattern" };
  const duplicatePatternPrefix = [...start, ["agi_learning_events", "update", seen],
    ["agi_memory_mirror", "select", []], ["agi_update_feed", "select", []]];
  const newPatternPrefix = [["agi_learning_events", "select", null],
    ["agi_learning_events", "insert", { id: "new-learning", status: "pending_review" }]];
  for (const [prefix, id] of [[duplicatePatternPrefix, "learning"], [newPatternPrefix, "new-learning"]]) {
    for (const [suffix, status] of [
      [[["agi_error_patterns", "select", null, busy]], 409],
      [[["agi_error_patterns", "select", null, unknown]], 500],
      [[["agi_error_patterns", "select", { id: "pattern", times_seen: 1 }], ["agi_error_patterns", "update", null, busy]], 409],
      [[["agi_error_patterns", "select", { id: "pattern", times_seen: 1 }], ["agi_error_patterns", "update", { id: "other", times_seen: 2 }]], 500],
      [[["agi_error_patterns", "select", { id: "pattern", times_seen: 1 }], ["agi_error_patterns", "update", null]], 500],
      [[["agi_error_patterns", "select", { id: "pattern", times_seen: 1 }], ["agi_error_patterns", "update", { id: "pattern", times_seen: 1 }]], 500],
      ...[undefined, null, "1", 0, -1, 1.5, 2147483647].map(times_seen =>
        [[["agi_error_patterns", "select", { id: "pattern", times_seen }]], 500]),
      [[["agi_error_patterns", "select", null], ["agi_error_patterns", "insert", null]], 500],
    ]) {
      result = await legacyCase([...prefix, ...suffix], patternInput);
      assert.equal(fixture.calls.length, prefix.length + suffix.length, "no audit or retries after failed pattern");
      assert.equal(result.status, status); assert.equal(result.body.stage, "upsert_error_pattern");
      assert.equal(result.body.ok, false); assert.equal(result.body.learning_event_id, id);
      assert.equal(result.body.retry_automatically, false); assert.equal(result.body.reconciliation_required, true);
      if (id === "learning") assert.deepEqual(result.body.confirmed, { learning_seen: true, memory_touched: 0, feed_touched: 0 });
      else assert.equal(result.body.confirmed_status, "pending_review");
    }
    result = await legacyCase([...prefix, ["agi_error_patterns", "select", null],
      ["agi_error_patterns", "insert", { id: "pattern" }], ["events", "insert", null]], patternInput);
    assert.equal(result.status, 200); assert.equal(result.body.ok, true); assert.equal(result.body.error_pattern_id, "pattern");
    result = await legacyCase([...prefix, ["agi_error_patterns", "select", { id: "pattern", times_seen: 1 }],
      ["agi_error_patterns", "update", { id: "pattern", times_seen: 2 }], ["events", "insert", null]], patternInput);
    assert.equal(result.status, 200); assert.equal(result.body.error_pattern_id, "pattern");
    const lookup = fixture.calls.find(row => row[0] === "agi_error_patterns" && row[1] === "select");
    const update = fixture.calls.find(row => row[0] === "agi_error_patterns" && row[1] === "update");
    assert.deepEqual(update[2], [...lookup[2], ["id", "pattern"], ["times_seen", 1]]);
  }

  // The guarded proposal path distinguishes a known uniqueness race from an
  // independently rejected/unknown dedup touch and does not audit success.
  const preflight = [["agi_learning_events", "select", []], ["agi_memory_mirror", "select", []]];
  const writeCase = async steps => {
    prepare(steps); const response = await writeRoute.POST(req({ ...input, action: "submit_proposal" })); done();
    return { status: response.status, body: await response.json() };
  };
  result = await writeCase([...preflight, ["agi_learning_events", "insert", null, busy]]);
  assert.equal(result.status, 409); assert.equal(result.body.stage, "insert_learning");
  assert.equal(result.body.ok, false); assert.equal(result.body.status, null);
  assert.equal(result.body.retry_automatically, false); assert.equal(result.body.reconciliation_required, false);
  const racePrefix = [...preflight, ["agi_learning_events", "insert", null, unique], ["agi_learning_events", "select", learning]];
  result = await writeCase([...racePrefix, ["agi_learning_events", "update", null, busy]]);
  assert.equal(result.status, 409); assert.equal(result.body.stage, "record_deduplicated_seen");
  result = await writeCase([...racePrefix, ["agi_learning_events", "update", null, unknown]]);
  assert.equal(result.status, 500); assert.equal(result.body.reconciliation_required, true);
  result = await writeCase([...racePrefix, ["agi_learning_events", "update", seen], ["events", "insert", null]]);
  assert.equal(result.status, 200); assert.equal(result.body.deduplicated, true);

  const reviewInput = { project_id: "hocker-one", learning_event_id: "learning", decision: "approved", publish_to_memory: true };
  const reviewCase = async (steps, extra = {}) => {
    prepare(steps); const response = await gate.decideSyntiaMemoryReview({ ...reviewInput, ...extra }, "session_owner", "fixture-trace"); done();
    return response;
  };
  const reviewPrefix = [...start, ["agi_learning_reviews", "insert", { id: "review" }]];
  const memoryPrefix = [...reviewPrefix, ["agi_memory_mirror", "select", { id: "mirror", times_seen: 1 }]];
  let review = await reviewCase([...start, ["agi_learning_reviews", "insert", null, busy]]);
  assert.equal(review.http_status, 409); assert.equal(review.stage, "insert_review");
  assert.equal(review.ok, false); assert.equal(review.status, null);
  assert.equal(review.reconciliation_required, false); assert.equal(review.retry_automatically, false);
  review = await reviewCase([...memoryPrefix, ["agi_memory_mirror", "update", null, busy]]);
  assert.equal(review.http_status, 409); assert.equal(review.stage, "update_memory");
  assert.equal(review.review_id, "review"); assert.equal(review.publication_state, "unconfirmed");
  assert.equal(review.reconciliation_required, true);
  const mirrored = [...memoryPrefix, ["agi_memory_mirror", "update", { id: "mirror" }]];
  const absentFeed = [...mirrored, ["agi_update_feed", "select", null]];
  for (const [steps, stage, status] of [
    [[...mirrored, ["agi_update_feed", "select", null, busy]], "lookup_feed", 409],
    [[...mirrored, ["agi_update_feed", "select", null, unknown]], "lookup_feed", 500],
    [[...mirrored, ["agi_update_feed", "select", { id: "feed", memory_mirror_id: "other" }]], "lookup_feed", 500],
    [[...absentFeed, ["agi_update_feed", "insert", null, busy]], "insert_feed", 409],
    [[...absentFeed, ["agi_update_feed", "insert", null, unknown]], "insert_feed", 500],
    [[...absentFeed, ["agi_update_feed", "insert", null]], "insert_feed", 500],
    [[...absentFeed, ["agi_update_feed", "insert", { id: "feed", memory_mirror_id: "other" }]], "insert_feed", 500],
    [[...absentFeed, ["agi_update_feed", "insert", null, unique], ["agi_update_feed", "select", null]], "dedup_lookup_feed", 500],
    [[...absentFeed, ["agi_update_feed", "insert", null, unique], ["agi_update_feed", "select", null, busy]], "dedup_lookup_feed", 409],
    [[...absentFeed, ["agi_update_feed", "insert", null, unique], ["agi_update_feed", "select", { id: "feed", memory_mirror_id: "other" }]], "dedup_lookup_feed", 500],
  ]) {
    review = await reviewCase(steps);
    assert.equal(review.http_status, status); assert.equal(review.stage, stage);
    assert.equal(review.publication_state, "unconfirmed"); assert.equal(review.reconciliation_required, true);
    assert.equal(review.retry_automatically, false); assert.deepEqual(review.confirmed_feed_agi_ids, []);
  }
  review = await reviewCase([...absentFeed, ["agi_update_feed", "insert", { id: "feed", memory_mirror_id: "mirror" }],
    ["agi_update_feed", "select", null, busy]], { target_agi_ids: ["nova", "syntia"] });
  assert.equal(review.http_status, 409); assert.equal(review.stage, "lookup_feed");
  assert.deepEqual(review.confirmed_feed_agi_ids, ["nova"]);
  const terminal = [["agi_learning_events", "update", { id: "learning", status: "approved" }], ["events", "insert", null]];
  review = await reviewCase([...absentFeed, ["agi_update_feed", "insert", { id: "feed", memory_mirror_id: "mirror" }], ...terminal]);
  assert.equal(review.http_status, 200); assert.equal(review.feed_created, true);
  assert.deepEqual(review.confirmed_feed_agi_ids, ["nova"]);
  review = await reviewCase([...absentFeed, ["agi_update_feed", "insert", null, unique],
    ["agi_update_feed", "select", { id: "feed", memory_mirror_id: "mirror" }], ...terminal]);
  assert.equal(review.http_status, 200); assert.equal(review.feed_created, false);
  assert.deepEqual(review.confirmed_feed_agi_ids, ["nova"]);
  const recheck = fixture.calls.findLast(row => row[0] === "agi_update_feed");
  assert.deepEqual(recheck[2], [["project_id", "hocker-one"], ["agi_id", "nova"], ["canonical_memory_key", "fixture.evidence"]]);
  review = await reviewCase([...mirrored, ["agi_update_feed", "select", { id: "feed", memory_mirror_id: "mirror" }],
    ["agi_learning_events", "update", null, busy]]);
  assert.equal(review.http_status, 409); assert.equal(review.stage, "update_learning_status");
  assert.equal(review.review_id, "review"); assert.equal(review.memory_mirror_id, "mirror");
  assert.equal(review.ok, false); assert.equal(review.retry_automatically, false);
  assert.deepEqual(review.confirmed_feed_agi_ids, ["nova"]);
  review = await reviewCase([...reviewPrefix, ["agi_learning_events", "update", null]], { decision: "blocked", publish_to_memory: false });
  assert.equal(review.http_status, 500); assert.equal(review.reconciliation_required, true);
  review = await reviewCase([...mirrored, ["agi_update_feed", "select", { id: "feed", memory_mirror_id: "mirror" }],
    ["agi_learning_events", "update", { id: "learning", status: "approved" }], ["events", "insert", null]]);
  assert.equal(review.http_status, 200); assert.equal(review.published, true);

  // An error-prevention pattern is part of this publication when requested.
  // A failed or unconfirmed pattern must not permit the terminal status write.
  const patternLearning = { ...learning, prevents_error: true, error_pattern: "fixture pattern" };
  const patternPrefix = [["agi_learning_events", "select", patternLearning], ...mirrored.slice(1),
    ["agi_update_feed", "select", { id: "feed", memory_mirror_id: "mirror" }]];
  const foundPattern = [...patternPrefix, ["agi_error_patterns", "select", { id: "pattern", times_seen: 1 }]];
  const absentPattern = [...patternPrefix, ["agi_error_patterns", "select", null]];
  for (const [steps, status] of [
    [[...patternPrefix, ["agi_error_patterns", "select", null, busy]], 409],
    [[...patternPrefix, ["agi_error_patterns", "select", null, unknown]], 500],
    [[...patternPrefix, ["agi_error_patterns", "select", { times_seen: 1 }]], 500],
    [[...foundPattern, ["agi_error_patterns", "update", null, busy]], 409],
    [[...foundPattern, ["agi_error_patterns", "update", null, unknown]], 500],
    [[...foundPattern, ["agi_error_patterns", "update", null]], 500],
    [[...foundPattern, ["agi_error_patterns", "update", { id: "other", times_seen: 2 }]], 500],
    [[...foundPattern, ["agi_error_patterns", "update", { id: "pattern", times_seen: 1 }]], 500],
    ...[undefined, null, "1", 0, -1, 1.5, 2147483647].map(times_seen =>
      [[...patternPrefix, ["agi_error_patterns", "select", { id: "pattern", times_seen }]], 500]),
    [[...absentPattern, ["agi_error_patterns", "insert", null, busy]], 409],
    [[...absentPattern, ["agi_error_patterns", "insert", null, unknown]], 500],
    [[...absentPattern, ["agi_error_patterns", "insert", null]], 500],
  ]) {
    review = await reviewCase(steps);
    assert.equal(fixture.calls.length, steps.length, "no writes after failed pattern");
    assert.equal(review.http_status, status); assert.equal(review.stage, "upsert_error_pattern");
    assert.equal(review.publication_state, "unconfirmed"); assert.equal(review.reconciliation_required, true);
    assert.equal(review.retry_automatically, false); assert.equal(review.published, false);
    assert.equal(review.status, null); assert.equal(review.review_id, "review"); assert.equal(review.memory_mirror_id, "mirror");
    assert.deepEqual(review.confirmed_feed_agi_ids, ["nova"]);
  }
  review = await reviewCase([...foundPattern, ["agi_error_patterns", "update", { id: "pattern", times_seen: 2 }], ...terminal]);
  assert.equal(review.http_status, 200); assert.equal(review.published, true);
  const patternLookup = fixture.calls.find(row => row[0] === "agi_error_patterns" && row[1] === "select");
  const patternUpdate = fixture.calls.find(row => row[0] === "agi_error_patterns" && row[1] === "update");
  assert.deepEqual(patternUpdate[2], [...patternLookup[2], ["id", "pattern"], ["times_seen", 1]]);
  review = await reviewCase([...absentPattern, ["agi_error_patterns", "insert", { id: "pattern" }], ...terminal]);
  assert.equal(review.http_status, 200); assert.equal(review.published, true);

  // Two competing callers of the real helper must never both report success
  // from the same observed counter. One is committed; the stale write must
  // stop without replaying any previously committed propagation step.
  const directPattern = { projectId: "hocker-one", agiId: "nova", appliesTo: ["nova"],
    platform: null, clientId: null, title: "Fixture", errorPattern: "Fixture pattern",
    preventionRule: "Fixture rule", severity: "low", canonicalKey: "fixture.race" };
  const errorHash = mirror.hash([directPattern.projectId, directPattern.agiId, directPattern.platform,
    directPattern.clientId, directPattern.errorPattern, directPattern.preventionRule]);
  prepare([]);
  fixture.race = { row: { id: "pattern", project_id: directPattern.projectId, error_hash: errorHash,
    times_seen: 7, status: "active" }, readers: [] };
  const attempts = await Promise.allSettled([
    mirror.upsertErrorPattern(directPattern), mirror.upsertErrorPattern(directPattern),
  ]);
  assert.equal(attempts.filter(attempt => attempt.status === "fulfilled").length, 1,
    "only one update may confirm the observed version");
  const failed = attempts.filter(attempt => attempt.status === "rejected");
  assert.equal(failed.length, 1);
  assert.match(failed[0].reason.message, /Error pattern update unconfirmed/);
  assert.equal(fixture.race.row.times_seen, 8);
  assert.equal(fixture.calls.length, 4, "two lookups and two updates; no automatic retries");
  for (const call of fixture.calls.filter(call => call[1] === "update"))
    assert.deepEqual(call[2], [["project_id", directPattern.projectId], ["error_hash", errorHash], ["id", "pattern"], ["times_seen", 7]]);
  delete fixture.race;
});
