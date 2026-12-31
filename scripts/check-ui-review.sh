#!/usr/bin/env bash
set -euo pipefail

base=$(git merge-base "$1" "$2")
head=$2
ui=('*.tsx' '*.jsx' '*.css' '*.html' 'public/**' 'sites/**/*.svg' 'sites/**/*.png'
    'src/ui/*.ts' 'src/brand/*.ts' 'src/*Labels.ts' 'src/messaging/*Labels.ts'
    'src/attendanceChart.ts' 'src/dawnCalloutArt.ts' 'src/qrCardPage.ts')

if [[ ${3:-} != --revision ]]; then
  if ! git diff --quiet "$base" "$head" -- docs/work-log.md; then
    echo "The retired work log must not be changed; put evidence in the PR." >&2
    exit 1
  fi
  body=$(cat)
  if ! git diff --quiet "$base" "$head" -- docs/user-journey-sitemap.md &&
     ! grep -Eq '^Journey migration: [^<[:space:]]' <<< "$body"; then
    echo "Sitemap changes require a Journey migration: <reason> line in the PR." >&2
    exit 1
  fi
fi
if git diff --quiet "$base" "$head" -- "${ui[@]}"; then exit 0; fi

# Tie the review to the last UI edit, so documentation-only commits keep approval.
latest=$(git log -1 --format=%H "$base..$head" -- "${ui[@]}")
[[ -n "$latest" ]] || { echo "Cannot identify the UI revision." >&2; exit 1; }
if [[ ${3:-} == --revision ]]; then
  echo "$latest"
  exit 0
fi

if ! awk -v revision="$latest" '
  { sub(/\r$/, "") }
  /^- UI placement — [^<[:space:]]/ { step=1; next }
  step==1 && /^- UI evidence — EN\/AR desktop, portrait, 800×360 before\/after [^<[:space:]]/ { step=2; next }
  step==2 && $0 ~ ("^- UI approved — " revision " [^<[:space:]]") { approved=1 }
  { step=0 }
  END { exit !approved }
' <<< "$body"; then
  echo "Missing PR visual review for $latest. See CONTRIBUTING.md#visual-review." >&2
  exit 1
fi
