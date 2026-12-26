import { afterEach, expect, test, vi } from 'vitest-runner'
import { pendingBatches, storeBatch } from '../src/qrPrintBatch'

afterEach(() => {
  vi.unstubAllGlobals()
})

const cards = [{ studentId: crypto.randomUUID(), revision: '2', copies: 2 }]

test('pending print reminders are independent per account and download', () => {
  const values: Record<string, string> = {}
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values[key] ?? null,
    setItem(key: string, value: string) {
      values[key] = value
      Object.defineProperty(this, key, { enumerable: true, configurable: true })
    },
    removeItem(key: string) {
      delete values[key]
      Reflect.deleteProperty(this, key)
    },
  })
  const first = { created: 1, cards }
  const exported = cards.map((card) => ({ ...card, name: 'Synthetic', qr: 'private' }))
  const last = { created: 3, cards }
  storeBatch('admin', { created: 1, cards: exported })
  expect(JSON.parse(values['ashbal:qr-print:admin:1'])).toEqual(first)
  storeBatch('admin', { created: 2, cards })
  storeBatch('admin', last)
  storeBatch('admin:other', first)
  values['ashbal:qr-print:admin:2'] = '{'
  expect(pendingBatches('admin')).toEqual([last, first])
  storeBatch('admin', first, true)
  expect(pendingBatches('admin')).toEqual([last])
  expect(pendingBatches('admin:other')).toEqual([first])
})

test('blocked browser storage leaves the in-memory print flow available', () => {
  vi.stubGlobal('localStorage', undefined)
  expect(pendingBatches('admin')).toEqual([])
  expect(storeBatch('admin', { created: 1, cards })).toBe(false)
})
