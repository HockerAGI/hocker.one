import test from "node:test";
import assert from "node:assert/strict";
import { run, SERVICE, TITLE, MARKER } from "../scripts/ops/monitor-nova-cron.mjs";

const NOW = Date.parse("2026-12-17T08:00:00Z");
const unavailableTitle = "[HOCKER] NOVA Cron monitor unavailable";
const unavailableMarker = "<!-- hocker-nova-cron-monitor-unavailable:v1 -->";
const missing = { number: 11, title: TITLE, body: MARKER };
const unavailable = { number: 12, title: unavailableTitle, body: unavailableMarker };
const human = { number: 13, title: unavailableTitle, body: "Human-owned incident" };
const env = {
  HOCKER_CRON_MONITOR_ENABLED: "true", HOCKER_CRON_MONITOR_DRY_RUN: "false",
  HOCKER_CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  HOCKER_CLOUDFLARE_MONITOR_TOKEN: "secret".repeat(8),
  GITHUB_TOKEN: "g".repeat(32), GITHUB_REPOSITORY: "HockerAGI/hocker.one",
};
const response = (body, status = 200) => ({ status, ok: status >= 200 && status < 300, async json() { return body; } });
const signal = { timestamp: NOW - 60_000, $metadata: { service: SERVICE }, source: { event: "coordinator_observation", code: "COORDINATOR_OBSERVED" } };
const telemetry = (events) => response({ success: true, result: { events: { events } } });
function harness(initial, cloudflare) {
  const issues = [...initial], writes = [];
  const fetcher = async (url, opts) => {
    const u = new URL(url);
    if (u.hostname === "api.cloudflare.com") return cloudflare();
    assert.equal(u.hostname, "api.github.com");
    if (opts.method === "GET") return response(issues.slice());
    const body = JSON.parse(opts.body);
    writes.push({ method: opts.method, path: u.pathname, body });
    if (opts.method === "POST" && u.pathname.endsWith("/issues")) {
      const issue = { ...body, number: 14 }; issues.push(issue); return response(issue, 201);
    }
    if (opts.method === "POST" && u.pathname.endsWith("/comments")) return response({}, 201);
    if (opts.method === "PATCH") {
      const i = issues.findIndex(x => x.number === Number(u.pathname.split("/").pop()));
      assert.ok(i >= 0); issues.splice(i, 1); return response({});
    }
    throw Error("unexpected request");
  };
  return { fetcher, writes, issues };
}

test("telemetry 403 opens only monitor-unavailable incident, preserves missing signal and human issue", async () => {
  const h = harness([missing, human], () => response({}, 403));
  const result = await run(env, h.fetcher, NOW);
  assert.equal(result.ok, false);
  assert.equal(result.monitorUnavailable, true);
  assert.equal(result.code, "CRON_MONITOR_UNAVAILABLE");
  assert.equal(result.reason, "CRON_CLOUDFLARE_API_UNAVAILABLE");
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].body.title, unavailableTitle);
  assert.ok(h.writes[0].body.body.startsWith(unavailableMarker));
  assert.ok(h.issues.some(x => x.number === 11));
  assert.ok(h.issues.some(x => x.number === 13));
  await run(env, h.fetcher, NOW);
  assert.equal(h.writes.length, 1, "deduplicates availability alert");
});

test("recovery of telemetry with still missing signal closes availability issue only", async () => {
  const h = harness([missing, unavailable, human], () => telemetry([]));
  const result = await run(env, h.fetcher, NOW);
  assert.equal(result.code, "CRON_OBSERVATION_MISSING");
  assert.equal(result.action, "CRON_INCIDENT_EXISTS");
  assert.equal(result.monitorRecovery, "CRON_INCIDENT_RESOLVED");
  assert.deepEqual(h.issues.map(x => x.number), [11, 13]);
  assert.ok(h.writes.every(x => x.path.includes("/12")));
});

test("genuine healthy telemetry resolves both monitor-managed incidents", async () => {
  const h = harness([missing, unavailable, human], () => telemetry([signal]));
  const result = await run(env, h.fetcher, NOW);
  assert.equal(result.ok, true);
  assert.deepEqual(h.issues.map(x => x.number), [13]);
  assert.equal(h.writes.filter(x => x.method === "PATCH").length, 2);
});

test("dry-run telemetry rejection never writes an incident", async () => {
  const h = harness([], () => response({}, 403));
  await assert.rejects(() => run({ ...env, HOCKER_CRON_MONITOR_DRY_RUN: "true" }, h.fetcher, NOW), /CRON_CLOUDFLARE_API_UNAVAILABLE/);
  assert.equal(h.writes.length, 0);
});

test("network error is sanitized before durable incident publication", async () => {
  const h = harness([], () => { throw Error("private transport detail secret-token"); });
  const result = await run(env, h.fetcher, NOW);
  assert.equal(result.reason, "CRON_MONITOR_UNAVAILABLE");
  assert.equal(h.writes.length, 1);
  assert.ok(!JSON.stringify(h.writes).includes("secret-token"));
});

test("malformed telemetry does not masquerade as missing observation", async () => {
  const h = harness([], () => response({ success: true, result: {} }));
  const result = await run(env, h.fetcher, NOW);
  assert.equal(result.reason, "CRON_SCHEMA_INVALID");
  assert.equal(h.writes[0].body.title, unavailableTitle);
});
