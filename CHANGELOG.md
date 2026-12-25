# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- The panel says when saved data was damaged, where it is and what you can do.

### Changed

- A running timer is saved once a minute instead of every second. A pause, a new phase, a reset and the end of the app are still saved at once.
- The app no longer replaces saved data that it is not allowed to read. It does not start then. On a Mac, an alert says why.

### Fixed

- Closing the panel hides it, and the timer goes on. The menu bar icon, the Dock icon and a right click on the pet open it again.
- On macOS 14 and later the timer is no longer paused some minutes after the panel is hidden or minimised.
- Saving no longer writes into the only copy of the data. A full disk or a crash in the middle leaves the last saved version whole.
- Damaged data is kept as `store.damaged-…json` before the app starts fresh. Before, it was replaced by default values and lost.
- One saved entry that cannot be read, such as the pet, is no longer replaced by default values. What needs it changes nothing until you import a backup or reset the app. The timer runs in any case, and resetting it repairs a damaged timer entry.
- Two quick clicks on two different toasts both count. Before, the second could undo the first.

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
