import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("legacy Owner AGI entry requires a private session and redirects to the canonical AGI view", async () => {
  const page = await read("src/app/owner/agis/page.tsx");
  assert.match(page, /await requirePrivateSession\(\);\s*redirect\("\/agis"\)/);
  assert.doesNotMatch(page, /createAdminSupabase|syncAgiRuntimeCatalog|getAgiRuntimeSummary|fetch\(/);
});

test("canonical AGI view retains private session and evidence sources", async () => {
  const [layout, page] = await Promise.all([
    read("src/app/agis/layout.tsx"),
    read("src/app/agis/page.tsx"),
  ]);
  assert.match(layout, /await requirePrivateSession\(\)/);
  assert.match(page, /getHockerOperationalSnapshot\(\)/);
  assert.match(page, /getAgiCertificationSnapshot\(\)/);
  assert.match(page, /last_activity_at/);
  assert.match(page, /last_run_status/);
});
