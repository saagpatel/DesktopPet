#!/usr/bin/env bash
set -euo pipefail

# Every config filename Lighthouse CI itself discovers.
found=""
for name in lighthouserc .lighthouserc; do
  for ext in json js cjs yaml yml; do
    if [[ -f "${name}.${ext}" ]]; then found="${name}.${ext}"; fi
  done
done

if [[ -z "$found" ]]; then
  echo "Lighthouse CI config not found; perf:lhci cannot run Lighthouse." >&2
  echo "Add .lighthouserc.json (or lighthouserc.json/.js) before relying on this check." >&2
  exit 1
fi

npx --no-install lhci autorun
