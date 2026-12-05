import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const checker = fileURLToPath(
  new URL("./check_performance_budget.mjs", import.meta.url),
);
const sharedJs = "export const value = 42;";
const petCss = ".pet { color: blue; }";
const sharedCss = "body { margin: 0; }";

function runFixture(t, sharedNames) {
  const root = fs.mkdtempSync(path.join(tmpdir(), "pet-budget-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dist = path.join(root, "dist");
  const assets = path.join(dist, "assets");
  fs.mkdirSync(assets, { recursive: true });
  const preload = (name) => `<link rel="modulepreload" href="/assets/${name}">`;
  const script = (name) =>
    `<script type="module" src="assets/${name}"></script>`;
  const style = (url) => `<link href="${url}" rel="stylesheet">`;
  for (const [name, content] of Object.entries({
    "pet-entry.js": "export {};",
    "panel-entry.js": "export default 1;",
    "pet.css": petCss,
    "shared.css": sharedCss,
    ...Object.fromEntries(sharedNames.map((name) => [name, sharedJs])),
  })) {
    fs.writeFileSync(path.join(assets, name), content);
  }
  fs.writeFileSync(
    path.join(dist, "pet.html"),
    [
      script("pet-entry.js"),
      preload("panel-entry.js"),
      ...sharedNames.map(preload),
      style("/assets/pet.css"),
      style("/assets/shared.css"),
      style("./assets/shared.css"),
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(dist, "panel.html"),
    [
      script("panel-entry.js"),
      preload("pet-entry.js"),
      ...sharedNames.map(script),
    ].join("\n"),
  );
  const result = spawnSync(process.execPath, [checker, dist], {
    encoding: "utf8",
  });
  return {
    result,
    report: path.join(root, "artifacts", "performance-budget-report.json"),
  };
}

test("budgets the shared script by reference and counts each pet stylesheet once", (t) => {
  const { result, report } = runFixture(t, ["renamed-runtime.js"]);
  assert.equal(result.status, 0, result.stderr);
  const { rows } = JSON.parse(fs.readFileSync(report, "utf8"));
  const js = rows.find((row) => row.id === "speciesJs");
  assert.equal(js.fileName, "renamed-runtime.js");
  assert.equal(js.currentGzipBytes, gzipSync(sharedJs).length);
  const css = rows.find((row) => row.id === "petCss");
  assert.equal(
    css.currentGzipBytes,
    gzipSync(petCss).length + gzipSync(sharedCss).length,
  );
});

test("reports a missing shared chunk", (t) => {
  const { result } = runFixture(t, []);
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /Expected exactly one shared JS chunk in pet.html and panel.html, found 0/,
  );
});

test("reports ambiguous shared chunks", (t) => {
  const { result } = runFixture(t, ["one.js", "two.js"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /found 2: assets\/one\.js, assets\/two\.js/);
});
