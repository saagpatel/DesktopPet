// The documented Lighthouse entry points must not report success when no
// Lighthouse CI config exists: a skipped run is not a passed check.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./lhci.sh", import.meta.url));
const pkg = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
);

function runWithoutConfig(env, configName) {
  const dir = mkdtempSync(join(tmpdir(), "lhci-no-config-"));
  try {
    if (configName)
      writeFileSync(join(dir, configName), "module.exports = {};\n");
    return spawnSync("bash", [script], {
      cwd: dir,
      env: { ...process.env, ...env },
      encoding: "utf8",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("both documented entry points run scripts/perf/lhci.sh", () => {
  assert.match(pkg.scripts["perf:lhci"], /scripts\/perf\/lhci\.sh/);
  assert.match(pkg.scripts["perf:lhci:prod"], /scripts\/perf\/lhci\.sh/);
});

test("perf:lhci fails when no Lighthouse config exists", () => {
  const result = runWithoutConfig({ LHCI_PROFILE: "" });
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /Lighthouse CI config not found/);
});

test("perf:lhci:prod fails when no Lighthouse config exists", () => {
  const result = runWithoutConfig({ LHCI_PROFILE: "production" });
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /Lighthouse CI config not found/);
});

test("the repository's Lighthouse config collects the built pages, warns only, and stays local", () => {
  const config = JSON.parse(
    readFileSync(new URL("../../.lighthouserc.json", import.meta.url), "utf8"),
  ).ci;
  assert.equal(config.collect.staticDistDir, "./dist");
  const levels = Object.values(config.assert.assertions).map((rule) =>
    Array.isArray(rule) ? rule[0] : rule,
  );
  assert.ok(levels.length > 0);
  assert.deepEqual([...new Set(levels)], ["warn"]);
  assert.equal(config.upload.target, "filesystem");
});

test("every config filename Lighthouse CI discovers passes the config check", () => {
  for (const name of [
    ".lighthouserc.cjs",
    "lighthouserc.yml",
    ".lighthouserc.yaml",
  ]) {
    const result = runWithoutConfig({ LHCI_PROFILE: "" }, name);
    assert.doesNotMatch(result.stderr, /Lighthouse CI config not found/, name);
  }
});
