#!/usr/bin/env sh
# Prints the package manager this repository declares, so the Git hooks use
# it instead of whichever tool happens to be installed first. The
# packageManager field in package.json wins; otherwise the lockfile decides.
set -eu

root="${1:-.}"
pm=""
if [ -f "$root/package.json" ]; then
  pm="$(sed -n 's/.*"packageManager"[[:space:]]*:[[:space:]]*"\([a-z]*\)@.*/\1/p' "$root/package.json" | head -n 1)"
fi
if [ -z "$pm" ]; then
  if [ -f "$root/pnpm-lock.yaml" ]; then
    pm=pnpm
  elif [ -f "$root/yarn.lock" ]; then
    pm=yarn
  else
    pm=npm
  fi
fi
printf '%s\n' "$pm"
