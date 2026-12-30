import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest-runner'
import { checkCssRtl, scanCssForPhysicalDirections } from '../scripts/check-css-rtl.mjs'

const file = 'src/nested/example.css'
const scan = (source: string) => scanCssForPhysicalDirections(source, file)

it.each([
  ['margin-left', 'margin-inline-start'],
  ['margin-right', 'margin-inline-end'],
  ['padding-left', 'padding-inline-start'],
  ['padding-right', 'padding-inline-end'],
  ['border-left', 'border-inline-start'],
  ['border-right', 'border-inline-end'],
  ['border-left-width', 'border-inline-start-width'],
  ['border-right-width', 'border-inline-end-width'],
  ['border-left-style', 'border-inline-start-style'],
  ['border-right-style', 'border-inline-end-style'],
  ['border-left-color', 'border-inline-start-color'],
  ['border-right-color', 'border-inline-end-color'],
  ['border-top-left-radius', 'border-start-start-radius'],
  ['border-top-right-radius', 'border-start-end-radius'],
  ['border-bottom-left-radius', 'border-end-start-radius'],
  ['border-bottom-right-radius', 'border-end-end-radius'],
  ['left', 'inset-inline-start'],
  ['right', 'inset-inline-end'],
  ['text-align: left', 'text-align: start'],
  ['text-align: right', 'text-align: end'],
  ['float: left', 'float: inline-start'],
  ['float: right', 'float: inline-end'],
])('suggests a logical replacement for %s', (physical, logical) => {
  const rule = (name: string) =>
    `.a {\n  ${name.includes(':') ? name : name + ': initial'} !important }`
  expect(scan(rule(physical))).toEqual([{ filePath: file, line: 2, physical, logical }])
  expect(scan(rule(logical))).toEqual([])
})

it('distinguishes declarations from selectors, comments, strings and custom values', () => {
  expect(
    scan(`
    /* .old { left: 3px;
      border-right: none; } */
    @supports (left: 0) {
      left:hover, [title="; right: 0;"], .margin-left:focus {
        --offset-left: 1rem;
        --example: { left: 0; right: 4px; };
        margin-inline-start: var(--offset-left);
        inset: 0;
        content: "}; padding-right: 1px; /* rtl-physical-ok: fake */"; FLOAT: RIGHT !IMPORTANT;
        background: url(data:image/svg+xml;left:1px);
        text-align /* note */ :
          left;
      }
    }`),
  ).toMatchObject([
    { line: 10, physical: 'float: right' },
    { line: 12, physical: 'text-align: left' },
  ])
})

it('requires a reason and keeps trailing exemptions off the next declaration', () => {
  expect(
    scan(`.card {
    /* rtl-physical-ok: device safe area */
    padding-left: env(safe-area-inset-left);
    left: 50%; /* rtl-physical-ok: center with translateX */
    right: auto;
    /* rtl-physical-ok: */
    float: left;
    /* rtl-physical-ok: too far away */

    text-align: right;
    /* rtl-physical-ok: fixed artwork */ margin-right: 1px;
    margin-left: 1px;
    padding-right: 1px; left: 3px; /* rtl-physical-ok: fixed artwork */
    left: 5px /* rtl-physical-ok: physical origin */;
  }`),
  ).toMatchObject([
    { line: 5 },
    { line: 7 },
    { line: 10 },
    { line: 12 },
    { line: 13, physical: 'padding-right' },
  ])
})

it('exempts only paired zero offsets within a single rule', () => {
  expect(
    scan(`
    .both { right: 0; color: red; left: 0 }
    .one { left: 0; & span { right: 0 } }
    .other { right: 0; left: auto }
  `).map(({ physical }) => physical),
  ).toEqual(['left', 'right', 'right', 'left'])
})

function fixture(source: string | null, ratchet: Record<string, number>) {
  const rootDir = mkdtempSync(join(tmpdir(), 'ashbal-css-'))
  mkdirSync(join(rootDir, 'src/nested'), { recursive: true })
  mkdirSync(join(rootDir, 'scripts'))
  const ratchetPath = 'scripts/css-rtl-ratchet.json'
  writeFileSync(join(rootDir, ratchetPath), JSON.stringify(ratchet))
  if (source !== null) writeFileSync(join(rootDir, file), source)
  return { rootDir, ratchetPath }
}

it.each([
  ['exact count', '.a { left: 0 }', 1, []],
  ['new file', '.a { left: 0 }', 0, ['allowed 0', 'inset-inline-start']],
  ['increase', '.a { left: 0; float: right }', 1, ['allowed 1', 'float: inline-end']],
  ['decrease', '.a { left: 0 }', 2, ['Lower the count from 2 to 1']],
  ['clean file', '.a { inset: 0 }', 1, ['Remove the stale entry']],
  ['deleted file', null, 1, ['Remove the stale entry']],
] as const)('checks the per-file ratchet for %s', (_, source, limit, messages) => {
  const options = fixture(source, limit ? { [file]: limit } : {})
  try {
    const { errors } = checkCssRtl(options)
    if (!messages.length) expect(errors).toEqual([])
    for (const message of messages) expect(errors.join('\n')).toContain(message)
    const cli = spawnSync(process.execPath, [resolve('scripts/check-css-rtl.mjs')], {
      cwd: options.rootDir,
      encoding: 'utf8',
    })
    expect(cli.status, cli.stderr).toBe(messages.length ? 1 : 0)
    expect(cli.stderr.trim()).toBe(errors.join('\n'))
  } finally {
    rmSync(options.rootDir, { recursive: true, force: true })
  }
})

it('keeps the repository baseline sorted and equal to the current positive counts', () => {
  const { counts, errors } = checkCssRtl()
  expect(errors).toEqual([])
  const baseline = JSON.parse(readFileSync('scripts/css-rtl-ratchet.json', 'utf8'))
  expect(Object.entries(baseline)).toEqual(Object.entries(counts))
})
