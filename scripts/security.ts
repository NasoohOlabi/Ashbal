import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const gitleaksVersion = '8.30.1'
const executable = process.platform === 'win32' ? 'gitleaks.exe' : 'gitleaks'
const cacheRoot =
  process.platform === 'win32'
    ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    : process.env.XDG_CACHE_HOME || join(homedir(), '.cache')
const candidates = [
  join('.artifacts', 'tools', 'gitleaks', executable),
  join(cacheRoot, 'ashbal-tools', 'gitleaks', gitleaksVersion, executable),
]
const binary = candidates.find((candidate) => existsSync(candidate))
if (!binary)
  throw new Error('Secret scanner missing. Run bun run setup:security. Checks fail closed.')
const mode = process.argv[2]
// T3 Code's internal checkpoint refs are local-only and never pushed.
const historyRefs = ['--exclude=refs/t3/*', '--all']
if (mode === 'staged' || mode === 'history') {
  const listing = spawnSync(
    'git',
    mode === 'staged'
      ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR']
      : ['log', ...historyRefs, '--format=', '--name-only'],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  )
  if (listing.status !== 0) process.exit(listing.status ?? 1)
  const blocked = new TextDecoder()
    .decode(listing.stdout)
    .split(/\r?\n/)
    .filter(
      (path) =>
        /(^|\/)(\.local|\.env(?:\..*)?|credentials\.json|serviceAccount[^/]*\.json)(\/|$)|\.(pem|key|csv)$/i.test(
          path,
        ) && !path.endsWith('.env.example'),
    )
  if (blocked.length)
    throw new Error(`Private data paths cannot be published: ${[...new Set(blocked)].join(', ')}`)
}
const args =
  mode === 'staged'
    ? ['git', '--staged']
    : mode === 'history'
      ? ['git', `--log-opts=${historyRefs.join(' ')}`]
      : mode === 'files'
        ? ['dir', 'dist']
        : null
if (!args) throw new Error('Use staged, history, or files')
// No verbose findings: scanners must never print matched credentials.
const result = spawnSync(binary, [...args, '--redact', '--no-banner'], {
  stdio: 'inherit',
})
process.exit(result.status ?? 1)
