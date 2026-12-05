#!/usr/bin/env bash
set -euo pipefail

if [[ ! -f ".lighthouserc.json" && ! -f "lighthouserc.json" && ! -f ".lighthouserc.js" && ! -f "lighthouserc.js" ]]; then
  echo "Lighthouse CI config not found; perf:lhci cannot run Lighthouse." >&2
  echo "Add .lighthouserc.json (or lighthouserc.json/.js) before relying on this check." >&2
  exit 1
fi

npx --no-install lhci autorun
