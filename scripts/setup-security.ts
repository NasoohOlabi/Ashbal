import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const version = '8.30.1'
const os =
  process.platform === 'win32'
    ? 'windows'
    : process.platform === 'linux'
      ? 'linux'
      : process.platform === 'darwin'
        ? 'darwin'
        : null
const arch = process.arch === 'x64' || process.arch === 'arm64' ? process.arch : null
if (!os || !arch)
  throw new Error('Unsupported platform: install Gitleaks 8.30.1 into .artifacts/tools/gitleaks')
const executable = os === 'windows' ? 'gitleaks.exe' : 'gitleaks'
const cacheRoot =
  os === 'windows'
    ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    : process.env.XDG_CACHE_HOME || join(homedir(), '.cache')
const sharedDir = join(cacheRoot, 'ashbal-tools', 'gitleaks', version)
const sharedBinary = join(sharedDir, executable)
const directory = resolve('.artifacts/tools/gitleaks')
const localBinary = join(directory, executable)
await mkdir(directory, { recursive: true })
if (existsSync(sharedBinary)) {
  if (!existsSync(localBinary)) await copyFile(sharedBinary, localBinary)
  console.info(`Reused cached Gitleaks ${version} from ${sharedDir}`)
  process.exit(0)
}
const extension = os === 'windows' ? 'zip' : 'tar.gz'
const asset = `gitleaks_${version}_${os}_${arch}.${extension}`
const base = `https://github.com/gitleaks/gitleaks/releases/download/v${version}`
async function download(name: string) {
  const response = await fetch(`${base}/${name}`)
  if (!response.ok) throw new Error(`Security tool download failed (${response.status})`)
  return response
}
const checksums = await (await download(`gitleaks_${version}_checksums.txt`)).text()
const expected = checksums
  .split('\n')
  .map((line) => line.trim().split(/\s+/))
  .find((parts) => parts[1] === asset)?.[0]
const content = await (await download(asset)).arrayBuffer()
const actual = createHash('sha256').update(Buffer.from(content)).digest('hex')
if (!expected || actual !== expected) throw new Error('Gitleaks checksum mismatch')
const archive = join(directory, asset)
await writeFile(archive, Buffer.from(content))
const result =
  os === 'windows'
    ? spawnSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          'Expand-Archive -LiteralPath $env:GITLEAKS_ARCHIVE -DestinationPath $env:GITLEAKS_DIRECTORY -Force',
        ],
        { env: { ...process.env, GITLEAKS_ARCHIVE: archive, GITLEAKS_DIRECTORY: directory } },
      )
    : spawnSync('tar', ['-xzf', archive, '-C', directory])
if (result.status !== 0) throw new Error('Could not extract security tool')
if (os !== 'windows') await chmod(localBinary, 0o755)
try {
  await mkdir(sharedDir, { recursive: true })
  await copyFile(localBinary, sharedBinary)
  if (os !== 'windows') await chmod(sharedBinary, 0o755)
} catch {
  // Best-effort cross-worktree cache population.
}
console.info(`Installed checksum-verified Gitleaks ${version}`)
