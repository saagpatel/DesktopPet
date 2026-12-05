#!/usr/bin/env sh
# Prints the package manager this repository declares, so the Git hooks use
# it instead of whichever tool happens to be installed first. The
# packageManager field in package.json wins; otherwise the lockfile decides.
set -eu

root="${1:-.}"
pm=""
if [ -f "$root/package.json" ] && command -v node >/dev/null 2>&1; then
  pm="$(node -e '
    const fs = require("node:fs");
    try {
      const declared = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).packageManager;
      if (typeof declared === "string") process.stdout.write(declared.split("@")[0]);
    } catch {}
  ' "$root/package.json")"
fi
case "$pm" in
  npm | pnpm | yarn) ;;
  *) pm="" ;;
esac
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
