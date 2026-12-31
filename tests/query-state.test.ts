import { expect, test, vi } from 'vitest-runner'
import { queryHref, sanitizedSearch, viewLinkFrom } from '../src/queryState'

test('only homepage links keep valid Dawn poster periods', () => {
  for (const period of ['all', '2', '11']) {
    expect(sanitizedSearch(`?dawnPeriod=${period}`).get('dawnPeriod')).toBe(period)
  }
  for (const search of ['?page=app&dawnPeriod=2', '?dawnPeriod=0', '?dawnPeriod=2.5']) {
    expect(sanitizedSearch(search).has('dawnPeriod')).toBe(false)
  }
})

test('view URLs discard unknown parameters including bearer credentials', () => {
  expect(sanitizedSearch('?tab=attendance&token=secret&access=private').toString()).toBe(
    'tab=attendance',
  )
})

test('ambiguous accounts, private fragments and invalid table state cannot enter a shared link', () => {
  const url = new URL(
    'https://ashbal.example/notebook/?page=app&view=settings&account=a&account=b&tables=invalid#token%3Dprivate',
  )
  expect(viewLinkFrom(url)).toBe('https://ashbal.example/notebook/?page=app&view=settings')
  url.hash = '#الطلاب'
  expect(viewLinkFrom(url)).toContain(url.hash)
})

test('legacy Arabic table filters survive canonical sharing and a second read', () => {
  const legacy = { courses: { sorting: [], filters: [{ id: 'name', value: 'حلقة' }] } }
  const raw = new URLSearchParams({ view: 'courses', tables: JSON.stringify(legacy) })
  const first = sanitizedSearch(raw.toString())
  const encoded = first.get('tables') ?? ''
  expect(encoded).toMatch(/^[a-zA-Z0-9_-]+$/)
  expect(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))).toEqual(legacy)
  expect(sanitizedSearch(first.toString()).toString()).toBe(first.toString())
})

test('destination links clear old cursors and unrelated filters but keep the deployed path', () => {
  const location = new URL(
    'https://ashbal.example/notebook/?page=app&view=courses&course=old&before=11&historyEnd=2&rosterGroup=old&qrScope=all',
  )
  vi.stubGlobal('window', { location })
  try {
    expect(queryHref({ course: 'new', token: 'private' })).toBe(
      '/notebook/?page=app&view=courses&course=new',
    )
  } finally {
    vi.unstubAllGlobals()
  }
})

test('legacy Notes bookmarks open attendance with the same date and course', () => {
  const course = '40000000-0000-4000-8000-000000000001'
  const search = sanitizedSearch(`?page=app&tab=notes&date=2026-11-18&course=${course}&tag=review`)
  expect(search.toString()).toBe(`page=app&tab=attendance&date=2026-11-18&course=${course}`)
})

test('shared view links keep the open screen and drop secrets', () => {
  const course = '40000000-0000-4000-8000-000000000001'
  const link = viewLinkFrom(
    new URL(
      `https://ashbal.example/notebook/?page=app&view=notebook&tab=attendance&course=${course}&token=secret#how-it-works`,
    ),
  )
  expect(link).toBe(
    `https://ashbal.example/notebook/?page=app&view=notebook&tab=attendance&course=${course}#how-it-works`,
  )
  expect(viewLinkFrom(new URL('https://ashbal.example/?page=home#access=secret'))).toBe(
    'https://ashbal.example/?page=home',
  )
})

test('account destinations survive URL sanitization', () => {
  expect(
    sanitizedSearch('?page=app&view=settings&account=auth%2Fsubject&token=secret').toString(),
  ).toBe('page=app&view=settings&account=auth%2Fsubject')
})

test('settings search survives a shared directory link and stays out of other views', () => {
  const search = '?page=app&view=settings&settingsSection=hub&settingsSearch=groups'
  expect(sanitizedSearch(search).get('settingsSearch')).toBe('groups')
  expect(sanitizedSearch(search.replace('hub', 'students')).has('settingsSearch')).toBe(false)
  expect(
    sanitizedSearch(search.replace('view=settings', 'view=courses')).has('settingsSearch'),
  ).toBe(false)
})
