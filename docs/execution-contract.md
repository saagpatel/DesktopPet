# Execution Contract

This document defines the canonical local, CI, and release verification contract for DesktopPet.

## Runtime and Tooling Contract

- Package manager: `npm`
- Node runtime: `26.x` (`engines` accepts `>=26 <27`; CI reads `.node-version`, which names Node 26)
- Rust toolchain: 1.98.1 with `rustfmt` and `clippy`, pinned in `src-tauri/rust-toolchain.toml` and declared in `src-tauri/Cargo.toml`
- Tauri CLI: repo-pinned in `package.json`

## Setup and Working Directory

Run every command below from the repository root, where `package.json`, `package-lock.json` and `src-tauri/` live. Install with `npm ci` to use the committed lockfile. In an isolated worktree, `npm ci --ignore-scripts` avoids Husky preparation changing shared Git configuration; it also skips other lifecycle scripts and does not install hooks.

Frontend tests use Vitest with jsdom and mocked Tauri APIs from `src/test/setup.ts`; they do not launch the desktop app. Native tests/builds also need Cargo and the [Tauri system prerequisites](https://v2.tauri.app/start/prerequisites/). On Linux, `npm run test:tauri-preflight` checks pkg-config, GLib/GObject/GIO and WebKitGTK; on other operating systems it is a no-op, not proof that native tooling is installed.

## Focused Local Checks

Start with the changed test file or a real test-name filter:

```bash
# Example: a small utility test file using no desktop app state
npm test -- src/lib/__tests__/utils.test.ts
npm test -- src/lib/__tests__/utils.test.ts -t formatTime

# Existing frontend smoke set; mocked Tauri, no native build
npm run test:smoke:frontend

# Native Rust filter; wrapper forwards these arguments to cargo test
DESKTOP_PET_STRICT_RUST=1 npm run test:rust -- --locked apply_quest_progress
```

Replace the example file/filter with the tests covering your change. `npm run test:smoke` additionally attempts Rust smoke tests, so use `test:smoke:frontend` when only the frontend lane is intended. Native dependency resolution/builds may download crates and write Cargo build output; `--locked` prevents changing the Rust lockfile.

```bash
# Full frontend test suite
npm test

# Prettier formatting check (the lint script is a format check)
npm run lint

# Focused formatting check without installing another tool
npx --no-install prettier --check README.md CONTRIBUTING.md docs/execution-contract.md docs/security-gates.md

npm run typecheck
npm run build
```

`npm run build` writes the frontend output to `dist/`; it does not build a native app bundle. For a native bundle on a prepared machine use `DESKTOP_PET_STRICT_RUST=1 npm run verify:required:tauri`, which performs preflight, Rust tests and a local Tauri build. It writes native build/bundle output under `src-tauri/target/`. The broad native lane does not pass `--locked`, so use an isolated checkout and review any Rust lockfile changes; release publication and signing are separate steps in the [release runbook](release-runbook.md).

## Canonical Required Check Entrypoint

Run:

```bash
npm run verify:required
```

This is the broad required-check entrypoint used by `.codex/verify.commands`. It runs the two groups below and writes build and performance output. It is not the first focused check for a documentation-only change.

It runs the Rust tests and the native build in strict mode, so a missing cargo or an unsupported checkout path fails it. It does not run the formatting checks, Clippy, the pack QA harness or any security scan. For those, use:

```bash
# Formatting (Prettier and rustfmt), Clippy and the pack QA harness, next to the tests
make check

# Security evidence: npm audit, cargo audit and the secret scan, each required
DESKTOP_PET_STRICT_SECURITY=1 DESKTOP_PET_SKIP_GITLEAKS=0 npm run security:scan
```

Inspect the result of every step; a skip or warning is not evidence that that check passed. Strict security needs `cargo-audit` and `gitleaks` and requires advisory-service access. An explicit `DESKTOP_PET_SKIP_GITLEAKS=1` still skips secrets even in strict mode; the command above sets it to `0`; see [security gates](security-gates.md).

## Required Check Breakdown

`verify:required` executes two groups:

1. `verify:required:frontend`
2. `verify:required:tauri`

Frontend checks, in this order:

- typecheck
- unit and integration tests, with the frontend smoke tests among them
- tests of the repository scripts
- build
- performance budget
- bundle size report; it is compared with the baseline only with `DESKTOP_PET_STRICT_PERF=1`
- size of the app's image files

Tauri checks:

- Tauri preflight
- Rust tests
- Tauri production build
- Optional strict temp-workspace execution: `npm run verify:required:tauri:strict:temp`

## Environment Guardrails

- Rust checks use `scripts/tauri-rust-test.sh`.
- In strict mode (`DESKTOP_PET_STRICT_RUST=1`), any skip condition fails the run.
- In non-strict mode, Rust checks may skip when environment constraints are known unsupported.
- Current supported-path guard: workspace paths containing `:` are skipped in non-strict mode because Cargo fails in that path shape on macOS.
- For strict validation from a path-constrained workspace, run `verify:required:tauri:strict:temp` to execute strict checks in a temporary colon-free directory.

## Conditional Browser and Desktop Checks

For changed UI, pet packs, photo-booth output or other user-facing behavior, run relevant tests and the frontend build, then check the affected flow in the frontend preview (`npm run dev`). Check visible states, controls, layout and console errors. Browser previews and mocked tests cannot establish Tauri IPC, native window positioning, persistence or focus enforcement.

When those native behaviors change, perform the relevant desktop check with `npm run tauri -- dev` on a supported test machine or disposable OS user profile. This launches an app that can persist local state; use isolated test data for routine verification. Pure documentation changes do not require launching either preview or app.

## CI Parity Policy

- `ci.yml` runs the three parts of `make check` side by side: `check-web` on Linux, `check-rust` and `check-scripts` on macOS. The job with the script tests also builds the app bundle. It does not call `verify:required`; `release.yml` calls `verify:required:tauri`.
- Security scans run in `security.yml`, the secret scan in `git-hygiene.yml`, and the performance reports in `perf-foundation.yml`.
- Required check names should remain stable to avoid branch-protection drift. No local result proves that a hosted workflow ran; check the exact PR head and repository Actions availability before claiming CI parity.

## Performance Baseline Policy

- Enforced comparison requires baseline values greater than zero.
- Placeholder baseline values are invalid and must be replaced with measured values before enforcement.
- Build time is measured by `npm run perf:build:gate`, which `verify:required` does not run. The gate uses a 50% delta threshold when enabled.
- Strict performance regression enforcement is controlled with `DESKTOP_PET_STRICT_PERF=1`.
- Build-time delta enforcement is additionally controlled with `DESKTOP_PET_ENFORCE_BUILD_DELTA=1` to avoid cross-runner noise by default.

## Security Scan Policy

- `security:scan` is a command of its own. Neither `verify:required` nor `make check` runs it.
- Security scan default mode records warnings when optional tools are missing.
- Strict mode (`DESKTOP_PET_STRICT_SECURITY=1`) fails on missing tools or detected vulnerabilities.
