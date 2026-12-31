import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import manifest from '../package.json' with { type: 'json' }

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))

export function findCommand(name, env = process.env, platform = process.platform) {
  const extensions = platform === 'win32' ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';') : ['']
  for (const dir of (env.PATH || env.Path || '').split(delimiter).filter(Boolean)) {
    for (const ext of extensions) {
      const candidate = join(dir.replace(/^"|"$/g, ''), name + ext)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

export function inspect({
  args = [],
  env = process.env,
  platform = process.platform,
  cwd = root,
} = {}) {
  const results = []
  const add = (ok, label, advice) => results.push({ ok, label, advice: ok ? '' : advice })
  const command = (name, advice) => {
    const path = findCommand(name, env, platform)
    add(Boolean(path), name, advice)
    return path
  }
  const [major, minor] = process.versions.node.split('.').map(Number)
  add(
    major === 24 && minor >= 2,
    'Node ^24.2.0',
    'Install a Node version supported by package.json (24.2.0 or later within major 24).',
  )
  const git = command('git', 'Install Git and add it to PATH.')
  const pinned = manifest.packageManager.split('@')[1]
  const bun = command('bun', `Install Bun ${pinned} and add it to PATH.`)
  if (bun) {
    const version = spawnSync(bun, ['--version'], { encoding: 'utf8', env })
    add(
      version.status === 0 && version.stdout.trim() === pinned,
      'Bun ' + pinned,
      'Use the version pinned in package.json (' + manifest.packageManager + ').',
    )
  }
  add(
    existsSync(join(cwd, 'node_modules', 'vite', 'package.json')),
    'Web dependencies',
    'Run bun install --frozen-lockfile from the repository root.',
  )
  if (git) {
    const config = spawnSync(git, ['config', '--get', 'core.hooksPath'], {
      cwd,
      encoding: 'utf8',
      env,
    })
    const hooksPath = config.status === 0 ? config.stdout.trim() : ''
    const expected = resolve(cwd, '.husky', '_')
    const generated =
      hooksPath &&
      resolve(cwd, hooksPath) === expected &&
      ['pre-commit', 'pre-push'].every((name) => existsSync(join(expected, name)))
    add(
      Boolean(generated),
      'Husky hook installation',
      'Check core.hooksPath and generated hooks; after installing dependencies run bun x --no-install husky. Run missing checks explicitly until hooks are active.',
    )
  }
  const gitleaks = join(
    cwd,
    '.artifacts',
    'tools',
    'gitleaks',
    platform === 'win32' ? 'gitleaks.exe' : 'gitleaks',
  )
  const cacheRoot =
    platform === 'win32'
      ? env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
      : env.XDG_CACHE_HOME || join(homedir(), '.cache')
  const cachedGitleaks = join(
    cacheRoot,
    'ashbal-tools',
    'gitleaks',
    '8.30.1',
    platform === 'win32' ? 'gitleaks.exe' : 'gitleaks',
  )
  add(existsSync(gitleaks) || existsSync(cachedGitleaks), 'Gitleaks', 'Run bun run setup:security.')
  if (args.includes('--rust')) {
    const docker = command(
      'docker',
      'Install Docker and start its engine for Rust checks on Windows.',
    )
    if (docker) {
      const result = spawnSync(docker, ['info', '--format', '{{.ServerVersion}}'], {
        encoding: 'utf8',
        env,
        timeout: 10000,
        stdio: 'pipe',
      })
      add(
        result.status === 0,
        'Docker engine',
        'Start the Docker engine and retry; follow the repository Docker instructions for Rust checks.',
      )
    }
  }
  if (args.includes('--live'))
    command('railway', 'Install the Railway CLI and authenticate before live verification.')
  return results
}

function main() {
  const args = process.argv.slice(2)
  if (args.includes('--help')) {
    console.log('Usage: node scripts/doctor.mjs [--rust] [--live]')
    return
  }
  if (args.some((arg) => !['--rust', '--live'].includes(arg))) {
    console.error('Usage: node scripts/doctor.mjs [--rust] [--live]')
    process.exitCode = 2
    return
  }
  const results = inspect({ args })
  if (!findCommand('rg')) console.warn('ripgrep unavailable. Use git grep for tracked files.')
  for (const result of results)
    console.log(
      `${result.ok ? 'OK' : 'MISSING'} ${result.label}${result.advice ? `: ${result.advice}` : ''}`,
    )
  console.log('Hook installation does not prove hooks ran; record checks for the final revision.')
  if (results.some((result) => !result.ok)) process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
