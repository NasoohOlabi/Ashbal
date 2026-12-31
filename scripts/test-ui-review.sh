#!/usr/bin/env bash
set -euo pipefail

gate="$PWD/scripts/check-ui-review.sh"
merge="$PWD/scripts/check-merge.mjs"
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
node "$merge" "$base" HEAD
if node "$merge" HEAD HEAD; then exit 1; fi
peer=$(git rev-parse HEAD)
git commit --amend -qm equivalent
if node "$merge" "$base" HEAD "$peer"; then exit 1; fi
echo alternate > notes.md
git commit -qam conflict
if node "$merge" "$peer" HEAD; then exit 1; fi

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

# An older branch may still carry the retired archive; it must be removed.
git reset -q --hard "$base"
mkdir -p docs
echo old > docs/work-log.md
git add docs/work-log.md
git commit -qm archive
reject 'Journey migration: move the journey'
[[ -z $(check --revision) ]]

git reset -q --hard "$base"
mkdir -p docs
echo migrated > docs/user-journey-sitemap.md
git add docs/user-journey-sitemap.md
git commit -qm migration
reject ''
reject 'Journey migration: <reason>'
reject 'Journey migration:   '
check <<< 'Journey migration: Move historical routes into feature journeys'
[[ -z $(check --revision) ]]

git reset -q --hard "$base"
mkdir -p src/messaging
echo labels > src/messaging/messageLabels.ts
git add src/messaging/messageLabels.ts
git commit -qm labels
revision=$(git rev-parse HEAD)
[[ $(check --revision) == "$revision" ]]
reject ''
check <<< "$(printf '%s\n%s\n- UI approved — %s Independent reviewer checked labels' "$placement" "$evidence" "$revision")"
