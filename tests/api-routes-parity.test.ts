import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest-runner'
import { API_GET_PATHS, API_POST_PATHS } from '../src/api/endpoints'

function rust(module: string) {
  return readFileSync('rust-sync/src/' + module + '.rs', 'utf8')
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
    .replace(/\s+/g, ' ')
}

function capture(source: string, pattern: RegExp) {
  const found = pattern.exec(source)
  if (!found) throw new Error('Review Rust router extraction for ' + pattern)
  return found[1]
}

const api = rust('api')
const main = rust('main')
const router = capture(
  api,
  /fn router\(&self\) -> Router \{ (.*?) pub\(crate\) async fn authorize_socket/,
)
const dispatch = capture(api, /let route = match path \{ (.*?) \}; let allowed_method/)
const methods = capture(api, /let allowed_method = match route \{ (.*?) \}; if !allowed_method/)
const writes = [...paths(api, 'WRITE_PATHS'), ...paths(rust('admin_accounts'), 'PATHS')]

function resolvePath(token: string, source: string) {
  if (token.startsWith('"')) return capture(token, /^"(\/api\/[^"]+)"$/)
  const [module, name] = token.split('::')
  return capture(
    name ? rust(module) : source,
    new RegExp('const ' + (name ?? module) + '\\s*:\\s*&str\\s*=\\s*"([^"]+)"'),
  )
}

function paths(source: string, name: string) {
  const list = capture(source, new RegExp('const ' + name + ': &\\[&str\\] = &\\[(.*?)\\];'))
  return list
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
    .map((token) => resolvePath(token, source))
}

describe('shipping Rust account routes', () => {
  it('mounts the API and dispatches every declared write as POST', () => {
    expect(main).toContain('let routes = api.router();')
    expect(main).toContain('.merge(routes)')
    expect(router).toContain(
      'for path in WRITE_PATHS.iter().chain(admin_accounts::PATHS) { router = router.route(path, any(handle)); }',
    )
    expect(dispatch).toContain(
      'path if WRITE_PATHS.contains(&path) || admin_accounts::PATHS.contains(&path) => { Route::Write }',
    )
    expect(writes.length).toBeGreaterThan(0)
    expect(API_POST_PATHS).toEqual(expect.arrayContaining(writes))
  })

  it('matches methods and exact paths, including constants, dual-method routes and QR templates', () => {
    const get = new Set<string>()
    const post = new Set(writes)

    // Axum's any(handle) is only a registration. Pair it with the path match
    // and method guard, never a path mentioned in a comment or handler body.
    const registrations = new Set(
      Array.from(router.matchAll(/\.route\(([^, ]+), any\(handle\)\)/g), (m) => m[1]),
    )
    const postOnly = capture(methods, /^([:\w |]+) => \*method == Method::POST,/).split(' | ')
    const both = capture(
      methods,
      / ([\w:]+(?: \| [\w:]+)*) => \{ matches!\(\*method, Method::GET \| Method::POST\) \}/,
    ).split(' | ')
    expect(postOnly).toContain('Route::Write')
    // Fail closed on new method overrides instead of assuming they use the
    // default GET arm. Homework has a separate path list and client.
    expect(methods.match(/=>/g)).toHaveLength(4)
    expect(methods).toContain('Route::Homework =>')
    expect(methods).toContain('_ => *method == Method::GET,')
    for (const [, token, route] of dispatch.matchAll(/("[^"]+"|\w+::\w+) => (Route::\w+),/g)) {
      expect(registrations.has(token), token + ' must be registered').toBe(true)
      const path = resolvePath(token, api)
      if (!postOnly.includes(route)) get.add(path)
      if (postOnly.includes(route) || both.includes(route)) post.add(path)
    }

    expect(router).toContain('.merge(auth_invitation_profile::router(')
    const profile = rust('auth_invitation_profile')
    expect(profile).toContain('Method::POST => save(')
    post.add(capture(profile, /\.route\("([^"]+)", any\(update\)\)/))

    expect(main).toContain('.merge(qr_sessions::router(')
    const qr = rust('qr_sessions')
    expect(qr).toContain('router_with_peers(pool, origin, secret, peers_enabled())')
    for (const [, path, handlers] of qr.matchAll(
      /\.route\( *"(\/api\/attendance\/qr\/[^"]+)", ((?:\.?(?:get|post)\([\w:]+\))+),? *\)/g,
    )) {
      if (handlers.includes('get(')) get.add(path)
      if (handlers.includes('post(')) post.add(path)
    }
    expect([...API_GET_PATHS].sort()).toEqual([...get].sort())
    expect([...API_POST_PATHS].sort()).toEqual([...post].sort())
  })
})
