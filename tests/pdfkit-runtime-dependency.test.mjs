import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const readJson = async (path) => JSON.parse(
  await readFile(new URL(`../${path}`, import.meta.url), "utf8"),
);

test("PDFKit remains a production dependency with matching declarations", async () => {
  const manifest = await readJson("package.json");
  const lockfile = await readJson("package-lock.json");
  const root = lockfile.packages?.[""];

  assert.equal(manifest.dependencies?.pdfkit, "0.21.0");
  assert.equal(manifest.devDependencies?.pdfkit, undefined);
  assert.equal(manifest.devDependencies?.["@types/pdfkit"], "0.17.6");

  assert.equal(root?.dependencies?.pdfkit, "0.21.0");
  assert.equal(lockfile.packages?.["node_modules/pdfkit"]?.version, "0.21.0");
  assert.equal(root?.devDependencies?.pdfkit, undefined);
  assert.equal(root?.devDependencies?.["@types/pdfkit"], "0.17.6");
});

test("deprecated jpeg-exif parser is absent from the lockfile", async () => {
  const lockfile = await readJson("package-lock.json");

  assert.equal(lockfile.packages?.["node_modules/jpeg-exif"], undefined);
  assert.equal(lockfile.dependencies?.["jpeg-exif"], undefined);
  assert.ok(!Object.keys(lockfile.packages ?? {}).some(path => path.endsWith("/jpeg-exif")));
});

test("audit export still imports PDFKit from the server runtime", async () => {
  const source = await readFile(
    new URL("../src/lib/export-audit.ts", import.meta.url),
    "utf8",
  );

  assert.match(source, /import PDFDocument from "pdfkit"/);
  assert.match(source, /new PDFDocument/);
  assert.match(source, /doc\.on\("data"/);
  assert.match(source, /doc\.end\(\)/);
});

test("PDFKit renders the multipage audit document stream", async () => {
  const { default: PDFDocument } = await import("pdfkit");
  const doc = new PDFDocument({ margin: 40, size: "A4" });
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on("data", chunk => chunks.push(Buffer.from(chunk)));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  doc.fontSize(18).text("HOCKER — Audit export", { align: "center" });
  doc.moveDown().fontSize(10).text("Fixture de auditoría: ñ y acentos.");
  doc.addPage().fontSize(13).text("Audit logs", { underline: true });
  doc.text(JSON.stringify({ fixture: true }));
  doc.end();
  const pdf = await done;
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  assert.match(pdf.toString("latin1"), /\/Count\s+2\b/);
  assert.match(pdf.toString("latin1"), /%%EOF\s*$/);
});

test("PDFKit remains external to the Next server webpack bundle", async () => {
  const config = await readFile(new URL("../next.config.ts", import.meta.url), "utf8");
  assert.match(config, /serverExternalPackages:\s*\[[^\]]*"pdfkit"/);
});
