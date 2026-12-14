import { expect, test } from 'vitest-runner'
import { sanitizedSearch, viewLinkFrom } from '../src/queryState'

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
