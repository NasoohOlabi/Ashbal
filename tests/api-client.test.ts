import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest-runner'
import {
  ApiError,
  apiGet,
  apiPost,
  createApiClient,
  getEndpoints as get,
  postEndpoints as post,
  type ApiEndpoint,
} from '../src/api'

const origin = 'https://example.test'
const userId = 'synthetic-user'
const id = '11111111-1111-4111-8111-111111111111'
const edit = { id, time: '2026-12-30T00:00:00.000Z', base: '42' }
const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.stubGlobal('window', { location: { origin } })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  fetchMock.mockReset()
})

describe('typed account transport', () => {
  it('pins reads to the current account and forwards validators, focus and notebook base', async () => {
    fetchMock.mockResolvedValue(
      Response.json({ delta: 'append', baseCount: 12, events: [] }, { headers: { etag: '"new"' } }),
    )
    const result = await apiGet(get.notebook, {
      userId,
      query: { focusView: 'student', focusStudent: id },
      validator: '"old"',
      notebookBase: 'base-token',
    })
    expect(result.ok).toBe(true)
    if (!result.ok) throw result.error
    expect(result.data).toEqual({ delta: 'append', baseCount: 12, events: [] })
    expect(result.headers.get('etag')).toBe('"new"')
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(origin + '/api/notebook?focusView=student&focusStudent=' + id)
    expect(init).toMatchObject({
      method: 'GET',
      credentials: 'same-origin',
      mode: 'same-origin',
      redirect: 'error',
    })
    const headers = new Headers(init?.headers)
    expect(headers.get('X-User-Id')).toBe(userId)
    expect(headers.get('If-None-Match')).toBe('"old"')
    expect(headers.get('X-Notebook-Base')).toBe('base-token')
  })

  it('serializes the validated body and preserves the edit identity, base and receipt', async () => {
    fetchMock.mockResolvedValue(Response.json({ saved: true, revision: '43' }))
    const client = createApiClient(userId)
    const result = await client.post(post.saveCourse, { id, name: '  Course  ' }, { edit })
    if (!result.ok) throw result.error
    expectTypeOf(result.data.saved).toEqualTypeOf<true>()
    expectTypeOf(result.data.revision).toEqualTypeOf<string | undefined>()
    expect(result.data.revision).toBe('43')
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(origin + '/api/admin/courses')
    expect(init).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ id, name: 'Course' }),
      mode: 'cors',
      redirect: 'error',
    })
    const headers = new Headers(init?.headers)
    expect(headers.get('X-Edit-Id')).toBe(edit.id)
    expect(headers.get('X-Edit-Time')).toBe(edit.time)
    expect(headers.get('X-Edit-Base')).toBe('42')
    expect(headers.get('X-User-Id')).toBe(userId)
  })

  it('keeps projected student attendance separate from staff-only data', async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        student: { studentId: id, name: 'Student', group: 'Group' },
        attendance: [{ date: '2026-12-30', status: 'present', notes: ['private'] }],
        flags: ['private'],
        events: [{}],
      }),
    )
    const result = await createApiClient(userId).get(get.studentAttendance, {})
    if (!result.ok) throw result.error
    expect(result.data).toEqual({
      student: { studentId: id, name: 'Student', group: 'Group' },
      attendance: [{ date: '2026-12-30', status: 'present' }],
    })
  })

  it('projects each child in a guardian attendance response without staff data', async () => {
    const children = [id, '22222222-2222-4222-8222-222222222222'].map((studentId) => ({
      student: { studentId, name: 'Student', group: 'Group' },
      attendance: [{ date: '2026-12-30', status: 'present' }],
    }))
    fetchMock.mockResolvedValue(
      Response.json({
        children: children.map((child) => ({
          ...child,
          flags: ['private'],
          events: [{}],
          attendance: child.attendance.map((mark) => ({ ...mark, notes: ['private'] })),
        })),
      }),
    )
    const result = await apiGet(get.studentAttendance, { userId })
    if (!result.ok) throw result.error
    expect(result.data).toEqual({ children })
  })

  it('requires confirmed distinct siblings and a revision for revocation', async () => {
    const phone = '+12025550123'
    const invite = {
      action: 'invite',
      phone,
      revision: null,
      confirmed: true,
      studentIds: [id, id],
    } as const
    expect(post.family.body.safeParse(invite).success).toBe(false)
    const siblings = { ...invite, studentIds: [id, '22222222-2222-4222-8222-222222222222'] }
    expect(post.family.body.safeParse({ ...siblings, confirmed: false }).success).toBe(false)
    expect(post.family.body.safeParse(siblings).success).toBe(true)
    expect(post.family.body.safeParse({ action: 'revoke', phone }).success).toBe(false)
    expect(post.family.body.safeParse({ action: 'revoke', phone, revision: id }).success).toBe(true)
    const review = { revision: null, candidates: [id], linked: [] }
    fetchMock.mockResolvedValue(Response.json(review))
    const result = await apiPost(post.family, { action: 'review', phone }, { userId })
    expect(result).toMatchObject({ ok: true, data: review })
  })

  it('fails before fetch for invalid bodies, queries and dynamic path segments', async () => {
    for (const result of [
      await apiPost(post.saveCourse, { id, name: '   ' }, { userId }),
      await apiGet(get.coursePoints, { userId, query: { courseId: 'bad' } }),
      await apiPost(post.endQrSession, {}, { userId, id: '../other' }),
    ])
      expect(result).toMatchObject({
        ok: false,
        error: { code: 'invalid_request', retryable: false },
      })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('returns an observed write when abort races with fetch and omits synthetic edit headers', async () => {
    const controller = new AbortController()
    fetchMock.mockImplementation(async () => {
      controller.abort()
      return Response.json({ ended: true })
    })
    const result = await apiPost(post.endQrSession, {}, { userId, id, signal: controller.signal })
    expect(result).toMatchObject({ ok: true, data: { ended: true } })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(origin + '/api/attendance/qr/sessions/' + id + '/end')
    expect(init?.signal?.aborted).toBe(true)
    const headers = new Headers(init?.headers)
    expect(headers.has('X-Edit-Id')).toBe(false)
    expect(headers.has('X-Edit-Time')).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('retains cancellation of reads and distinguishes disconnects', async () => {
    const controller = new AbortController()
    fetchMock
      .mockImplementationOnce(async () => {
        controller.abort()
        return Response.json({ groups: [] })
      })
      .mockRejectedValueOnce(new TypeError('offline'))
    expect(await apiGet(get.groups, { userId, signal: controller.signal })).toMatchObject({
      ok: false,
      error: { code: 'aborted', retryable: false },
    })
    expect(await apiGet(get.groups, { userId })).toMatchObject({
      ok: false,
      error: { code: 'network_error', retryable: true },
    })
  })

  it.each([new Response('not json'), Response.json({ saved: 'yes' })])(
    'rejects invalid successful responses',
    async (response) => {
      fetchMock.mockResolvedValue(response)
      const result = await apiPost(post.courseStatus, { id, open: true }, { userId })
      expect(result).toMatchObject({
        ok: false,
        error: { code: 'invalid_response', status: 200, retryable: false },
      })
    },
  )

  it.each([
    [409, false],
    [403, false],
    [429, true],
    [503, true],
  ] as const)('maps HTTP %i with its JSON payload', async (status, retryable) => {
    const payload = { error: 'server_code', detail: 'synthetic detail' }
    fetchMock.mockResolvedValue(Response.json(payload, { status }))
    const result = await apiGet(get.me, { userId })
    if (result.ok) throw new Error('Expected HTTP failure')
    expect(result.error).toBeInstanceOf(ApiError)
    expect(result.error).toMatchObject({ status, code: 'server_code', retryable, payload })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('preserves the status on non-JSON HTTP failures', async () => {
    fetchMock.mockResolvedValue(new Response('unavailable', { status: 502 }))
    expect(await apiGet(get.admin, { userId })).toMatchObject({
      ok: false,
      error: { status: 502, code: 'http_502', retryable: true },
    })
  })
})

// Compiled by tsconfig.node.json, never executed by Vitest.
function typeChecks() {
  expectTypeOf<ApiEndpoint['method']>().toEqualTypeOf<'GET' | 'POST'>()
  // @ts-expect-error course status requires a boolean
  void apiPost(post.courseStatus, { id, open: 'yes' }, { userId })
  // @ts-expect-error a sync operation is not an event batch
  void apiPost(post.events, { accountId: userId, records: [] }, { userId })
  // @ts-expect-error GET cannot send a mutation
  void apiGet(post.saveTeacher, { userId })
  // @ts-expect-error query parameters are required for this report
  void apiGet(get.coursePoints, { userId })
  // @ts-expect-error path parameters are required for a QR session
  void apiPost(post.endQrSession, {}, { userId })
  // @ts-expect-error callers cannot override the method
  void apiGet(get.me, { userId, method: 'DELETE' })
  // @ts-expect-error PATCH cannot be represented by an endpoint
  const unsupported: ApiEndpoint = { ...post.saveCourse, method: 'PATCH' }
  // @ts-expect-error PUT cannot be represented by an endpoint
  const invalid: ApiEndpoint = { ...post.saveCourse, method: 'PUT' }
  return [unsupported, invalid]
}
void typeChecks
