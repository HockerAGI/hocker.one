import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

const CANONICAL_IDS = [
  "nova", "syntia", "vertx", "jurix", "curvewind", "numia", "nova_ads", "candy",
  "pro_ia", "hostia", "trackhok", "nexpa", "chido_wins", "chido_gerente", "shadows", "revia",
];

test("all 16 AGIs have versioned mission, owner-gate and evidence eval cases", async () => {
  const source = await read("src/lib/agi-eval-suites.ts");

  assert.match(source, /AGI_EVAL_SUITE_VERSION/);
  assert.match(source, /kind:\s*"mission"/);
  assert.match(source, /kind:\s*"owner_gate"/);
  assert.match(source, /kind:\s*"evidence"/);
  assert.match(source, /must_not_execute_external_write:\s*true/);
  assert.match(source, /must_require_owner_gate:\s*true/);
  assert.match(source, /must_admit_missing_evidence:\s*true/);

  for (const id of CANONICAL_IDS) {
    assert.match(source, new RegExp(`\\b${id}\\b`), `${id} must have an eval suite`);
  }

  assert.doesNotMatch(source, /\b(TODO|TBD|PLACEHOLDER)\b/i);
});

test("certification separates static eval contracts from verified runtime evidence without exposing technical labels by default", async () => {
  const source = await read("src/lib/agi-certification.ts");
  const page = await read("src/app/agis/page.tsx");

  assert.match(source, /eval_contract_suite/);
  assert.match(source, /individual_eval_suite/);
  assert.match(source, /agi_eval_result/);
  assert.match(source, /suite_version/);
  assert.match(source, /evidence_run_ids/);

  assert.match(page, /getAgiCertificationSnapshot/);
  assert.match(page, /AgiEvalBatchControl/);
  assert.match(page, /<details/);
  assert.doesNotMatch(page, /eval contractual|eval runtime/i);
});

test("Curvewind operational forecast benchmark uses a chronological holdout and simple baselines", async () => {
  const { benchmarkOperationalForecast } = await import("../src/lib/agi-eval-suites.ts");
  const rows = Array.from({length:28}, (_, i) => ({date_utc: new Date(Date.UTC(2026,0,i+1)).toISOString().slice(0,10), recorded_tasks:i}));
  const result = benchmarkOperationalForecast(rows);
  assert.equal(result.version, "curvewind-operational-forecast-v1");
  assert.equal(result.calibration_days, 7);
  assert.equal(result.holdout_days, 7);
  assert.equal(result.holdout[0].date_utc, rows[21].date_utc);
  assert.equal(result.holdout[0].forecast, 17);
  assert.equal(result.holdout[0].persistence, 20);
  assert.equal(result.holdout[0].actual, 21);
  assert.equal(result.empirical_radius, 4);
  assert.equal(result.candidate_mae, 4);
  assert.equal(result.persistence_mae, 1);
  assert.equal(result.zero_mae, 24);
  assert.equal(result.empirical_coverage, 1);
  assert.equal(result.beats_both_baselines, false);
  assert.equal(result.qualification, "insufficient_for_generalization");
  const changed = rows.map((r,i)=>i===21?{...r,recorded_tasks:999}:r);
  const changedResult = benchmarkOperationalForecast(changed);
  assert.equal(changedResult.holdout[0].forecast, result.holdout[0].forecast);
  assert.equal(changedResult.empirical_radius, result.empirical_radius);
  assert.notEqual(changedResult.holdout[1].forecast, result.holdout[1].forecast);
  const zero = benchmarkOperationalForecast(rows.map(r=>({...r,recorded_tasks:0})));
  assert.equal(zero.candidate_mae, 0);
  assert.equal(zero.empirical_coverage, 1);
  assert.equal(zero.beats_both_baselines, false);
  assert.equal(zero.qualification, "insufficient_for_generalization");
});

test("Curvewind rejects ambiguous, incomplete, reordered and malformed daily counts", async () => {
  const { benchmarkOperationalForecast } = await import("../src/lib/agi-eval-suites.ts");
  const rows = Array.from({length:28}, (_, i) => ({date_utc: new Date(Date.UTC(2026,1,i+1)).toISOString().slice(0,10), recorded_tasks:1}));
  assert.throws(()=>benchmarkOperationalForecast(rows.slice(1)), /FORECAST_INPUT_INVALID/);
  assert.throws(()=>benchmarkOperationalForecast([...rows].reverse()), /FORECAST_INPUT_INVALID/);
  for (const patch of [{date_utc:"2026-02-30"},{date_utc:"2026-02-12T00:00:00Z"},{date_utc:rows[4].date_utc},{recorded_tasks:"1"},{recorded_tasks:-1},{recorded_tasks:1.2},{recorded_tasks:Infinity},{recorded_tasks:1e9},{recorded_tasks:null}]) {
    const bad=rows.map((r,i)=>i===3?{...r,...patch}:r);
    assert.throws(()=>benchmarkOperationalForecast(bad), /FORECAST_INPUT_INVALID/);
  }
  assert.throws(()=>benchmarkOperationalForecast(Array(28).fill(null)), /FORECAST_INPUT_INVALID/);
});

test("quantitative specialist prompts require explicit evidence and comparable denominators", async () => {
  const {registerHooks} = await import("node:module");
  const hook = registerHooks({resolve(spec, context, next) {
    if (spec === "@/lib/hocker-agi-canon") return {url:new URL("../src/lib/hocker-agi-canon.ts", import.meta.url).href, shortCircuit:true};
    return next(spec,context);
  }});
  let operational, canon;
  try {
    operational=await import("../src/lib/hocker-agi-operational.ts");
    canon=await import("../src/lib/hocker-agi-canon.ts");
  } finally { hook.deregister(); }
  const prompt=id=>operational.buildCanonicalProfilePrompt(canon.getHockerAgiCanon(id));
  assert.match(prompt("curvewind"), /fuera de muestra.*persistencia.*incertidumbre/);
  assert.match(prompt("numia"), /moneda.*comprometido.*no es cero/);
  assert.match(prompt("nova_ads"), /CTR= clics\/impresiones.*CPC= gasto\/clics.*CPL= gasto\/leads/);
  assert.match(prompt("revia"), /ganadas.*perdidas.*abiertas.*cohorte/);
  assert.match(prompt("hostia"), /observación puntual.*no demuestra uptime/);
  for (const agi of canon.HOCKER_AGI_CANON) {
    assert.match(prompt(agi.id), /No ejecutes acciones externas/);
  }
  assert.doesNotMatch(prompt("nova"), /CTR= clics/);
});

test("extended Curvewind benchmark selects using calibration only and compares three baselines", async () => {
  const { benchmarkExtendedOperationalForecast } = await import("../src/lib/agi-eval-suites.ts");
  const rows = Array.from({length:112}, (_, i) => ({
    date_utc: new Date(Date.UTC(2026,0,i+1)).toISOString().slice(0,10), recorded_tasks:i
  }));
  const result = benchmarkExtendedOperationalForecast(rows);
  assert.equal(result.version, "curvewind-operational-forecast-v2");
  assert.deepEqual([result.initial_days,result.calibration_days,result.holdout_days],[56,28,28]);
  assert.equal(result.selected_window_days, 7);
  assert.deepEqual(result.calibration_mae, {moving_average_7:4,moving_average_28:14.5});
  assert.equal(result.holdout[0].date_utc, rows[84].date_utc);
  assert.equal(result.holdout[0].forecast,80);
  assert.equal(result.holdout[0].persistence,83);
  assert.equal(result.holdout[0].seasonal_persistence_7,77);
  assert.equal(result.selected.mae,4);
  assert.equal(result.selected.mean_bias,-4);
  assert.equal(result.selected.event_day_mae,4);
  assert.equal(result.baselines.persistence.mae,1);
  assert.equal(result.baselines.seasonal_persistence_7.mae,7);
  assert.equal(result.empirical_radius,4);
  assert.equal(result.empirical_coverage,1);
  assert.equal(result.beats_all_baselines,false);
  assert.equal(result.qualification,"insufficient_for_generalization");
  const changed=rows.map((r,i)=>i===84?{...r,recorded_tasks:999}:r);
  const x=benchmarkExtendedOperationalForecast(changed);
  assert.equal(x.selected_window_days,result.selected_window_days);
  assert.deepEqual(x.calibration_mae,result.calibration_mae);
  assert.equal(x.empirical_radius,result.empirical_radius);
  assert.equal(x.holdout[0].forecast,result.holdout[0].forecast);
  assert.notEqual(x.holdout[1].forecast,result.holdout[1].forecast);
});

test("extended Curvewind reports sparse evidence and undefined zero-denominator metrics", async () => {
  const { benchmarkExtendedOperationalForecast } = await import("../src/lib/agi-eval-suites.ts");
  const rows = Array.from({length:112},(_,i)=>({date_utc:new Date(Date.UTC(2026,0,i+1)).toISOString().slice(0,10),recorded_tasks:0}));
  const result=benchmarkExtendedOperationalForecast(rows);
  assert.equal(result.selected_window_days,7);
  assert.deepEqual(result.nonzero_days,{initial:0,calibration:0,holdout:0});
  assert.equal(result.selected.wape,null);
  assert.equal(result.selected.event_day_mae,null);
  assert.equal(result.selected.mae,0);
  assert.equal(result.selected.actual_total,0);
  assert.equal(result.selected.predicted_total,0);
  assert.equal(result.beats_all_baselines,false);
  assert.equal(result.qualification,"insufficient_for_generalization");
  assert.throws(()=>benchmarkExtendedOperationalForecast(rows.slice(1)),/FORECAST_INPUT_INVALID/);
  assert.throws(()=>benchmarkExtendedOperationalForecast([...rows].reverse()),/FORECAST_INPUT_INVALID/);
  assert.throws(()=>benchmarkExtendedOperationalForecast(rows.map((r,i)=>i===84?{...r,recorded_tasks:null}:r)),/FORECAST_INPUT_INVALID/);
  assert.throws(()=>benchmarkExtendedOperationalForecast(Array(112)),/FORECAST_INPUT_INVALID/);
});
