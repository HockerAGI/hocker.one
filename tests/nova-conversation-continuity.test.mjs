import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
const read = file => readFile(new URL("../" + file, import.meta.url), "utf8");
async function load(file, env = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(await read(file), {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText, {exports,process:{env}});
  return exports;
}
test("NOVA distinguishes opening and continued conversation using actual assistant history", async () => {
  const {novaConversationStyle: style} = await load("src/lib/novaPersona.ts");
  assert.match(style([{role:"user",content:"Hola"}]), /inicio/);
  assert.match(style([{role:"user",content:"Hola"},{role:"assistant",content:"Hola, Hocker."},{role:"user",content:"Dame el estatus del ecosistema"}]), /no empieces con Hola/);
  const runtime = await read("src/lib/unified-nova-chat-runtime.ts");
  assert.match(runtime,/novaConversationStyle\(context.messages\)/);
});
test("bounded project overview uses scoped Cloudflare path only without action or tool intent", async () => {
  const {novaProjectOverviewRequest: overview,novaChatFreeOnlyRequest: free} = await load("src/lib/cloudflare-zero-credit-policy.ts",{NOVA_CHAT_FREE_ONLY:"true"});
  const input = {project_id:"hocker-one",message:"Dame el estatus del ecosistema"};
  assert.equal(overview(input.message),true);
  assert.equal(free(input),true);
  assert.equal(free({...input,allow_actions:true}),false);
  assert.equal(free({...input,tools_requested:true}),false);
  assert.equal(free({...input,project_id:"other"}),false);
  for (const message of ["Dame el estatus del ecosistema y corrige GitHub","Dame el estado de pagos","Dame el estatus del ecosistema e investiga fuentes"]) {
    assert.equal(overview(message),false);
    assert.equal(free({...input,message}),false);
  }
  const disabled = await load("src/lib/cloudflare-zero-credit-policy.ts");
  assert.equal(disabled.novaChatFreeOnlyRequest(input),false);
});
test("overview uses only server-derived authorized project summary and preserves unknown counts", async () => {
  const runtime = await read("src/lib/unified-nova-chat-runtime.ts");
  assert.match(runtime,/freeOnlyChat && novaProjectOverviewRequest\(params.message\)/);
  assert.match(runtime,/getVerifiedAgiRuntimeSummary\(params.project_id, \{ allowProtectedReads: true \}\)/);
  assert.match(runtime,/verified.agents \? summary.counts.agents : null/);
  assert.match(runtime,/verified.tasks \? summary.counts.tasks : null/);
  assert.match(runtime,/project_overview_read: overviewRequested/);
  assert.match(runtime,/freeOnlyChat \? \[\] : await buildAgiNativeMcpTools/);
});
