import rules from '../rust-common/student-name-rules.json' with { type: 'json' }

// Generate the immutable translation expression used by the stored Postgres keys.
export function studentNameSql() {
  const whitespace = Array.from({ length: 0x3001 }, (_, index) =>
    String.fromCodePoint(index),
  ).filter((letter) => /\p{White_Space}/u.test(letter))
  const unicodeLiteral = (letters: string) =>
    "U&'" +
    Array.from(letters, (letter) => '\\' + letter.charCodeAt(0).toString(16).padStart(4, '0')).join(
      '',
    ) +
    "'"
  const replaced = Object.keys(rules.replace).join('')
  const removed = rules.remove + whitespace.join('') + '\uFEFF'
  return `SELECT lower(translate(normalize(value, NFKC),\n    ${unicodeLiteral(replaced + removed)},\n    ${unicodeLiteral(Object.values(rules.replace).join(''))}) COLLATE "und-x-icu")`
}
