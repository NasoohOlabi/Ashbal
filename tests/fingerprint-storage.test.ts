import { randomBytes, randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { expect, test } from 'vitest-runner'
import { startRustBackend } from './rust-backend-server'

const database = process.env.TEST_RAILWAY_DATABASE_URL
const binary = process.env.TEST_RUST_FINGERPRINT_BINARY
const integration = binary ? test : test.skip

integration(
  'the shipped fingerprint API preserves multiple encrypted templates and exact retries',
  async () => {
    const token = process.env.FINGERPRINT_API_TOKEN
    if (!database || !binary || !token || !process.env.FINGERPRINT_ENCRYPTION_KEY) {
      throw new Error(
        'A disposable database, Rust executable and synthetic credentials are required',
      )
    }

    const pool = new Pool({ connectionString: database })
    const studentId = randomUUID()
    const historicalId = randomUUID()
    const source = randomUUID()
    const plain = randomBytes(128)
    const first = { sourceId: source + '-1', studentId, template: plain.toString('base64') }
    const second = { ...first, sourceId: source + '-2' }
    const historical = {
      sourceId: source + '-3',
      studentId: historicalId,
      template: randomBytes(65_536).toString('base64'),
    }
    const sourceIds = [first.sourceId, second.sourceId, historical.sourceId]
    let rust: Awaited<ReturnType<typeof startRustBackend>> | undefined

    try {
      await pool.query(
        "INSERT INTO students (id, name, active) VALUES ($1, 'Synthetic learner', true), ($2, 'Synthetic historical learner', false)",
        [studentId, historicalId],
      )
      const fixtureOrigin = 'http://127.0.0.1'
      rust = await startRustBackend(
        binary,
        database,
        { publicOrigin: fixtureOrigin },
        randomBytes(32).toString('hex'),
      )
      const endpoint = rust.origin + '/api/desktop/fingerprints'
      const authorization = { authorization: 'Bearer ' + token }
      const post = (input: unknown, headers: Record<string, string> = authorization) =>
        fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify(input),
        })

      for (const denied of [
        await fetch(endpoint),
        await fetch(endpoint, {
          headers: { authorization: 'Bearer ' + randomBytes(32).toString('hex') },
        }),
        await fetch(endpoint, { headers: { cookie: 'better-auth.session_token=synthetic' } }),
        await post(first, {}),
      ]) {
        expect(denied.status).toBe(401)
        expect(denied.headers.get('cache-control')).toBe('no-store')
        expect(await denied.text()).toBe('')
      }
      expect((await fetch(endpoint, { method: 'DELETE', headers: authorization })).status).toBe(405)
      const empty = await fetch(endpoint, { headers: authorization })
      expect(empty.status).toBe(200)
      expect(await empty.json()).toEqual({ templates: [] })

      for (const invalid of [
        { ...first, studentId: 'invalid-id' },
        { ...first, studentId: randomUUID() },
        { ...first, sourceId: '\u0000' },
        { ...first, sourceId: '\u00e9'.repeat(101) },
        { ...first, template: '' },
        { ...first, template: 'invalid-base64!' },
        { ...first, template: Buffer.alloc(65_537).toString('base64') },
      ]) {
        expect((await post(invalid)).status).toBe(400)
      }
      expect((await post({ ...first, template: 'a'.repeat(100_000) })).status).toBe(413)

      const retries = await Promise.all([post(first), post(first)])
      for (const response of retries) {
        expect(response.status).toBe(204)
        expect(response.headers.get('cache-control')).toBe('no-store')
      }
      expect((await post(second)).status).toBe(204)
      expect((await post(historical)).status).toBe(204)
      expect((await post({ ...first, studentId: historicalId })).status).toBe(409)
      expect((await post({ ...first, template: 'AQ==' })).status).toBe(409)

      const result = await fetch(endpoint, { headers: authorization })
      expect(result.status).toBe(200)
      expect(result.headers.get('cache-control')).toBe('no-store')
      expect(await result.json()).toEqual({ templates: [first, second, historical] })

      const stored = await pool.query<{ nonce: Buffer; ciphertext: Buffer }>(
        'SELECT nonce, ciphertext FROM fingerprint_templates WHERE source_id = ANY($1) ORDER BY source_id',
        [sourceIds],
      )
      expect(stored.rows).toHaveLength(3)
      for (const row of stored.rows.slice(0, 2)) {
        expect(row.nonce).toHaveLength(12)
        expect(row.ciphertext).toHaveLength(plain.length + 16)
        expect(row.ciphertext.includes(plain)).toBe(false)
      }
      expect(stored.rows[0]?.nonce).not.toEqual(stored.rows[1]?.nonce)
      expect(stored.rows[0]?.ciphertext).not.toEqual(stored.rows[1]?.ciphertext)

      await pool.query(
        'UPDATE fingerprint_templates SET ciphertext = set_byte(ciphertext, 0, get_byte(ciphertext, 0) # 1) WHERE source_id = $1',
        [first.sourceId],
      )
      const unreadable = await fetch(endpoint, { headers: authorization })
      expect(unreadable.status).toBe(500)
      expect(await unreadable.text()).toBe('')
      expect((await post(first)).status).toBe(500)
    } finally {
      await rust?.close()
      try {
        await pool.query('DELETE FROM fingerprint_templates WHERE source_id = ANY($1)', [sourceIds])
        await pool.query('DELETE FROM students WHERE id = ANY($1)', [[studentId, historicalId]])
      } finally {
        await pool.end()
      }
    }
  },
  30_000,
)
