import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const read = path => readFile(new URL("../" + path, import.meta.url), "utf8");

test("NOVA conversational persona is an active public reply contract, not an unused profile", async () => {
  const [source, runtime] = await Promise.all([read("src/lib/novaPersona.ts"), read("src/lib/unified-nova-chat-runtime.ts")]);
  const exports = {};
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, { exports });
  const prompt = exports.NOVA_PROFILE.systemPrompt;
  for (const requirement of [/femenino/i, /español de México/i, /salud[oa]/i, /una o dos frases/i, /no.*informe/i, /no.*invent/i, /Owner Gate/i, /no.*afirmes.*salud.*memoria/i]) {
    assert.match(prompt, requirement);
  }
  assert.match(runtime, /import \{ NOVA_PROFILE, novaConversationStyle \} from "@\/lib\/novaPersona"/);
  const system = runtime.slice(runtime.indexOf("const system = ["), runtime.indexOf("const baseMessages:"));
  assert.ok(system.indexOf("context.system") >= 0);
  assert.match(system, /specialist\.id !== nova\.id \? buildCanonicalProfilePrompt\(specialist\) : ""/);
  assert.ok(system.indexOf("NOVA_PROFILE.systemPrompt") > system.indexOf("context.system"));
  assert.ok(system.indexOf("mcpPrompt") > system.indexOf("NOVA_PROFILE.systemPrompt"));
  assert.match(system, /Owner Gate/);
});

test("dedicated engine signal is shown only as separate technical detail", async () => {
  const ui = await read("src/components/NovaRealtimeChat.tsx");
  const header = ui.slice(ui.indexOf("<header"), ui.indexOf("{showDetail ?"));
  assert.match(header, /Asistente personal/);
  assert.doesNotMatch(header, /serviceLabel\(novaStatus\)/);
  assert.match(ui, /Motor dedicado de respaldo: \{serviceLabel\(novaStatus\)\}/);
  assert.match(ui, /no mide la disponibilidad del chat principal/);
  assert.match(ui, /Aprobaciones sin verificar/);
});
