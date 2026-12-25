// The asset check must look at the images the app really ships, and must not
// report success when it found none.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./check-assets.sh", import.meta.url));
const repo = fileURLToPath(new URL("../..", import.meta.url));

function check(cwd) {
  const env = { ...process.env };
  delete env.ASSET_MAX_BYTES;
  return spawnSync("bash", [script], { cwd, env, encoding: "utf8" });
}

function checkWith(files) {
  const dir = mkdtempSync(join(tmpdir(), "check-assets-"));
  try {
    mkdirSync(join(dir, "src/pets"), { recursive: true });
    mkdirSync(join(dir, "src-tauri/icons"), { recursive: true });
    for (const [name, size] of Object.entries(files))
      writeFileSync(join(dir, name), Buffer.alloc(size));
    return check(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("this repository's images are found and small enough", () => {
  const result = check(repo);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Checked [1-9]\d* images/);
});

for (const name of ["src/pets/cat.svg", "src-tauri/icons/icon.icns"]) {
  test(`${name} fails when it is too large`, () => {
    const result = checkWith({ "src/pets/small.svg": 10, [name]: 350_001 });
    assert.equal(result.status, 1);
    assert.match(result.stdout, new RegExp(`too large .*${name}`));
  });
}

test("finding no image is a failure", () => {
  const result = checkWith({ "src/pets/species.ts": 10 });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Nothing was checked/);
});
