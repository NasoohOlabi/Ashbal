import rules from '../rust-common/student-name-rules.json' with { type: 'json' }

const replacements = new Map(Object.entries(rules.replace))
const removed = new Set(rules.remove)
const whitespace = /[\p{White_Space}\uFEFF]/u

export function normalizeNameKey(name: string): string {
  let key = ''
  for (const letter of name.normalize('NFKC')) {
    if (!removed.has(letter) && !whitespace.test(letter)) key += replacements.get(letter) ?? letter
  }
  return key.toLowerCase()
}

export function studentNameKeys(name: string, firstName?: string | null, lastName?: string | null) {
  const first = normalizeNameKey(firstName ?? '')
  const last = normalizeNameKey(lastName ?? '')
  return [...new Set([normalizeNameKey(name), first && last ? first + last : ''])]
    .filter(Boolean)
    .sort()
}

export function fatherNamesCompatible(leftKey: string, rightKey: string) {
  return !leftKey || !rightKey || leftKey === rightKey
}
