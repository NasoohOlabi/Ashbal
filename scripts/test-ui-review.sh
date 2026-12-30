#!/usr/bin/env bash
set -euo pipefail

gate="$PWD/scripts/check-ui-review.sh"
temp=$(cd "${TMPDIR:-/tmp}" && pwd -P)
repo=$(mktemp -d "$temp/ashbal-review.XXXXXXXX")
trap 'cd "$temp" && [[ "$repo" == "$temp"/ashbal-review.???????? ]] && rm -rf -- "$repo"' EXIT
cd "$repo"
git init -q
git config user.name "Review test"
git config user.email "review@example.invalid"
git config commit.gpgsign false
git config core.autocrlf false
git commit -qm base --allow-empty
base=$(git rev-parse HEAD)
check() { bash "$gate" "$base" HEAD "$@"; }
reject() {
  if check <<< "$1" 2>/dev/null; then
    echo "Accepted missing, incomplete or stale approval" >&2
    exit 1
  fi
}

echo notes > notes.md
git add notes.md
git commit -qm docs
check </dev/null

echo form > form.tsx
git add form.tsx
git commit -qm form
revision=$(git rev-parse HEAD)
[[ $(check --revision) == "$revision" ]]
placement="- UI placement — Student form"
evidence="- UI evidence — EN/AR desktop, portrait, 800×360 before/after run 7, form test"
approval="- UI approved — $revision Independent reviewer checked input spacing"
review=$(printf '%s\r\n' "$placement" "$evidence" "$approval")
reject ""
reject "$approval"
reject "$placement
$evidence
- UI approved — $revision <reviewer>"
reject "$placement
$approval
$evidence"
check <<< "$review"

echo more >> notes.md
git commit -qam docs
check <<< "$review"
echo layout > form.css
git add form.css
git commit -qm layout
reject "$review"
check <<< "${review/$revision/$(git rev-parse HEAD)}"
