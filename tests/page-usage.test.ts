import { afterEach, expect, test, vi } from 'vitest-runner'
import { pageUsage } from '../src/pageUsage'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
test('caps idle time, skips untouched entries and learns only from saved edits', () => {
  vi.useFakeTimers()
  const send = vi.fn().mockResolvedValue({})
  vi.stubGlobal('fetch', send)
  const usage = pageUsage('active-staff')
  const end = {
    id: 'points-to',
    value: 'private',
    closest: () => null,
    select: vi.fn(),
  } as unknown as HTMLInputElement
  usage.finish()
  expect(send).not.toHaveBeenCalled()
  for (const saved of [false, true, true, true]) {
    usage.tap(end)
    usage.selectEnd(end)
    usage.tap(end)
    usage.key(end.id, 'Backspace')
    vi.advanceTimersByTime(60000)
    usage.finish(saved)
  }
  expect(end.select).not.toHaveBeenCalled()
  usage.tap(end)
  usage.selectEnd(end)
  expect(end.select).toHaveBeenCalledOnce()
  expect(send).toHaveBeenCalledWith(
    '/api/points/usage',
    expect.objectContaining({
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', 'X-User-Id': 'active-staff' },
    }),
  )
  expect(JSON.parse(send.mock.calls[0][1].body)).toEqual({
    student: 0,
    teacher: 0,
    from: 0,
    to: 2,
    save: 0,
    other: 0,
    repeats: 1,
    deletes: 1,
    errors: 0,
    seconds: 15,
    selected: 0,
    saved: 0,
  })
})

test('discards offline counters without carrying them into the next saved entry', () => {
  const send = vi.fn().mockResolvedValue({})
  vi.stubGlobal('fetch', send)
  vi.stubGlobal('navigator', { onLine: false })
  const usage = pageUsage('active-staff')
  usage.error()
  usage.finish(true)
  expect(send).not.toHaveBeenCalled()
  vi.stubGlobal('navigator', { onLine: true })
  usage.input()
  usage.finish(true)
  expect(send).toHaveBeenCalledOnce()
  expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({ errors: 0, saved: 1 })
})
