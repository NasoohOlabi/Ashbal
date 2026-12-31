import { expect, test } from 'vitest-runner'
import { unowned } from '../scripts/check-delivery.mjs'

test('flag an open PR once, unless a watch or another active thread owns it', () => {
  const pr = { url: 'https://example.org/pull/42', state: 'open', watching: false }
  const done = { status: 'completed', pullRequests: [pr] }
  expect(unowned([done, done])).toEqual([pr.url])
  expect(unowned([done, { ...done, status: 'running' }])).toEqual([])
  expect(unowned([done, { ...done, pullRequests: [{ ...pr, watching: true }] }])).toEqual([])
  expect(unowned([{ ...done, pullRequests: [{ ...pr, state: 'merged' }] }])).toEqual([])
  expect(unowned([{ ...done, movedTo: {} }])).toEqual([])
})
