import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const readJson = async (path) => JSON.parse(
  await readFile(new URL(`../${path}`, import.meta.url), "utf8"),
);

const parseVersion = (version) => String(version ?? "")
  .replace(/^v/, "")
  .split(".")
  .map((part) => Number.parseInt(part, 10));

const atLeast = (version, minimum) => {
  const current = parseVersion(version);
  const required = parseVersion(minimum);
  for (let i = 0; i < Math.max(current.length, required.length); i += 1) {
    const a = current[i] ?? 0;
    const b = required[i] ?? 0;
    if (a > b) return true;
    if (a < b) return false;
  }
  return true;
};

test("brace-expansion vulnerable 1.1.x release is overridden", async () => {
  const manifest = await readJson("package.json");
  const lockfile = await readJson("package-lock.json");

  assert.equal(manifest.overrides?.["brace-expansion"], "1.1.21");
  assert.ok(atLeast(lockfile.packages?.["node_modules/brace-expansion"]?.version, "1.1.21"));

  for (const [path, metadata] of Object.entries(lockfile.packages ?? {})) {
    if (!path.endsWith("node_modules/brace-expansion")) continue;
    const version = metadata?.version;
    assert.ok(atLeast(version, "1.1.21"), `${path} must use a patched brace-expansion release`);
  }
});

test("postcss vulnerable releases are overridden", async () => {
  const manifest = await readJson("package.json");
  const lockfile = await readJson("package-lock.json");

  assert.equal(manifest.devDependencies?.postcss, "8.5.23");
  assert.equal(manifest.overrides?.postcss, "8.5.23");
  assert.equal(lockfile.packages?.["node_modules/postcss"]?.version, "8.5.23");
});

test("js-yaml and glob are pinned beyond their newly reported vulnerable releases", async () => {
  const manifest = await readJson("package.json");
  const lockfile = await readJson("package-lock.json");

  assert.equal(manifest.overrides?.["js-yaml"], "4.3.3");
  assert.equal(manifest.overrides?.glob, "15.0.14");
  assert.equal(manifest.overrides?.rimraf, "6.1.5");
  const rimrafEntries = Object.entries(lockfile.packages ?? {}).filter(([path, metadata]) =>
    path.endsWith("node_modules/rimraf") || metadata?.name === "rimraf");
  assert.ok(rimrafEntries.length > 0);
  for (const [path, metadata] of rimrafEntries) assert.equal(metadata.version, "6.1.5", path);
  const globEntries = Object.entries(lockfile.packages ?? {}).filter(([path, metadata]) =>
    path.endsWith("node_modules/glob") || metadata?.name === "glob");
  assert.ok(globEntries.length > 0);
  for (const [path, metadata] of globEntries) {
    assert.equal(metadata.version, "15.0.14", path);
  }

  const yamlEntries = Object.entries(lockfile.packages ?? {}).filter(([path, metadata]) =>
    path.endsWith("node_modules/js-yaml") || metadata?.name === "js-yaml");
  assert.ok(yamlEntries.length > 0);
  for (const [path, metadata] of yamlEntries) {
    assert.equal(metadata.version, "4.3.3", path);
  }
});

test("glob excludes descendants without suppressing literal-name siblings", async () => {
  const { createRequire } = await import("node:module");
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const require = createRequire(import.meta.url);
  const cliRequire = createRequire(require.resolve("@capacitor/cli"));
  const rimrafRequire = createRequire(cliRequire.resolve("rimraf"));
  const { globSync } = rimrafRequire("glob");
  const cwd = await mkdtemp(join(tmpdir(), "hocker-glob-"));
  try {
    for (const name of ["matched[1]", "matched1", "regular"]) {
      await mkdir(join(cwd, name));
      await writeFile(join(cwd, name, "child.txt"), "fixture");
    }
    assert.deepEqual(globSync("**/*", { cwd, includeChildMatches: false }).sort(),
      ["matched1", "matched[1]", "regular"].sort());
    assert.deepEqual(globSync("**/*.txt", { cwd }).sort(),
      ["matched1/child.txt", "matched[1]/child.txt", "regular/child.txt"].sort());
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("glob respects childrenIgnored for literal path prefixes", async () => {
  const { createRequire } = await import("node:module");
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const require = createRequire(import.meta.url);
  const cliRequire = createRequire(require.resolve("@capacitor/cli"));
  const rimrafRequire = createRequire(cliRequire.resolve("rimraf"));
  const { globSync } = rimrafRequire("glob");
  const cwd = await mkdtemp(join(tmpdir(), "hocker-glob-ignore-"));
  try {
    for (const name of ["excluded", "included"]) {
      await mkdir(join(cwd, name));
      await writeFile(join(cwd, name, "child.txt"), "fixture");
    }
    const ignore = { childrenIgnored: (entry) => entry.name === "excluded" };
    assert.deepEqual(globSync("excluded/child.txt", { cwd, ignore }), []);
    assert.deepEqual(globSync("excluded/*.txt", { cwd, ignore }), []);
    assert.deepEqual(globSync("included/child.txt", { cwd, ignore }), ["included/child.txt"]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("Capacitor CLI's patched rimraf preserves scoped temporary-tree cleanup", async () => {
  const { createRequire } = await import("node:module");
  const { mkdtemp, mkdir, writeFile, readdir, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const require = createRequire(import.meta.url);
  const cliRequire = createRequire(require.resolve("@capacitor/cli"));
  const { rimraf } = cliRequire("rimraf");
  const cwd = await mkdtemp(join(tmpdir(), "hocker-rimraf-"));
  try {
    for (const name of ["obsolete-one", "obsolete-two", "retain", "literal"]) {
      await mkdir(join(cwd, name));
      await writeFile(join(cwd, name, "child.txt"), "fixture");
    }
    assert.equal(rimraf.sync(join(cwd, "literal")), true);
    assert.equal(await rimraf("obsolete-*", { glob: { cwd } }), true);
    assert.deepEqual(await readdir(cwd), ["retain"]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("nanoid legacy line is pinned beyond GHSA-2v37-7h3g-55p8", async () => {
  const manifest = await readJson("package.json");
  const lockfile = await readJson("package-lock.json");

  assert.equal(manifest.overrides?.nanoid, "3.3.18");

  for (const [path, metadata] of Object.entries(lockfile.packages ?? {})) {
    if (!path.endsWith("node_modules/nanoid")) continue;
    const version = metadata?.version;
    assert.ok(atLeast(version, "3.3.18"), `${path} must use nanoid >= 3.3.18; found ${version}`);
  }
});

test("CI audits production and development dependencies", async () => {
  const workflow = await readFile(
    new URL("../.github/workflows/ci.yml", import.meta.url),
    "utf8",
  );

  assert.match(workflow, /name: Full dependency audit/);
  assert.match(workflow, /npm audit --audit-level=high/);
  assert.doesNotMatch(workflow, /npm audit --omit=dev/);
});


// An absent transitive package is not a vulnerable installed version.
const assertUuidAuditFloor = (packages) => {
  const entries = Object.entries(packages);
  const uuidEntries = entries.filter(([path, metadata]) =>
    /(^|\/)node_modules\/uuid$/.test(path) || metadata?.name === "uuid");
  const referencesUuid = entries.some(([, metadata]) =>
    ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].some((field) =>
      Object.entries(metadata?.[field] ?? {}).some(([name, spec]) =>
        name === "uuid" || String(spec).startsWith("npm:uuid@"))));
  if (referencesUuid) {
    assert.ok(uuidEntries.length > 0, "uuid is referenced but absent from the lockfile");
  }
  for (const [path, metadata] of uuidEntries) {
    assert.match(String(metadata?.version ?? ""), /^\d+\.\d+\.\d+$/, path);
    assert.ok(atLeast(metadata.version, "11.1.1"), `${path} must use uuid >= 11.1.1`);
  }
};

test("uuid floor permits removal but rejects missing, malformed and vulnerable versions", () => {
  assert.doesNotThrow(() => assertUuidAuditFloor({ "": { dependencies: {} } }));
  assert.throws(() => assertUuidAuditFloor({ "": { dependencies: { uuid: "^11.1.1" } } }));
  assert.throws(() => assertUuidAuditFloor({ "node_modules/uuid": { version: "11.1.0" } }));
  assert.throws(() => assertUuidAuditFloor({ "node_modules/uuid": { version: "invalid" } }));
  assert.throws(() => assertUuidAuditFloor({
    "node_modules/uuid": { version: "11.1.1" },
    "node_modules/other/node_modules/uuid": { version: "10.0.0" },
  }));
  assert.doesNotThrow(() => assertUuidAuditFloor({ "node_modules/uuid": { version: "11.1.1" } }));
});

test("known high/moderate audit floors are pinned across the lockfile", async () => {
  const manifest = await readJson("package.json");
  const lockfile = await readJson("package-lock.json");

  assert.equal(manifest.dependencies?.sharp, "0.35.6");
  assert.equal(manifest.overrides?.sharp, "0.35.6");
  assert.equal(manifest.overrides?.["@xmldom/xmldom"], "0.9.12");
  assert.equal(manifest.overrides?.["js-yaml"], "4.3.3");
  assert.equal(manifest.overrides?.uuid, "11.1.1");

  assert.ok(atLeast(lockfile.packages?.["node_modules/sharp"]?.version, "0.35.6"));
  assert.ok(atLeast(lockfile.packages?.["node_modules/@xmldom/xmldom"]?.version, "0.9.12"));
  assert.ok(atLeast(lockfile.packages?.["node_modules/js-yaml"]?.version, "4.3.3"));
  assertUuidAuditFloor(lockfile.packages ?? {});
});

test("tar is pinned beyond the vulnerable <=8.2.0 range and usable from Capacitor CLI", async () => {
  const manifest = await readJson("package.json");
  const lockfile = await readJson("package-lock.json");
  assert.equal(manifest.overrides?.tar, "8.2.3");
  const tarEntries = Object.entries(lockfile.packages ?? {}).filter(([path]) => path.endsWith("node_modules/tar"));
  assert.ok(tarEntries.length > 0);
  for (const [path, metadata] of tarEntries) {
    assert.equal(metadata.version, "8.2.3", path);
  }
  const { createRequire } = await import("node:module");
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const require = createRequire(import.meta.url);
  const cliRequire = createRequire(require.resolve("@capacitor/cli"));
  const tar = cliRequire("tar");
  const { extractTemplate } = cliRequire("./util/template.js");
  const dir = await mkdtemp(join(tmpdir(), "hocker-tar-"));
  try {
    const source = join(dir, "source");
    const output = join(dir, "output");
    const archive = join(dir, "fixture.tar.gz");
    await mkdir(source);
    await mkdir(output);
    await writeFile(join(source, "fixture.txt"), "HOCKER regression fixture");
    // tar v8 uses awaited async commands or separate Sync functions.
    await tar.create({ cwd: source, file: archive, gzip: true }, ["fixture.txt"]);
    await extractTemplate(archive, output);
    assert.equal(await readFile(join(output, "fixture.txt"), "utf8"), "HOCKER regression fixture");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("minimatch uses patched 11.0.26 with its compatible brace expansion and remains usable by glob", async () => {
  const manifest = await readJson("package.json");
  const lockfile = await readJson("package-lock.json");
  assert.equal(manifest.overrides?.minimatch?.["."], "11.0.26");
  assert.equal(manifest.overrides?.minimatch?.["brace-expansion"], "5.1.6");
  const entries = Object.entries(lockfile.packages ?? {}).filter(([path]) => path.endsWith("node_modules/minimatch"));
  assert.ok(entries.length > 0);
  for (const [path, metadata] of entries) assert.equal(metadata.version, "11.0.26", path);
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const globRequire = createRequire(require.resolve("glob"));
  const { minimatch } = globRequire("minimatch");
  assert.equal(minimatch("src/lib/verify.ts", "**/*.{ts,tsx}"), true);
  assert.equal(minimatch("src/lib/verify.js", "**/*.{ts,tsx}"), false);
});

test("Axios and the CSS selector parser use the exact patched releases", async () => {
  const manifest = await readJson("package.json");
  const lockfile = await readJson("package-lock.json");
  for (const [name, version] of [["axios", "1.22.0"], ["postcss-selector-parser", "6.1.6"]]) {
    assert.equal(manifest.overrides?.[name], version);
    const entries = Object.entries(lockfile.packages ?? {}).filter(([path, metadata]) =>
      path.endsWith("node_modules/" + name) || metadata?.name === name);
    assert.ok(entries.length > 0, name + " must be present in the lockfile");
    for (const [path, metadata] of entries) assert.equal(metadata.version, version, path);
  }
});

test("patched Axios and selector parser remain usable by their existing callers", async () => {
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const langfuseRequire = createRequire(require.resolve("langfuse-node"));
  const axios = langfuseRequire("axios");
  assert.equal(axios.VERSION, "1.22.0");
  // Normal request construction only; no remote request, credentials or model invocation.
  const client = axios.create({ baseURL: "https://example.invalid/api", allowAbsoluteUrls: false });
  assert.equal(client.getUri({ url: "/health", params: { page: 1 } }),
    "https://example.invalid/api/health?page=1");
  const selector = 'article > .card:hover, #hero[role="main"]';
  for (const parent of ["tailwindcss", "postcss-nested"]) {
    const parentRequire = createRequire(require.resolve(parent));
    const parser = parentRequire("postcss-selector-parser");
    assert.equal(parser().astSync(selector).toString(), selector, parent);
  }
});
