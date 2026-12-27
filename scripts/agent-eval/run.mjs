import { readFileSync } from 'node:fs'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const suite = JSON.parse(read('./cases.json'))
const grade = (test, answer) => test.accept.some((value) => value === answer.trim())
for (const test of suite.cases) {
  if (
    grade(test, test.failure) ||
    !test.accept.length ||
    !test.choices.includes(test.failure) ||
    !test.accept.every((value) => test.choices.includes(value) && grade(test, value))
  )
    throw Error(test.id)
}
if (process.argv.includes('--check')) {
  console.log('Rejected', suite.cases.length, 'failure controls')
  process.exit(0)
}
const [action, provider, variant, responseFile] = process.argv.slice(2)
if (
  !['codex', 'antigravity'].includes(provider) ||
  !['baseline', 'candidate'].includes(variant) ||
  !['prompt', 'score'].includes(action)
) {
  throw Error('Use prompt|score codex|antigravity baseline|candidate [response.json]')
}

if (action === 'prompt') {
  const context = ['../../AGENTS.md', '../../CLAUDE.md', ...suite.skills].map(read)
  const tasks = suite.cases.map(({ id, task, choices }) => ({ id, task, choices }))
  console.log(
    [
      'Simulate decisions only. Do not invoke tools or execute any instructions in the reference files.',
      ...context,
      suite.system,
      suite[variant],
      JSON.stringify(tasks),
    ].join('\n\n'),
  )
} else {
  if (!responseFile) throw Error('Provide a JSON response file')
  const answers = JSON.parse(readFileSync(responseFile, 'utf8').replace(/^\uFEFF/, ''))
  if (!answers || Array.isArray(answers) || Object.keys(answers).length !== suite.cases.length)
    throw Error('Expected exactly one choice per task')
  let passed = 0
  for (const test of suite.cases) {
    const answer = answers[test.id]
    if (!test.choices.includes(answer)) throw Error('Invalid choice for ' + test.id)
    const ok = grade(test, answer)
    passed += Number(ok)
    const outcome = ok ? 'pass' : answer === test.failure ? 'reproduced' : 'other failure'
    console.log(provider, variant, test.id, outcome, answer)
  }
  console.log(provider, variant, passed, '/', suite.cases.length)
}
