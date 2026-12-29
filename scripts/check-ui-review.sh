#!/usr/bin/env bash
set -euo pipefail

base=$(git merge-base "$1" "$2")
head=$2
ui=('*.tsx' '*.jsx' '*.css' '*.html' 'public/**' 'sites/**/*.svg' 'sites/**/*.png')
if git diff --quiet "$base" "$head" -- "${ui[@]}"; then exit 0; fi

# A follow-up UI commit invalidates approval from an earlier iteration.
latest=$(git log --no-merges -1 --format=%H "$base..$head" -- "${ui[@]}")
since=$base
if [[ -n "$latest" ]]; then since="$latest^1"; fi
record=$(git diff --unified=0 "$since" "$head" -- docs/work-log.md)
if ! awk '
  /^\+\- UI placement — [^ ]/ { step=1; next }
  step==1 && /^\+\- UI evidence — EN\/AR desktop, portrait, 800×360 before\/after .+/ { step=2; next }
  step==2 && /^\+\- UI approved — [^ ]/ { approved=1 }
  { step=0 }
  END { exit !approved }
' <<< "$record"; then
  echo "Missing visual review since the latest UI change. See CONTRIBUTING.md#visual-review." >&2
  exit 1
fi
