import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";

const source = await readFile(new URL("../src/lib/agi-queue-lock.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
function fixture(records, { countUnavailable = false, inconsistentRows = false, queryError = false } = {}) {
  const reads = [];
  const sb = {
    from(table) {
      assert.equal(table, "agi_action_queue");
      const q = { project: null, statuses: null, exact: false, max: null };
      return {
        select(columns, options) { q.exact = options?.count === "exact"; return this; },
        eq(column, value) { assert.equal(column, "project_id"); q.project = value; return this; },
        in(column, values) { assert.equal(column, "status"); q.statuses = Array.from(values); return this; },
        order(column, options) { assert.equal(column, "created_at"); assert.equal(options.ascending, false); return this; },
        limit(n) {
          q.max = n;
          reads.push(q);
          const matching = records.filter(row => row.project_id === q.project && (!q.statuses || q.statuses.includes(row.status))).sort((a,b)=>b.created_at-a.created_at);
          return Promise.resolve({ data: q.exact && inconsistentRows ? [] : matching.slice(0,n), count: q.exact && !countUnavailable ? matching.length : null, error: q.exact && queryError ? {message:"fixture"} : null });
        }
      };
    }
  };
  const exports = {};
  vm.runInNewContext(compiled, {exports, require(name) { assert.equal(name, "@/lib/supabase-admin"); return {createAdminSupabase:()=>sb}; }, process:{env:{}}, Date});
  return { get: exports.getAgiQueueLock, reads };
}
const row = (id, status, created_at, project_id="hocker-one") => ({id,status,created_at,project_id});

test("older blockers cannot disappear behind the recent display window", async () => {
  const records = [row("old","needs_approval",0), ...Array.from({length:120},(_,i)=>row("done"+i,"executed",i+1)), row("foreign","approved",200,"other")];
  const {get,reads} = fixture(records);
  const lock = await get("hocker-one");
  assert.equal(lock.source,"supabase");
  assert.equal(lock.locked,true);
  assert.equal(lock.can_start_new_task,false);
  assert.equal(lock.blocking_count,1);
  assert.equal(lock.total_recent,80);
  assert.equal(lock.active_actions[0].id,"old");
  assert.equal(reads.length,2);
  assert.equal(reads[1].exact,true);
  assert.equal(reads[1].project,"hocker-one");
});
test("count is exact even when only eight blocking records are displayed", async () => {
  const {get} = fixture(Array.from({length:15},(_,i)=>row("pending"+i,"approved",i)));
  const lock=await get("hocker-one");
  assert.equal(lock.blocking_count,15);
  assert.equal(lock.active_actions.length,8);
  assert.equal(lock.can_start_new_task,false);
});
test("no blockers is clear only with an exact successful count", async () => {
  const clear=await fixture([row("done","executed",1),row("other","approved",2,"other")]).get("hocker-one");
  assert.equal(clear.source,"supabase");
  assert.equal(clear.can_start_new_task,true);
  assert.equal(clear.blocking_count,0);
  for (const options of [{countUnavailable:true},{inconsistentRows:true},{queryError:true}]) {
    const lock=await fixture([row("pending","approved",1)],options).get("hocker-one");
    assert.equal(lock.source,"safe_fallback");
    assert.equal(lock.can_start_new_task,false);
    assert.equal(lock.locked,true);
  }
});
