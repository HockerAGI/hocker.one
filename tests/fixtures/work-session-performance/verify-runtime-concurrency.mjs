import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import vm from "node:vm";

// Real PostgreSQL, synthetic rows and a deliberately limited query adapter.
// The candidate function is exact; Supabase Auth, PostgREST, remote providers
// and application routing are not exercised by this test.
const container = process.env.PG_CONTAINER;
assert.match(container ?? "", /^[a-f0-9]{12,64}$/);
const source = await readFile("_nova_candidate/src/lib/agi-action-execution.ts", "utf8");
const sourceBytes = Buffer.from(source);
assert.equal(createHash("sha1").update("blob " + sourceBytes.length + "\0").update(sourceBytes).digest("hex"),
  "37c7c79d364bdc1d8eceeaccea5825421c62895a", "exact candidate source blob");
const begin = source.indexOf("export async function finalizeClaimedAgiAction(");
const end = source.indexOf("export async function listAgiActions(", begin);
assert.ok(begin >= 0 && end > begin);
const functionText = source.slice(begin,end).replace(/^export /,"");
const code = stripTypeScriptTypes(functionText, { mode: "strip" });

const psqlArgs = ["exec","-i",container,"psql","-X","-qAt","-v","ON_ERROR_STOP=1","-U","postgres","-d","hocker_validation"];
function openSession() {
  const child = spawn("docker", psqlArgs, { stdio: ["pipe","pipe","pipe"] });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  const done = new Promise((resolve,reject) => {
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve(stdout.trim()) :
      reject(new Error("fixture psql exit " + code + ": " + stderr.slice(-800))));
  });
  // Prevent unhandled rejection while the lock-holder is being observed.
  done.catch(() => {});
  return { child, done, output: () => stdout };
}
async function sql(statement) {
  const session = openSession();
  session.child.stdin.end(statement + "\n");
  return session.done;
}
const quote = value => "'" + String(value).replaceAll("'","''") + "'";
const literal = value => value === null ? "NULL" : typeof value === "object" ? quote(JSON.stringify(value)) + "::jsonb" : quote(value);
const allowedPatch = new Set(["status","execution_result","locked_at","lock_owner","updated_at"]);
const allowedFilters = new Set(["project_id","id","status","lock_owner"]);
function queryAdapter() {
  const filters = [];
  let patch;
  return {
    from(table) { assert.equal(table,"agi_action_queue"); return this; },
    update(value) { patch = value; return this; },
    eq(key,value) { assert.ok(allowedFilters.has(key)); filters.push([key,value]); return this; },
    select(columns) { assert.equal(columns,"*"); return this; },
    async maybeSingle() {
      assert.ok(patch && Object.keys(patch).every(k => allowedPatch.has(k)));
      assert.deepEqual(filters.map(([k])=>k),["project_id","id","status","lock_owner"]);
      const assignments = Object.entries(patch).map(([k,v])=>k+"="+literal(v)).join(",");
      const where = filters.map(([k,v])=>k+"="+literal(v)).join(" AND ");
      try {
        const result = JSON.parse(await sql("SET application_name='hocker-finalizer-fixture'; SET statement_timeout='20s'; WITH changed AS (UPDATE public.agi_action_queue SET "+assignments+" WHERE "+where+" RETURNING *) SELECT coalesce(json_agg(changed),'[]'::json)::text FROM changed;"));
        assert.ok(result.length <= 1);
        return { data:result[0] ?? null,error:null };
      } catch (error) {
        return { data:null,error:{ message:String(error.message) } };
      }
    },
  };
}
const finalizer = vm.runInNewContext(code+"\nfinalizeClaimedAgiAction;", { createAdminSupabase:queryAdapter });
await sql(`
  DO $$ BEGIN
    IF current_database()<>'hocker_validation' OR current_setting('server_version_num')::int<>170006 THEN
      RAISE EXCEPTION 'isolated PostgreSQL 17.6 required';
    END IF;
  END $$;
  ALTER TABLE public.agi_action_queue ADD COLUMN project_id text NOT NULL,
    ADD COLUMN status text NOT NULL CHECK (status IN ('executing','executed','execution_failed')),
    ADD COLUMN lock_owner text, ADD COLUMN locked_at timestamptz,
    ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN execution_result jsonb NOT NULL DEFAULT '{}'::jsonb;
  ALTER TABLE public.agi_action_queue ADD CONSTRAINT fixture_force_failure
    CHECK (NOT (execution_result @> '{"force_db_error":true}'::jsonb));
`);
const id = "20000000-0000-4000-8000-000000000001";
const claim = { id, project_id:"fixture-a",status:"executing",lock_owner:"worker-a",locked_at:"2026-12-13T00:00:00Z" };
async function reset(owner="worker-a") {
  await sql("DELETE FROM public.agi_action_queue; INSERT INTO public.agi_action_queue(id,project_id,status,lock_owner,locked_at) VALUES ("+quote(id)+",'fixture-a','executing',"+quote(owner)+",now());");
}
async function row() {
  return JSON.parse(await sql("SELECT row_to_json(q)::text FROM public.agi_action_queue q WHERE id="+quote(id)+";"));
}
async function until(predicate,label) {
  const deadline=Date.now()+10000;
  while(Date.now()<deadline) {
    if(await predicate()) return;
    await delay(100);
  }
  throw new Error("Timed out: "+label);
}
await reset();
// Force both independent UPDATE sessions to wait on the same row lock before
// releasing it, proving overlap rather than relying on scheduling luck.
const holder = openSession();
let concurrent;
try {
  holder.child.stdin.write("BEGIN; SELECT id FROM public.agi_action_queue WHERE id="+quote(id)+" FOR UPDATE;\n\\echo fixture_lock_ready\n");
  await until(()=>holder.output().includes("fixture_lock_ready"),"holder row lock");
  concurrent = Promise.allSettled([
    finalizer(claim,{status:"executed",execution_result:{ok:true,winner:"a"}}),
    finalizer(claim,{status:"execution_failed",execution_result:{ok:false,winner:"b"}}),
  ]);
  await until(async()=>Number(await sql("SELECT count(*) FROM pg_stat_activity WHERE application_name='hocker-finalizer-fixture' AND wait_event_type='Lock'"))===2,"both concurrent updates blocked");
} finally {
  holder.child.stdin.end("COMMIT;\n\\q\n");
  await holder.done;
}
const outcomes=await concurrent;
assert.equal(outcomes.filter(x=>x.status==="fulfilled").length,1);
const loser=outcomes.find(x=>x.status==="rejected");
assert.equal(loser.reason.status,409);
assert.equal(loser.reason.message,"AGI_EXECUTION_CLAIM_LOST_RECONCILIATION_REQUIRED");
const winner=outcomes.find(x=>x.status==="fulfilled").value;
const persisted=await row();
assert.equal(persisted.status,winner.status);
assert.equal(persisted.execution_result.winner,winner.execution_result.winner);
assert.equal(persisted.lock_owner,null);
assert.equal(persisted.locked_at,null);
console.log("PASS: two simultaneously blocked PostgreSQL sessions; one terminal commit and one 409");
await reset("worker-b");
await assert.rejects(finalizer(claim,{status:"executed"}),{status:409});
assert.equal((await row()).lock_owner,"worker-b");
await assert.rejects(finalizer({...claim,project_id:"fixture-b",lock_owner:"worker-b"},{status:"executed"}),{status:409});
assert.equal((await row()).status,"executing");
console.log("PASS: stale claim and cross-project finalization rejected");
await reset();
await assert.rejects(finalizer(claim,{status:"executed",execution_result:{force_db_error:true}}),{status:503,message:"AGI_EXECUTION_RESULT_PERSISTENCE_UNCONFIRMED"});
assert.equal((await row()).lock_owner,"worker-a");
assert.equal((await row()).status,"executing");
console.log("PASS: actual database constraint error becomes 503; lock remains");
const failed=await finalizer(claim,{status:"execution_failed",execution_result:{ok:false,automatic_retry:true}});
assert.equal(failed.execution_result.provider_outcome,"unconfirmed");
assert.equal(failed.execution_result.reconciliation_required,true);
assert.equal(failed.execution_result.automatic_retry,false);
assert.equal((await row()).execution_result.automatic_retry,false);
console.log("PASS: uncertain failure persisted without automatic retry");
