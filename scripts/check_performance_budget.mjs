#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const distDir = path.resolve(process.argv[2] ?? path.join(repoRoot, "dist"));
const artifactsDir = path.join(path.dirname(distDir), "artifacts");
const baselinePath = path.join(
  repoRoot,
  "docs",
  "performance-budget-baseline.json",
);

const budgetConfig = [
  {
    id: "speciesJs",
    thresholdGzipDeltaBytes: 25 * 1024,
  },
  {
    id: "petCss",
    thresholdGzipDeltaBytes: 8 * 1024,
  },
  {
    id: "panelJs",
    thresholdGzipDeltaBytes: 12 * 1024,
  },
];

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function pageAssets(page) {
  const html = fs.readFileSync(path.join(distDir, `${page}.html`), "utf8");
  const { document } = new JSDOM(html, {
    url: `https://dist.local/${page}.html`,
  }).window;
  function assetPath(url) {
    const asset = new URL(url);
    if (asset.origin !== document.location.origin) {
      throw new Error(
        `Expected a local build asset in ${page}.html, got ${url}`,
      );
    }
    return asset.pathname.slice(1);
  }

  const scripts = [...document.querySelectorAll("script[src]")].map((script) =>
    assetPath(script.src),
  );
  const links = (rel) =>
    [...document.querySelectorAll(`link[rel~="${rel}"][href]`)].map((link) =>
      assetPath(link.href),
    );
  const js = new Set(
    [...scripts, ...links("modulepreload")].filter((file) =>
      file.endsWith(".js"),
    ),
  );
  // With additional scripts, identify Vite's entry by its configured input name.
  const entries =
    scripts.length === 1
      ? scripts
      : scripts.filter((file) => path.basename(file).startsWith(`${page}-`));
  if (entries.length !== 1) {
    throw new Error(`Cannot identify the entry script in ${page}.html`);
  }
  const [entry] = entries;
  return { js, entry, styles: new Set(links("stylesheet")) };
}

function resolveTargets() {
  const pet = pageAssets("pet");
  const panel = pageAssets("panel");
  const shared = [...pet.js].filter(
    (file) => panel.js.has(file) && file !== pet.entry && file !== panel.entry,
  );
  if (shared.length !== 1) {
    throw new Error(
      `Expected exactly one shared JS chunk in pet.html and panel.html, found ${shared.length}${shared.length ? `: ${shared.join(", ")}` : ""}`,
    );
  }
  if (!pet.styles.size) throw new Error("No stylesheets linked from pet.html");
  return { speciesJs: shared, petCss: [...pet.styles], panelJs: [panel.entry] };
}

function formatKiB(bytes) {
  return `${(bytes / 1024).toFixed(2)} KiB`;
}

function buildMarkdown(results) {
  const lines = [
    "# Performance Budget Report",
    "",
    `Generated: ${new Date().toISOString()}`,
    "",
    "| Target | Baseline (gzip) | Current (gzip) | Delta | Threshold | Status |",
    "| --- | --- | --- | --- | --- | --- |",
  ];

  for (const row of results) {
    lines.push(
      `| ${row.id} | ${formatKiB(row.baselineGzipBytes)} | ${formatKiB(row.currentGzipBytes)} | ${formatKiB(
        row.deltaGzipBytes,
      )} | ${formatKiB(row.thresholdGzipDeltaBytes)} | ${row.pass ? "PASS" : "FAIL"} |`,
    );
  }

  return `${lines.join("\n")}\n`;
}

function main() {
  if (!fs.existsSync(baselinePath)) {
    throw new Error("Missing docs/performance-budget-baseline.json");
  }
  if (!fs.existsSync(distDir)) {
    throw new Error(
      "Missing dist directory. Run `npm run build` before this check.",
    );
  }

  const baseline = readJson(baselinePath);
  const targets = resolveTargets();

  const rows = budgetConfig.map((entry) => {
    const baselineTarget = baseline.targets?.[entry.id];
    if (!baselineTarget || typeof baselineTarget.gzipBytes !== "number") {
      throw new Error(
        `Missing baseline target ${entry.id} in ${path.relative(repoRoot, baselinePath)}`,
      );
    }

    const files = targets[entry.id];
    const currentGzipBytes = files.reduce(
      (total, file) =>
        total + zlib.gzipSync(fs.readFileSync(path.join(distDir, file))).length,
      0,
    );
    const delta = currentGzipBytes - baselineTarget.gzipBytes;
    const pass = delta <= entry.thresholdGzipDeltaBytes;

    return {
      id: entry.id,
      fileName: files.map((file) => path.basename(file)).join(", "),
      baselineGzipBytes: baselineTarget.gzipBytes,
      currentGzipBytes,
      deltaGzipBytes: delta,
      thresholdGzipDeltaBytes: entry.thresholdGzipDeltaBytes,
      pass,
    };
  });

  fs.mkdirSync(artifactsDir, { recursive: true });
  const jsonPath = path.join(artifactsDir, "performance-budget-report.json");
  const mdPath = path.join(artifactsDir, "performance-budget-report.md");
  fs.writeFileSync(jsonPath, `${JSON.stringify({ rows }, null, 2)}\n`);
  fs.writeFileSync(mdPath, buildMarkdown(rows));

  const failed = rows.filter((row) => !row.pass);
  if (failed.length > 0) {
    const failedIds = failed.map((row) => row.id).join(", ");
    console.error(`Performance budget check failed for: ${failedIds}`);
    console.error(`Report: ${path.relative(repoRoot, mdPath)}`);
    process.exit(1);
  }

  console.log("Performance budget check passed.");
  console.log(`Report: ${path.relative(repoRoot, mdPath)}`);
}

main();
