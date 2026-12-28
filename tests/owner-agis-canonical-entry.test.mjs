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

test("canonical AGI view separates scoped certification, source freshness and operational attention", async () => {
  const page = await read("src/app/agis/page.tsx");
  assert.match(page, /readSpecialistResearchStatus\(\)/);
  assert.match(page, /const certificationAvailable = certification\.source === "supabase\+code"/);
  assert.match(page, /certificationAvailable \? \x60\$\{certification\.certified\}\/\$\{certification\.entries\.length\}\x60 : "Sin verificar"/);
  assert.match(page, /research\.ok \? \x60\$\{research\.complete_specialists\}\/\$\{research\.specialists\.length\}\x60 : "Sin verificar"/);
  assert.match(page, /new Map\(research\.ok \? research\.specialists\.map/);
  assert.match(page, /const specialist = specialistById\.get\(id\)/);
  assert.match(page, /specialist \? \x60\$\{specialist\.sources\.filter\(\(source\) => source\.state === "current"\)\.length\}\/\$\{specialist\.sources\.length\} vigentes\x60 : "Sin verificar"/);
  assert.match(page, /snapshot\.source === "supabase\+health" \? attention : "Sin verificar"/);
  assert.match(page, /label: "Pruebas aprobadas"/);
  assert.match(page, /if \(!certificationAvailable\) return \{ label: "Sin verificar"/);
  assert.doesNotMatch(page, /label: "Listo"|>Listas</);
  assert.match(page, /no acreditan autonomía ni especialización completa/);
  assert.match(page, /href="\/memory\/review"/);
  assert.doesNotMatch(page, /queueCuratedSpecialistResearch|queueSreSpecialistRenewal|runScheduledSyntiaReviewPilot/);
});
