import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const require=createRequire(import.meta.url);
test("Capacitor, native-run, and simple-plist resolve patched plist without CLI downgrade",()=>{
  const cli=createRequire(require.resolve("@capacitor/cli/package.json"));
  const native=createRequire(cli.resolve("native-run/package.json"));
  const simple=createRequire(cli.resolve("simple-plist/package.json"));
  const plistPath=cli.resolve("plist");
  assert.equal(native.resolve("plist"),plistPath);
  assert.equal(simple.resolve("plist"),plistPath);
  const plist=cli("plist"),simplePlist=cli("simple-plist");
  const valid={CFBundleIdentifier:"com.hocker.fixture",enabled:true,values:["one",2]};
  assert.deepEqual(plist.parse(plist.build(valid)),valid);
  assert.deepEqual(simplePlist.parse(plist.build(valid)),valid);
  assert.deepEqual(plist.parse(simplePlist.stringify(valid)),valid);
  assert.deepEqual(plist.parseBinary(plist.buildBinary(valid)),valid);
  for(const [bin,version] of [["@capacitor/cli/bin/capacitor","8.7.1"],["native-run/bin/native-run","2.0.3"]]){
    const result=spawnSync(process.execPath,[cli.resolve(bin),"--version"],{encoding:"utf8",timeout:15000});
    assert.equal(result.status,0);
    assert.equal(result.stdout.trim(),version);
  }
});

test("patched binary plist rejects circular references and malformed truncation",()=>{
  const plist=require("plist");
  const valid=Buffer.from(plist.buildBinary(["fixture"]));
  assert.deepEqual(plist.parseBinary(valid),["fixture"]);
  // A single-element array starts at offset 8 and initially references object 1.
  // A cyclic fixture replaces that one reference; no large payload or external input.
  assert.equal(valid[8],0xa1);assert.equal(valid[9],1);
  const cyclic=Buffer.from(valid);cyclic[9]=0;
  assert.throws(()=>plist.parseBinary(cyclic));
  assert.throws(()=>plist.parseBinary(valid.subarray(0,valid.length-10)));
});
