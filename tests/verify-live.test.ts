import { createServer } from 'node:http'
import { describe, expect, it } from 'vitest-runner'
import {
  extractEntryAsset,
  matchDeployment,
  parseArgs,
  verifyHttpEndpoints,
} from '../scripts/verify-live.ts'

describe('verify-live helpers', () => {
  it('pins the origin, project and workers together for named sites', () => {
    expect(parseArgs(['--site', 'sayyid-alkawnain'])).toMatchObject({
      project: '14d94e41-bf94-4b23-8f5f-4b2e99b7a429',
      origin: 'https://sayyid-alkawnain.up.railway.app',
      services: ['sayyid-alkawnain', 'kawnain-telegram'],
    })
    expect(() => parseArgs(['--project', 'other', '--site', 'al-bouti'])).toThrow(
      'target overrides',
    )
    expect(() => parseArgs(['--site'])).toThrow('one --site')
  })
  it('uses the named services for an independent Railway project', () => {
    expect(
      parseArgs(['--service', 'web', '--project', 'other', '--service', 'bot']).services,
    ).toEqual(['web', 'bot'])
  })
  it('checks both services when Telegram is added', () => {
    expect(parseArgs(['--service', 'ashbal-telegram']).services).toEqual([
      'ashbal',
      'ashbal-telegram',
    ])
    expect(() => parseArgs(['--sha', 'f'])).toThrow('Invalid SHA')
    expect(() => parseArgs(['--sha'])).toThrow('Invalid SHA')
    expect(() => parseArgs(['--wait', 'bad'])).toThrow('Invalid wait')
    expect(() => parseArgs(['--origin', 'https://example.test/?id=1'])).toThrow('Expected a plain')
  })
  it('extracts relative and root-relative entry JS assets from built HTML', () => {
    expect(
      extractEntryAsset('<script type="module" src="./assets/index-abc123.js"></script>'),
    ).toBe('assets/index-abc123.js')
    expect(extractEntryAsset('<script type="module" src="/assets/app-xyz.js"></script>')).toBe(
      'assets/app-xyz.js',
    )
    expect(extractEntryAsset('<html></html>')).toBeNull()
  })

  it('matches active Railway SUCCESS deployment by full or prefix SHA', () => {
    const deployments = [
      { id: 'dep-pending', status: 'BUILDING', meta: { commitHash: 'aaaa11112222' } },
      { id: 'dep-live', status: 'SUCCESS', meta: { commitHash: 'f88a29f1234567890' } },
    ]
    expect(matchDeployment(deployments, 'f88a29f')).toMatchObject({
      matches: true,
      activeId: 'dep-live',
      activeStatus: 'SUCCESS',
    })
    expect(matchDeployment(deployments, 'aaaa111')).toMatchObject({
      matches: false,
      activeId: 'dep-live',
      matchingId: 'dep-pending',
      matchingStatus: 'BUILDING',
    })
    expect(matchDeployment(deployments, 'f88a29f1234567890aaa').matches).toBe(false)
  })

  it('verifies /health, entry asset caching, /sw.js, anonymous session, and OAuth metadata', async () => {
    let origin = ''
    let workerBuild = '0123456789abcdef'
    const server = createServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify({ ok: true }))
        return
      }
      if (req.url === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(
          '<!doctype html><meta name="ashbal-pwa-build" content="0123456789abcdef" /><script type="module" src="./assets/index-123.js"></script>',
        )
        return
      }
      if (req.url === '/assets/index-123.js') {
        res.writeHead(200, {
          'content-type': 'application/javascript',
          'cache-control': 'public, max-age=31536000, immutable',
        })
        res.end('console.log("ok")')
        return
      }
      if (req.url === '/sw.js') {
        res.writeHead(200, { 'content-type': 'application/javascript' })
        res.end(`const cacheName = prefix + "${workerBuild}"\nconst urls = ["assets/index-123.js"]`)
        return
      }
      if (req.url === '/api/auth/get-session') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('null')
        return
      }
      if (req.url === '/.well-known/oauth-protected-resource/mcp') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ resource: `${origin}/mcp` }))
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Expected TCP port')
      origin = `http://127.0.0.1:${address.port}`
      const summary = await verifyHttpEndpoints(origin)
      expect(summary).toEqual({
        origin,
        healthStatus: 200,
        entryAsset: 'assets/index-123.js',
        swStatus: 200,
        build: '0123456789abcdef',
        anonymousSessionNull: true,
        mcpResourceVerified: true,
      })
      workerBuild = 'fedcba9876543210'
      await expect(verifyHttpEndpoints(origin)).rejects.toThrow('Service worker does not match')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
