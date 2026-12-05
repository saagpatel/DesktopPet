// verify:required is the release-blocking entry point. Its Rust steps must
// fail, not skip, when Rust cannot be tested: cargo missing, or a checkout
// path cargo cannot handle.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));

// Resolve npm's JavaScript entry point next to the running node. Prefer it to
// the `npm` launcher, which some version managers replace with a shell wrapper
// that needs tools (readlink, dirname) the fixture PATH deliberately omits.
function npmCli() {
  const candidates = [
    join(
      process.execPath,
      "..",
      "..",
      "lib",
      "node_modules",
      "npm",
      "bin",
      "npm-cli.js",
    ),
    join(process.execPath, "..", "npm"),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  assert.ok(found, "npm not found next to node");
  return realpathSync(found);
}

// Absolute path of a host tool, found with the caller's PATH.
function hostTool(name) {
  const found = spawnSync("sh", ["-c", `command -v ${name}`], {
    encoding: "utf8",
  });
  const path = found.stdout.trim();
  assert.ok(found.status === 0 && path.startsWith("/"), `${name} not found`);
  return path;
}

// A copy of the scripts the Rust gate runs, inside `folderName`, with the
// host's native preflight stubbed out (it checks Linux system libraries,
// which is not what these tests are about) and only node, npm, sh, bash, uname
// (and optionally a stub cargo) resolvable on PATH.
function runTauriGate({ folderName, withCargo }) {
  const root = mkdtempSync(join(tmpdir(), "verify-required-"));
  try {
    const work = join(root, folderName);
    mkdirSync(work);
    cpSync(join(repo, "scripts"), join(work, "scripts"), { recursive: true });
    writeFileSync(
      join(work, "scripts", "tauri-preflight.sh"),
      "#!/usr/bin/env bash\nexit 0\n",
    );
    chmodSync(join(work, "scripts", "tauri-preflight.sh"), 0o755);
    writeFileSync(
      join(work, "package.json"),
      JSON.stringify({
        name: "gate-fixture",
        private: true,
        scripts: pkg.scripts,
      }),
    );
    const bin = join(root, "bin");
    mkdirSync(bin);
    symlinkSync(process.execPath, join(bin, "node"));
    symlinkSync(npmCli(), join(bin, "npm"));
    // npm runs scripts with sh and the wrappers need bash (via env) and uname;
    // link exactly those so the PATH holds no directory with a real cargo.
    for (const tool of ["sh", "bash", "uname"])
      symlinkSync(hostTool(tool), join(bin, tool));
    if (withCargo) {
      writeFileSync(join(bin, "cargo"), "#!/bin/sh\nexit 0\n");
      chmodSync(join(bin, "cargo"), 0o755);
    }
    const env = { ...process.env };
    delete env.DESKTOP_PET_STRICT_RUST;
    env.PATH = bin;
    return spawnSync(join(bin, "npm"), ["run", "verify:required:tauri"], {
      cwd: work,
      env,
      encoding: "utf8",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("verify:required:tauri fails when cargo is not installed", () => {
  const result = runTauriGate({ folderName: "checkout", withCargo: false });
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(
    result.stdout + result.stderr,
    /Rust test gate failed: cargo is not installed/,
  );
});

test("verify:required:tauri fails in a checkout path cargo cannot use", () => {
  const result = runTauriGate({ folderName: "check:out", withCargo: true });
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(
    result.stdout + result.stderr,
    /Rust test gate failed: workspace path contains ':'/,
  );
});

test("verify:required runs both Rust steps in strict mode", () => {
  assert.match(pkg.scripts["verify:required"], /verify:required:tauri/);
  const tauri = pkg.scripts["verify:required:tauri"];
  assert.match(tauri, /DESKTOP_PET_STRICT_RUST=1 npm run test:rust\b/);
  assert.match(
    tauri,
    /DESKTOP_PET_STRICT_RUST=1 npm run tauri:build:checked\b/,
  );
});
