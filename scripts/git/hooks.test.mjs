// The Git hooks must use the package manager this repository declares.
// With pnpm installed alongside npm, they used to pick pnpm, which refuses
// to run in an npm project, so installing pnpm broke every commit.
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

const repo = fileURLToPath(new URL("../..", import.meta.url));

function stub(bin, name, log, exitCode) {
  const file = join(bin, name);
  writeFileSync(
    file,
    `#!/bin/sh\necho "${name} $*" >> "${log}"\nexit ${exitCode}\n`,
  );
  chmodSync(file, 0o755);
}

function runHook(hook, args, lockfile, packageManager) {
  const root = mkdtempSync(join(tmpdir(), "hooks-"));
  try {
    const work = join(root, "checkout");
    mkdirSync(join(work, "scripts", "git"), { recursive: true });
    cpSync(join(repo, ".husky"), join(work, ".husky"), { recursive: true });
    cpSync(
      join(repo, "scripts", "git", "package-manager.sh"),
      join(work, "scripts", "git", "package-manager.sh"),
    );
    const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
    if (packageManager === null) delete pkg.packageManager;
    else if (packageManager) pkg.packageManager = packageManager;
    writeFileSync(join(work, "package.json"), JSON.stringify(pkg, null, 2));
    writeFileSync(join(work, lockfile), "{}\n");
    const bin = join(root, "bin");
    mkdirSync(bin);
    const log = join(root, "calls.log");
    writeFileSync(log, "");
    stub(bin, "npm", log, 0);
    stub(bin, "npx", log, 0);
    // pnpm refuses an npm project, as it does for real.
    stub(
      bin,
      "pnpm",
      log,
      lockfile === "pnpm-lock.yaml" || packageManager?.startsWith("pnpm@")
        ? 0
        : 1,
    );
    const result = spawnSync("sh", [join(".husky", hook), ...args], {
      cwd: work,
      env: { ...process.env, PATH: [bin, "/usr/bin", "/bin"].join(":") },
      encoding: "utf8",
    });
    return {
      result,
      calls: readFileSync(log, "utf8").trim().split("\n").filter(Boolean),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("pre-commit runs its checks with npm when pnpm is also installed", () => {
  const { result, calls } = runHook("pre-commit", [], "package-lock.json");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(calls, [
    "npm run git:guard:branch",
    "npm run git:guard:atomic",
    "npm run lint-staged",
    "npm run git:guard:generated",
    "npm run git:guard:large-files",
    "npm run git:guard:secrets",
  ]);
});

test("pre-push and commit-msg use npm in an npm project", () => {
  const push = runHook("pre-push", [], "package-lock.json");
  assert.equal(push.result.status, 0, push.result.stdout + push.result.stderr);
  assert.deepEqual(push.calls, ["npm run git:guard:no-main-push"]);
  const msg = runHook("commit-msg", ["MSG"], "package-lock.json");
  assert.equal(msg.result.status, 0, msg.result.stdout + msg.result.stderr);
  assert.deepEqual(msg.calls, ["npx --no-install commitlint --edit MSG"]);
});

test("a declared pnpm packageManager selects pnpm", () => {
  const { result, calls } = runHook(
    "pre-push",
    [],
    "package-lock.json",
    "pnpm@10.0.0",
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(calls, ["pnpm git:guard:no-main-push"]);
});

test("without packageManager, a pnpm lockfile selects pnpm", () => {
  const { result, calls } = runHook("pre-push", [], "pnpm-lock.yaml", null);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(calls, ["pnpm git:guard:no-main-push"]);
});
