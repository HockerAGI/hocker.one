import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path) => readFile(new URL("../" + path, import.meta.url), "utf8");

test("NOVA E2E operational index links live issue instead of stale September handoff", async () => {
  const [agents, index, recovery, ownerGuide, identityGuide] = await Promise.all([
    read("AGENTS.md"), read("docs/operations/INDEX.md"), read("docs/operations/LAST_KNOWN_STATE.md"),
    read("docs/operations/OWNER_AGI_ENGINEERING_CREDENTIAL_SETUP_2026-11-16.md"),
    read("docs/operations/NOVA_DEVELOPER_GITHUB_APP_RUNTIME_IDENTITY_2026-11-17.md"),
  ]);
  assert.match(agents, /docs\/operations\/INDEX\.md/);
  assert.match(index, /GitHub issue #306/);
  assert.match(index, /Historical September handoff/);
  assert.match(index, /LIVE_RECONCILIATION_2026-12-01\.md/);
  assert.match(index, /Older handoffs and closure snapshots remain historical evidence/);
  assert.doesNotMatch(index, /OPEN PR #460/);
  assert.doesNotMatch(index, /The latest code milestone is the first Hocker Operating Loop contract slice/);
  assert.match(recovery, /issues\/306/);
  assert.match(recovery, /2026-11-18/);
  assert.match(recovery, /mandatory.*npm audit/);
  assert.match(recovery, /Genuine NOVA\/AGI-origin PR/i);
  assert.match(recovery, /Physical Node Agent is optional/);
  assert.match(recovery, /MERGED PR #460/);
  assert.match(ownerGuide, /PR #460 \*\*MERGED\*\*/);
  assert.match(identityGuide, /implementación fusionada y desplegada/);
  assert.doesNotMatch(ownerGuide, /todavía no está en Production/);
});

test("branch cleanup evidence is complete and keeps unresolved refs separate", async () => {
  const [deleted, retained, nova, node] = await Promise.all([
    read("docs/operations/evidence/branch-cleanup-2026-12-01.json"),
    read("docs/operations/evidence/branch-retained-2026-12-01.json"),
    read("docs/operations/evidence/nova.agi-branch-cleanup-2026-12-01.json"),
    read("docs/operations/evidence/hocker-node-agent-branch-cleanup-2026-12-01.json"),
  ]).then((items) => items.map((item) => JSON.parse(item)));

  assert.equal(deleted.total, 338);
  assert.equal(retained.total, 99);
  assert.equal(nova.total, 31);
  assert.equal(node.total, 14);
  assert.match(deleted.outcome, /^deleted_/);
  assert.match(nova.outcome, /^candidate_not_deleted_/);
  assert.match(node.outcome, /^candidate_not_deleted_/);
  assert.equal(new Set(deleted.branches.map(({ branch }) => branch)).size, deleted.total);
  assert.equal(new Set(retained.branches.map(({ branch }) => branch)).size, retained.total);
  assert.ok(deleted.branches.every(({ branch }) => !retained.branches.some((row) => row.branch === branch)));
  assert.equal(retained.branches.filter(({ classification }) => classification === "open_pr").length, 7);
  assert.equal(retained.branches.filter(({ classification }) => classification === "divergent_unresolved").length, 91);
});
