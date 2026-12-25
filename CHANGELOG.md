# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- Saved data is never written over in place. A full disk or a crash during a save, an import or a reset leaves the last good version.
- When the saved data is damaged, a copy of it is kept under another name. Before, it was replaced by an empty one. When the file cannot be read at all, the app does not start, so that nothing is written over it.

## [1.0.0] - 2026-03-22

### Added

- Initial Desktop Pet / Pomodoro Buddy
- Streamlined UI with penguin icon and minimal floating pet
- Deepen pet interactions, customization, and guardrails
- Missing apple and cookie accessory SVGs for all pet stages
- Calm controls and multi-species systems
- Validator gate, smoke coverage, and validator remediation
- Copyable species validation reports
- Behavior composer and accessory micro-behaviors
- Calm quest scheduling and anti-nag cooldown
- Quest roll feedback inline
- Weighted quests and accessory moments for progression
- Calm seasonal pack flow
- Enforce schema and CI pack guardrails
- Achievement system and improved test coverage
- Phases 13–17 implementation plan and Tauri preflight checks
- Lean dev mode and cleanup scripts
- Pre-signing handoff documentation

### Fixed

- Honor DesktopPEt gitleaks skip flag
- Stabilize overlay recovery and app flows
- Increase pet window size to fit all evolution stages
- Skip Rust smoke on Linux frontend runners
- Make smoke script resilient without cargo
- Truncate clipboard fallback payloads
- Normalize import settings and preserve loadout FIFO

### Changed

- Harden verification and packaging for release
- Complete audit hardening and ops tooling
- Cover backup and diagnostics settings flows
- Run smoke suite in all verification paths
- Bootstrap Codex OS guardrails
- Aggressively prune non-runtime bloat
- Harden Tauri runtime integration and add safety wrapper tests
- Add pnpm lockfile for Codex Cloud frozen installs
- Add phase 9, 10, and 11 documentation and QA records
- Refresh app overview in README
