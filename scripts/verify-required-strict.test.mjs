// verify:required is the release-blocking entry point. Its Rust steps must
// fail, not skip, when Rust cannot be tested: cargo missing, or a checkout
// path cargo cannot handle.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));

// A copy of the scripts the Rust gate runs, inside `folderName`, with only
// node/npm (and optionally a stub cargo) on PATH.
function runTauriGate({ folderName, withCargo }) {
  const root = mkdtempSync(join(tmpdir(), "verify-required-"));
  try {
    const work = join(root, folderName);
    mkdirSync(work);
    cpSync(join(repo, "scripts"), join(work, "scripts"), { recursive: true });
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
    if (withCargo) {
      writeFileSync(join(bin, "cargo"), "#!/bin/sh\nexit 0\n");
      chmodSync(join(bin, "cargo"), 0o755);
    }
    const env = { ...process.env };
    delete env.DESKTOP_PET_STRICT_RUST;
    env.PATH = [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(":");
    return spawnSync("npm", ["run", "--silent", "verify:required:tauri"], {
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

test("verify:required runs the strict Rust gate", () => {
  assert.match(pkg.scripts["verify:required"], /verify:required:tauri/);
});
