import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { z } from 'zod'
import { googleContactsClient } from './google-contacts-client.mjs'

const project = '4976415b-44bb-4fe4-a0c3-2c20d8046c01'
const target = ['--project', project, '--environment', 'production', '--service', 'ashbal']
function railway(args, input) {
  return execFileSync(process.env.RAILWAY_CLI || 'railway', args, {
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
}

async function connect() {
  const env = JSON.parse(railway(['variable', 'list', ...target, '--json']))
  if (
    env.RAILWAY_PROJECT_ID !== project ||
    env.RAILWAY_SERVICE_NAME !== 'ashbal' ||
    env.RAILWAY_ENVIRONMENT_NAME !== 'production' ||
    env.GOOGLE_CONTACTS_REFRESH_TOKEN
  )
    throw new Error()
  const client = googleContactsClient(env.GOOGLE_CONTACTS_CLIENT_JSON)
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(48).toString('base64url')
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const redirect = 'http://127.0.0.1:' + server.address().port
  const scope = 'https://www.googleapis.com/auth/contacts'
  const params = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: redirect,
    response_type: 'code',
    scope: 'openid email ' + scope,
    access_type: 'offline',
    prompt: 'select_account consent',
    state,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  })
  const timer = setTimeout(() => server.close(), 300000)
  try {
    const code = await new Promise((resolve, reject) => {
      server.on('close', () => reject(new Error()))
      server.on('request', (req, res) => {
        const query = new URL(req.url, redirect).searchParams
        if (query.get('state') !== state) {
          res.writeHead(400).end()
          return
        }
        res
          .writeHead(200, {
            'Content-Type': 'text/plain',
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
          })
          .end('Return to the terminal to check the connection.')
        if (query.get('code')) resolve(query.get('code'))
        else reject(new Error())
      })
      console.log(
        'Choose the shared mosque account to connect to Al-Bouti production. Open this URL on this computer.',
      )
      const url = client.authorizationUrl + '?' + params
      if (process.platform === 'win32') {
        execFileSync(
          'powershell.exe',
          ['-NoProfile', '-Command', 'Start-Process -FilePath $env:ASHBAL_CONSENT_URL'],
          { env: { ...process.env, ASHBAL_CONSENT_URL: url }, windowsHide: true },
        )
      } else console.log(url)
    })
    const response = await fetch(client.tokenUrl, {
      method: 'POST',
      body: new URLSearchParams({
        client_id: client.clientId,
        client_secret: client.clientSecret,
        redirect_uri: redirect,
        code,
        code_verifier: verifier,
        grant_type: 'authorization_code',
      }),
    })
    const token = z
      .object({
        refresh_token: z.string().min(1),
        access_token: z.string().min(1),
        scope: z.string(),
      })
      .parse(await response.json())
    const grantedScopes = new Set(token.scope.split(' '))
    if (!grantedScopes.has(scope)) throw new Error()
    const info = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: 'Bearer ' + token.access_token },
    })
    const { email } = z
      .object({ email_verified: z.literal(true), email: z.email() })
      .parse(await info.json())
    railway(
      ['variable', 'set', ...target, '--stdin', '--skip-deploys', 'GOOGLE_CONTACTS_EMAIL'],
      email,
    )
    railway(
      ['variable', 'set', ...target, '--stdin', 'GOOGLE_CONTACTS_REFRESH_TOKEN'],
      token.refresh_token,
    )
    console.log(
      'Shared Google Contacts connected. Check the account shown in Community before creating a contact.',
    )
  } finally {
    clearTimeout(timer)
    server.close()
  }
}
connect().catch(() => {
  console.error(
    'Connection failed. Check the production target, existing grant, OAuth consent and People API access.',
  )
  process.exitCode = 1
})
