import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { z } from 'zod'
import { loadSite, siteAssets } from './site'
import originalDeployment from '../sites/al-bouti/railway.json' with { type: 'json' }
import originalProfile from '../sites/al-bouti/site.json' with { type: 'json' }

const DEFAULT_ORIGIN = originalProfile.origin
const DEFAULT_PROJECT = originalDeployment.project
const DEFAULT_SERVICES = originalDeployment.services.slice(0, 1)

const deploymentSchema = z.strictObject({
  project: z.uuid(),
  services: z.array(z.string().regex(/^[a-zA-Z0-9_-]+$/)).min(1),
})

export interface VerifyLiveOptions {
  site?: string
  origin: string
  project: string
  sha: string | null
  services: string[]
  environment: string
  skipRailway: boolean
  waitSeconds: number
  pollSeconds: number
}

export interface RailwayDeploymentRecord {
  id?: string
  status?: string
  commitHash?: string
  meta?: { commitHash?: string }
}

export interface DeploymentMatch {
  matches: boolean
  activeId: string | null
  activeStatus: string | null
  activeCommit: string | null
  matchingStatus: string | null
  matchingId: string | null
}

export interface HttpVerificationSummary {
  origin: string
  healthStatus: number
  entryAsset: string
  swStatus: number
  build: string
  anonymousSessionNull: boolean
  mcpResourceVerified: boolean
}

export function parseArgs(argv: string[]): VerifyLiveOptions {
  const options: VerifyLiveOptions = {
    origin: DEFAULT_ORIGIN,
    project: DEFAULT_PROJECT,
    sha: null,
    services: [],
    environment: 'production',
    skipRailway: false,
    waitSeconds: 0,
    pollSeconds: 10,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--site') {
      const slug = argv[++i]
      if (
        !slug ||
        options.site ||
        ['--project', '--service', '--origin', '--environment'].some((flag) => argv.includes(flag))
      ) {
        throw new Error('Use one --site slug without target overrides')
      }
      const { directory, profile } = loadSite(slug)
      const deployment = deploymentSchema.parse(
        JSON.parse(readFileSync(join(directory, 'railway.json'), 'utf8')),
      )
      options.site = slug
      options.origin = profile.origin
      options.project = deployment.project
      options.services = deployment.services
    } else if (arg === '--origin') options.origin = argv[++i] ?? DEFAULT_ORIGIN
    else if (arg === '--project') options.project = argv[++i] ?? DEFAULT_PROJECT
    else if (arg === '--sha') options.sha = argv[++i] ?? ''
    else if (arg === '--service') {
      const value = argv[++i]
      if (!value || value.startsWith('--')) throw new Error('Expected a service name')
      if (!options.services.includes(value)) options.services.push(value)
    } else if (arg === '--environment') options.environment = argv[++i] ?? 'production'
    else if (arg === '--skip-railway') options.skipRailway = true
    else if (arg === '--wait') options.waitSeconds = Number(argv[++i] ?? 0)
    else if (arg === '--poll') options.pollSeconds = Number(argv[++i] ?? 10)
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: tsx scripts/verify-live.ts [--sha <commit>] [--site <slug> | --origin <url> --project <id> --service <name> --environment production] [--wait <seconds>] [--skip-railway]',
      )
      process.exit(0)
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }
  if (options.sha !== null && !/^[a-f0-9]{7,40}$/i.test(options.sha)) throw new Error('Invalid SHA')
  if (
    !Number.isFinite(options.waitSeconds) ||
    options.waitSeconds < 0 ||
    !Number.isFinite(options.pollSeconds) ||
    options.pollSeconds <= 0
  )
    throw new Error('Invalid wait or poll interval')
  const origin = new URL(options.origin)
  if (
    !['https:', 'http:'].includes(origin.protocol) ||
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash ||
    origin.pathname !== '/'
  )
    throw new Error('Expected a plain HTTP(S) origin')
  options.origin = origin.origin
  if (options.project === DEFAULT_PROJECT || !options.services.length)
    options.services = [...new Set([...DEFAULT_SERVICES, ...options.services])]
  return options
}

export function extractEntryAsset(html: string): string | null {
  const match = html.match(/src="\.?\/?(assets\/[\w.-]+\.js)"/)
  return match?.[1] ?? null
}

function readLocalHeadSha(): string {
  return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
}

function railwayExecutable(): string {
  if (process.platform !== 'win32') return 'railway'
  for (const directory of process.env.PATH?.split(delimiter) ?? []) {
    if (!directory) continue
    for (const suffix of ['railway.exe', 'node_modules/@railway/cli/bin/railway.exe']) {
      const candidate = join(directory, suffix)
      if (existsSync(candidate)) return candidate
    }
  }
  return 'railway.exe'
}

function listRailwayDeployments(
  project: string,
  service: string,
  environment: string,
): RailwayDeploymentRecord[] {
  const raw = execFileSync(
    railwayExecutable(),
    [
      'deployment',
      'list',
      '--project',
      project,
      '--service',
      service,
      '--environment',
      environment,
      '--json',
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const parsed: unknown = JSON.parse(raw)
  return Array.isArray(parsed) ? (parsed as RailwayDeploymentRecord[]) : []
}

export function matchDeployment(
  deployments: RailwayDeploymentRecord[],
  expectedSha: string,
): DeploymentMatch {
  const normalized = expectedSha.toLowerCase()
  const activeSuccess = deployments.find((item) => item?.status === 'SUCCESS') ?? null
  const matching =
    deployments.find((item) => {
      const hash = String(item?.meta?.commitHash ?? item?.commitHash ?? '').toLowerCase()
      return hash.startsWith(normalized)
    }) ?? null
  const activeHash = String(
    activeSuccess?.meta?.commitHash ?? activeSuccess?.commitHash ?? '',
  ).toLowerCase()
  const matches = Boolean(normalized) && activeHash.startsWith(normalized)
  return {
    matches,
    activeId: activeSuccess?.id ?? null,
    activeStatus: activeSuccess?.status ?? null,
    activeCommit: activeHash || null,
    matchingStatus: matching?.status ?? null,
    matchingId: matching?.id ?? null,
  }
}

async function fetchChecked(url: string, init?: RequestInit) {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
    ...init,
  })
  const text = await response.text()
  return {
    ok: response.ok,
    status: response.status,
    headers: Object.fromEntries(response.headers.entries()),
    text,
  }
}

export async function verifyHttpEndpoints(origin: string): Promise<HttpVerificationSummary> {
  const health = await fetchChecked(`${origin}/health`)
  if (!health.ok) throw new Error(`/health returned HTTP ${health.status}`)
  const healthBody = JSON.parse(health.text) as { ok?: unknown }
  if (healthBody?.ok !== true) throw new Error('/health JSON did not report ok: true')
  const healthCache = String(health.headers['cache-control'] ?? '')
  if (!/no-store/i.test(healthCache)) {
    throw new Error(`/health Cache-Control missing no-store: ${healthCache}`)
  }

  const home = await fetchChecked(`${origin}/`)
  if (!home.ok) throw new Error(`/ returned HTTP ${home.status}`)
  const entryAsset = extractEntryAsset(home.text)
  if (!entryAsset) throw new Error('Could not locate built JS entry asset in / HTML')

  const asset = await fetchChecked(`${origin}/${entryAsset}`)
  if (!asset.ok) throw new Error(`/${entryAsset} returned HTTP ${asset.status}`)
  const assetCache = String(asset.headers['cache-control'] ?? '')
  if (!/immutable/i.test(assetCache)) {
    throw new Error(`/${entryAsset} Cache-Control missing immutable: ${assetCache}`)
  }

  const sw = await fetchChecked(`${origin}/sw.js`)
  if (!sw.ok) throw new Error(`/sw.js returned HTTP ${sw.status}`)
  const build = home.text.match(/<meta name="ashbal-pwa-build" content="([a-f0-9]{16})"/)?.[1]
  if (
    !build ||
    !sw.text.includes(`const cacheName = prefix + "${build}"`) ||
    !sw.text.includes(JSON.stringify(entryAsset))
  ) {
    throw new Error('Service worker does not match the page build and entry asset')
  }

  const session = await fetchChecked(`${origin}/api/auth/get-session`)
  if (!session.ok) throw new Error(`/api/auth/get-session returned HTTP ${session.status}`)
  if (JSON.parse(session.text) !== null) {
    throw new Error('/api/auth/get-session did not return null for an anonymous probe')
  }

  const mcpMetadata = await fetchChecked(`${origin}/.well-known/oauth-protected-resource/mcp`)
  if (!mcpMetadata.ok) {
    throw new Error(`/.well-known/oauth-protected-resource/mcp returned HTTP ${mcpMetadata.status}`)
  }
  const mcpBody = JSON.parse(mcpMetadata.text) as { resource?: unknown }
  const expectedResource = `${origin}/mcp`
  if (mcpBody?.resource !== expectedResource) {
    throw new Error(`Protected resource metadata did not match ${expectedResource}`)
  }

  return {
    origin,
    healthStatus: health.status,
    entryAsset,
    swStatus: sw.status,
    build,
    anonymousSessionNull: true,
    mcpResourceVerified: true,
  }
}

async function waitForRailway(params: {
  project: string
  services: string[]
  environment: string
  sha: string
  waitSeconds: number
  pollSeconds: number
}) {
  const deadline = Date.now() + Math.max(0, params.waitSeconds) * 1000
  while (true) {
    const results: Record<string, DeploymentMatch> = {}
    let allMatched = true
    for (const service of params.services) {
      const deployments = listRailwayDeployments(params.project, service, params.environment)
      const check = matchDeployment(deployments, params.sha)
      results[service] = check
      if (!check.matches) allMatched = false
    }
    if (allMatched || Date.now() >= deadline) {
      return { allMatched, results }
    }
    await new Promise((resolve) => setTimeout(resolve, Math.max(1, params.pollSeconds) * 1000))
  }
}

export async function run(argv = process.argv.slice(2)) {
  const options = parseArgs(argv)
  const sha = options.sha || readLocalHeadSha()
  const report: {
    sha: string
    railway: Record<string, DeploymentMatch> | null
    http: HttpVerificationSummary | null
  } = { sha, railway: null, http: null }
  if (!options.skipRailway) {
    const railway = await waitForRailway({
      project: options.project,
      services: options.services,
      environment: options.environment,
      sha,
      waitSeconds: options.waitSeconds,
      pollSeconds: options.pollSeconds,
    })
    report.railway = railway.results
    if (!railway.allMatched) {
      console.error(JSON.stringify(report, null, 2))
      throw new Error(`Active Railway deployment does not match ${sha}`)
    }
  }
  report.http = await verifyHttpEndpoints(options.origin)
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.goto(`${options.origin}/?page=app`, { waitUntil: 'domcontentloaded' })
    await page.locator('#sign-in-phone').waitFor({ state: 'visible' })
    const build = await page.locator('meta[name="ashbal-pwa-build"]').getAttribute('content')
    if (build !== report.http.build) throw new Error('Sign-in loaded a different build')
    if (options.site) {
      const selected = loadSite(options.site)
      const { profile } = selected
      const root = page.locator('html')
      if (
        (await page.title()) !== profile.nameAr ||
        (await root.getAttribute('data-palette')) !== profile.palette ||
        (await root.getAttribute('data-mark')) !== profile.markShape
      ) {
        throw new Error('Sign-in does not match the selected site')
      }
      for (const [file, expected] of siteAssets(selected)) {
        if (
          ![
            'manifest.webmanifest',
            'station.webmanifest',
            'brand/ashbal/mark-light.png',
            'brand/ashbal/mark-dark.png',
          ].includes(file)
        )
          continue
        const response = await page.request.get(new URL(file, options.origin).href, {
          maxRedirects: 0,
        })
        if (!response.ok() || !(await response.body()).equals(expected))
          throw new Error(`Site asset mismatch in ${file}`)
      }
    }
  } finally {
    await browser.close()
  }
  console.log(JSON.stringify({ ...report, signInVisible: true }, null, 2))
  return report
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  run().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
