#!/usr/bin/env bash
set -euo pipefail

# codex-os-managed
# Every image the app ships: the pets' drawings and the app icons.
folders=(src src-tauri/icons)
max_bytes="${ASSET_MAX_BYTES:-350000}"

# A folder for files that are served as they are. The app has none today.
if [[ -d public ]]; then
  folders+=(public)
fi

checked=0
fail=0
while IFS= read -r file; do
  checked=$((checked + 1))
  size=$(wc -c < "$file")
  if (( size > max_bytes )); then
    echo "Asset too large (>${max_bytes} bytes): $file"
    fail=1
  fi
done < <(find "${folders[@]}" -type f \( -name "*.png" -o -name "*.jpg" -o -name "*.jpeg" -o -name "*.webp" -o -name "*.avif" -o -name "*.gif" -o -name "*.svg" -o -name "*.icns" -o -name "*.ico" \))

if (( checked == 0 )); then
  echo "No image found in: ${folders[*]}. Nothing was checked."
  exit 1
fi

echo "Checked ${checked} images in: ${folders[*]} (limit ${max_bytes} bytes)."
exit "$fail"
