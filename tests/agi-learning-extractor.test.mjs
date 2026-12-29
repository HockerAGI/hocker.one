import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("learning extractor only creates distilled candidates", async () => {
  const source = await read("src/lib/agi-learning-extractor.ts");
  assert.match(source, /export async function extractLearningCandidate/);
  assert.match(source, /submitSyntiaMemoryProposal/);
  assert.match(source, /learning_processed_at/);
  assert.match(source, /source_hash|source_refs/);
  assert.match(source, /confidence/);
  assert.doesNotMatch(source, /transcript\s*:/i);
  assert.doesNotMatch(source, /messages\s*:\s*\[/i);
});

test("sensitive or trivial chat is not promoted to shared memory", async () => {
  const source = await read("src/lib/agi-learning-extractor.ts");
  assert.match(source, /small[_ -]?talk|trivial/i);
  assert.match(source, /secret|sensitive|pii/i);
  assert.match(source, /return null/);
});

// The real extractor must not send private conversation text to a shared proposal,
// even when it resembles a material decision and contains unrecognized private facts.
import { registerHooks } from "node:module";
test("private session chat is excluded from automatic shared learning writes", async () => {
  const marker=Symbol.for("hocker.syntia.extractor.private.test");
  const calls=[];
  globalThis[marker]=calls;
  const hooks=registerHooks({resolve(specifier,context,nextResolve) {
    if(specifier==="@/lib/syntia-memory-write-gate") return {url:"data:text/javascript,export%20async%20function%20submitSyntiaMemoryProposal(...args)%7BglobalThis%5BSymbol.for('hocker.syntia.extractor.private.test')%5D.push(args)%7D",shortCircuit:true};
    if(specifier==="@/lib/supabase-admin") return {url:"data:text/javascript,export%20function%20createAdminSupabase()%7Bthrow%20new%20Error('unexpected%20private%20write')%7D",shortCircuit:true};
    return nextResolve(specifier,context);
  }});
  try {
    const {extractLearningCandidate}=await import(new URL("../src/lib/agi-learning-extractor.ts",import.meta.url).href);
    const input={project_id:"hocker-one",session_id:"local-session",agi_id:"nova",assistant_message_id:"local-assistant",user_message:"Decidimos conservar mi información privada de esta conversación.",assistant_message:"La regla es preservar los datos familiares de forma privada."};
    assert.equal(await extractLearningCandidate(input),null);
    assert.equal(calls.length,0);
    assert.equal(await extractLearningCandidate({...input,assistant_message_id:null}),null);
    assert.equal(calls.length,0);
    // The separate task path keeps the existing recommendation workflow.
    const {assistant_message_id,...task}=input;
    const candidate=await extractLearningCandidate(task);
    assert.ok(candidate);
    assert.equal(calls.length,1);
  } finally { hooks.deregister(); delete globalThis[marker]; }
});
