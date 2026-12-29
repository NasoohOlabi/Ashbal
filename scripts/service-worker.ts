import { build } from 'vite'
import { appViewQueryKeys } from '../src/appViewQueryKeys.ts'

// Keep a single classic worker for both deployed registrations and new installs.
// The web build hashes the bundled dependencies along with the application.
export async function bundleServiceWorker() {
  const result = await build({
    configFile: false,
    publicDir: false,
    logLevel: 'silent',
    build: {
      lib: { entry: 'src/serviceWorker.js', name: 'AshbalWorker', formats: ['iife'] },
      write: false,
      target: 'es2022',
    },
  })
  const [output] = Array.isArray(result) ? result : [result]
  if (!('output' in output) || output.output.length !== 1 || output.output[0].type !== 'chunk')
    throw new Error('Expected one classic service worker')
  return output.output[0].code
}

export function serviceWorkerSource(worker: string, version: string, files: string[]) {
  return `
const scope = new URL(self.registration.scope)
const prefix = 'ashbal-' + encodeURIComponent(scope.pathname) + '-'
const cacheName = prefix + ${JSON.stringify(version)}
const urls = ${JSON.stringify(files)}.map((file) => new URL(file, scope).href)
const index = new URL('index.html', scope).href
const appNavigationKeys = new Set(${JSON.stringify(appViewQueryKeys)});
${worker}
`
}
