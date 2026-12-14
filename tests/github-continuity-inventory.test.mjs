import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { assessGithubInventory } from "../src/lib/github-continuity-inventory.ts";

const required = new Set(["hocker.one", "nova.agi", "hocker-node-agent"]);
const repository = (name, head_sha = "a".repeat(40)) => ({
  name, full_name: "HockerAGI/" + name, head_sha,
});
const complete = [...required].map((name) => repository(name));

test("empty and missing-core GitHub inventories cannot be verified", () => {
  assert.equal(assessGithubInventory([], required).verified, false);
  const result = assessGithubInventory(complete.slice(0, 2), required);
  assert.equal(result.verified, false);
  assert.deepEqual(result.missingCore, ["hocker-node-agent"]);
});

test("default branch revisions must be complete SHA values, even outside core", () => {
  for (const head of [null, "", "abc", "z".repeat(40)]) {
    const result = assessGithubInventory([...complete, repository("other", head)], required);
    assert.equal(result.verified, false);
    assert.deepEqual(result.unverifiedHeads, ["HockerAGI/other"]);
  }
});

test("duplicate core observations cannot establish unique required repository coverage", () => {
  const result = assessGithubInventory([...complete, complete[0]], required);
  assert.equal(result.verified, false);
  assert.deepEqual(result.missingCore, ["hocker.one"]);
});

test("complete inventory retains verified read coverage", () => {
  assert.deepEqual(assessGithubInventory([...complete, repository("other")], required), {
    verified: true, missingCore: [], unverifiedHeads: [],
  });
});

test("reconciliation persists partial evidence and reports failure for incomplete GitHub inventory", async () => {
  const code = await readFile(new URL("../src/lib/project-continuity.ts", import.meta.url), "utf8");
  const block = code.slice(code.indexOf("async function reconcileGithub()"), code.indexOf("async function reconcileSupabase()"));
  assert.match(block, /assessGithubInventory\(snapshots, FOCUS_REPOSITORIES\)/);
  assert.match(block, /status: inventory\.verified \? "verified" : "partial"/);
  assert.match(block, /ok: inventory\.verified/);
  assert.match(block, /github_continuity_inventory_incomplete/);
});
