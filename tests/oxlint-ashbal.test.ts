import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { afterAll, expect, it } from 'vitest-runner'

mkdirSync('.artifacts/scratch', { recursive: true })
const scratch = mkdtempSync('.artifacts/scratch/ashbal-lint-')
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

type Diagnostic = {
  code: string
  filename: string
  severity: string
  labels: { span: { line: number } }[]
}

function lint(cwd: string, paths: string[], audit = false): Diagnostic[] {
  const result = spawnSync(
    process.execPath,
    [
      resolve('node_modules/oxlint/bin/oxlint'),
      '-c',
      resolve('.oxlintrc.json'),
      '--format',
      'json',
      ...paths,
    ],
    {
      cwd,
      env: { ...process.env, ASHBAL_OXLINT_AUDIT: audit ? '1' : '0' },
      encoding: 'utf8',
    },
  )
  if (result.error) throw result.error
  expect([0, 1], result.stderr).toContain(result.status)
  const { diagnostics } = JSON.parse(result.stdout)
  expect(result.status).toBe(diagnostics.length ? 1 : 0)
  return diagnostics
}

it('rejects preference violations and accepts the corresponding alternatives and boundaries', () => {
  const files = {
    'src/controls.js': `export const Controls = ({ Field }) => <>
      <input aria-label="Count" type="number" />
      <input aria-label="Count" type={'number'} />
      <input aria-label="Count" type="text" inputMode="numeric" />
      <Field type="number" />
      <div dir="auto" />
      <span dir={'auto'} />
      <div dir="rtl" />
      <button> View </button>
      <button>{'Open'}</button>
      <button><span>Details</span></button>
      <button>عرض</button>
      <button>فتح</button>
      <button>التفاصيل</button>
      <button aria-expanded={false}>Details</button>
      <button role="tab">View</button>
      <button>Open course</button>
      <button>View {name}</button>
      <button>{tr('Details', 'التفاصيل')}</button>
      <button>{ar ? 'عرض' : 'View'}</button>
      <button>{tr('Open record', 'فتح السجل')}</button>
    </>`,
    'shared/transport.ts': `fetch(url)
      accountFetch(url, userId)
      sessionFetch(url, options)
      client.fetch(url)
      JSON.parse(raw)
      schema.parse(JSON.parse(raw))
      schema.safeParse(JSON.parse(raw))
      z.array(schema).parse(JSON.parse(raw))
      Date.parse(JSON.parse(raw))`,
    'src/links.ts': `new URLSearchParams(query)
      history.pushState({}, '')
      history.replaceState({}, '')
      window.history.pushState({}, '')
      window.history.replaceState({}, '')
      router.pushState({})
      window.history.back()`,
    'shared/imports.ts': `import '../server/db'
      import '../../functions/handler'
      export * from '../telegram/bot'
      import('../server')
      import './server/local'
      import '../shared/types'
      import '../telegram-client/api'`,
    'src/types.ts': `export const cast = data as Payload
      export const unchecked = data as unknown
      export const fixed = 1 as const
      export const style = {} as CSSProperties
      export const other = {} as React.CSSProperties
      export const checked = {} satisfies Payload
      export type Unsafe = any`,
    'src/accountRequest.ts': 'fetch(url)',
    'src/sessionFetch.ts': 'fetch(url)',
    'src/api/nested/send.ts': 'fetch(url)',
    'src/queryState.ts': 'new URLSearchParams(query)',
    'src/navigation/nested/change.ts': 'history.pushState({}, "")',
    'src/transport.test.ts': 'fetch(data as string)',
    'shared/transport.spec.ts': 'JSON.parse(data as string)',
    'scripts/other.ts': 'fetch(data as string)',
  }
  for (const [file, contents] of Object.entries(files)) {
    const path = join(scratch, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, contents)
  }
  const diagnostics = lint(scratch, ['--no-ignore', ...Object.keys(files)])
  const expected = (file: string, rule: string, ...lines: number[]) =>
    lines.map((line) => `${file}:${line} error ${rule}`)
  expect(
    diagnostics
      .map(
        ({ filename, labels, severity, code }) =>
          `${filename.replaceAll('\\', '/')}:${labels[0].span.line} ${severity} ${code}`,
      )
      .sort(),
  ).toEqual(
    [
      ...expected('src/controls.js', 'ashbal(no-number-input)', 2, 3),
      ...expected('src/controls.js', 'ashbal(no-dir-auto)', 6, 7),
      ...expected(
        'src/controls.js',
        'ashbal(no-redundant-destination-buttons)',
        9,
        10,
        11,
        12,
        13,
        14,
        19,
        20,
      ),
      ...expected('shared/transport.ts', 'ashbal(no-raw-fetch)', 1),
      ...expected('shared/transport.ts', 'ashbal(no-raw-json-parse)', 5, 9),
      ...expected('src/links.ts', 'ashbal(no-direct-url-state)', 1, 2, 3, 4, 5),
      ...expected('shared/imports.ts', 'ashbal(no-legacy-backend-imports)', 1, 2, 3, 4),
      ...expected('src/types.ts', 'ashbal(no-unsafe-type-assertion)', 1, 2),
      ...expected('src/types.ts', 'typescript(no-explicit-any)', 7),
    ].sort(),
  )
}, 20000)

it('keeps only sorted, still-violating paths per rule in scripts/oxlint-ratchet.json', () => {
  const ratchet = JSON.parse(readFileSync('scripts/oxlint-ratchet.json', 'utf8'))
  const config = JSON.parse(readFileSync('.oxlintrc.json', 'utf8'))
  const diagnostics = lint('.', ['src', 'shared'], true)
  const actual: Record<string, string[]> = {}
  for (const key of Object.keys(config.rules)) {
    if (!key.startsWith('ashbal/no-')) continue
    const name = key.slice('ashbal/'.length)
    const paths = diagnostics
      .filter((d) => d.code === `ashbal(${name})`)
      .map((d) => d.filename.replaceAll('\\', '/'))
    actual[name] = [...new Set(paths)].sort()
  }
  expect(
    ratchet,
    'Remove fixed or deleted paths from the ratchet. Fix new violations in source.',
  ).toEqual(actual)
}, 20000)
