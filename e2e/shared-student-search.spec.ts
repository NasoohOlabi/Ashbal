import { createHash } from 'node:crypto'
import { devices, expect, test, type Page, type Request } from '@playwright/test'
import { z } from 'zod'
import { normalizeSearchText } from '../shared/studentSearch'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const rosterUrl = `/?page=app&tab=roster&course=${courseId}`
const voteBody = z.strictObject({
  votes: z.tuple([
    z.strictObject({
      queryHash: z.string().regex(/^[0-9a-f]{64}$/),
      studentId: z.uuid(),
      observedAt: z.number().int().positive(),
    }),
  ]),
})

function isSearchRequest(request: Request, method: 'GET' | 'POST') {
  return new URL(request.url()).pathname === '/api/student-search' && request.method() === method
}

async function prepareOfflineReload(page: Page) {
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.reload()
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    .toBe(true)
  await expect
    .poll(() => page.evaluate(() => Boolean(localStorage.getItem('halaqa-offline-access'))))
    .toBe(true)
}

test(
  'a queued offline search choice reaches a different account in a fresh browser context',
  { tag: '@offline' },
  async ({ baseURL, browser, context, page }, testInfo) => {
    const mobile = testInfo.project.name === 'mobile'
    const label = (english: string, arabic: string) => (mobile ? arabic : english)
    const language = mobile ? 'ar' : 'en'
    const names = [
      label('Sample Student', 'طالب تجريبي'),
      label('Mira Abel', 'ميرا أمل'),
      label('Mira Bell', 'ميرا بدر'),
    ]
    const [, exactName, selectedName] = names
    const term = label('Mira', 'ميرا')
    const queryHash = createHash('sha256').update(normalizeSearchText(term)).digest('hex')
    const trainerId = '10000000-0000-4000-8000-000000000011'
    const readerId = '10000000-0000-4000-8000-000000000012'
    const phone = '963911234567'
    const sharedRoster = await mockSyntheticNotebook(page, { names, phone, userId: trainerId })
    const [unrelated, exact, selected] = sharedRoster.students

    async function preparePage(target: Page) {
      if (mobile) await target.setViewportSize({ width: 320, height: 720 })
      await target.addInitScript(
        (value) => localStorage.setItem('halaqa-language-preference', value),
        language,
      )
      return {
        rows: target
          .getByRole('region', { name: label('Student list', 'قائمة الطلاب') })
          .locator('tbody tr[data-student-id]'),
        search: target.getByRole('searchbox', { name: label('Find a student', 'ابحث عن طالب') }),
      }
    }

    let connected = true
    let offlineWrites = 0
    const submitted: z.infer<typeof voteBody>[] = []
    let hints: { queryHash: string; studentId: string; weight: number }[] = []
    await page.route('**/api/**', async (route) => {
      const request = route.request()
      const isVote = isSearchRequest(request, 'POST')
      if (!connected) {
        if (isVote) offlineWrites += 1
        return route.abort('internetdisconnected')
      }
      if (isSearchRequest(request, 'GET')) {
        expect(request.headers()['x-user-id']).toBe(trainerId)
        expect(new URL(request.url()).search).toBe('')
        return route.fulfill({ json: { hints } })
      }
      if (!isVote) return route.fallback()

      expect(request.headers()['x-user-id']).toBe(trainerId)
      expect(new URL(request.url()).search).toBe('')
      const body = voteBody.parse(request.postDataJSON())
      submitted.push(body)
      hints = body.votes.map((vote) => ({
        queryHash: vote.queryHash,
        studentId: vote.studentId,
        weight: 1,
      }))
      // The server received the vote, but the browser lost the response.
      if (submitted.length === 1) return route.abort('connectionreset')
      return route.fulfill({ json: { accepted: true } })
    })

    const { rows, search } = await preparePage(page)
    const initialHints = page.waitForResponse((response) =>
      isSearchRequest(response.request(), 'GET'),
    )
    await page.goto(rosterUrl)
    await initialHints
    await expect(rows).toHaveCount(3)
    const defaultOrder = await rows.evaluateAll((items) =>
      items.map((item) => item.getAttribute('data-student-id')),
    )
    await prepareOfflineReload(page)

    const offline = page.getByText(label('Offline', 'غير متصل'), { exact: true })
    connected = false
    await context.setOffline(true)
    await expect(offline).toBeVisible()
    await search.fill(term)
    await expect(rows).toHaveCount(2)
    await expect(rows.first()).toHaveAttribute('data-student-id', exact.studentId)
    await expect(rows.nth(1)).toHaveAttribute('data-student-id', selected.studentId)
    const openStudent = label('Open student', 'فتح الطالب')
    const beforeSelection = Date.now()
    await rows
      .nth(1)
      .getByRole('button', {
        name: mobile ? `${openStudent}: ${selectedName}` : openStudent,
        exact: true,
      })
      .click()
    await expect(page.locator('.student-detail-name')).toHaveText(selectedName)
    const afterSelection = Date.now()
    await page
      .getByRole('button', { name: label('Back to students', 'العودة إلى الطلاب'), exact: true })
      .filter({ visible: true })
      .click()
    await search.fill('')
    await search.fill(term)
    await expect(rows.first()).toHaveAttribute('data-student-id', selected.studentId)
    await page.reload()
    await expect(offline).toBeVisible()
    await expect(search).toHaveValue(term)
    await expect(rows.first()).toHaveAttribute('data-student-id', selected.studentId)
    expect(submitted).toHaveLength(0)
    expect(offlineWrites).toBe(0)

    const lostResponse = page.waitForEvent('requestfailed', {
      predicate: (request) => isSearchRequest(request, 'POST'),
    })
    connected = true
    await context.setOffline(false)
    await lostResponse
    expect(submitted).toHaveLength(1)
    const [vote] = submitted[0].votes
    expect(vote).toMatchObject({ queryHash, studentId: selected.studentId })
    expect(vote.observedAt).toBeGreaterThanOrEqual(beforeSelection)
    expect(vote.observedAt).toBeLessThanOrEqual(afterSelection)

    connected = false
    await context.setOffline(true)
    await expect(offline).toBeVisible()
    const retried = page.waitForResponse((response) => isSearchRequest(response.request(), 'POST'))
    connected = true
    await context.setOffline(false)
    expect((await retried).ok()).toBe(true)
    expect(submitted).toEqual([submitted[0], submitted[0]])

    const fresh = await browser.newContext({
      ...devices[mobile ? 'iPhone 13' : 'Desktop Chrome'],
      ...(baseURL ? { baseURL } : {}),
      storageState: { cookies: [], origins: [] },
    })
    try {
      expect(await fresh.storageState()).toEqual({ cookies: [], origins: [] })
      const reader = await fresh.newPage()
      const { rows: readerRows, search: readerSearch } = await preparePage(reader)
      await mockSyntheticNotebook(reader, { sharedRoster, userId: readerId })
      let readerConnected = true
      await reader.route('**/api/**', (route) => {
        if (!readerConnected) return route.abort('internetdisconnected')
        const request = route.request()
        if (new URL(request.url()).pathname !== '/api/student-search') return route.fallback()
        expect(request.method()).toBe('GET')
        expect(request.headers()['x-user-id']).toBe(readerId)
        return route.fulfill({ json: { hints } })
      })
      const sharedHints = reader.waitForResponse((response) =>
        isSearchRequest(response.request(), 'GET'),
      )
      await reader.goto(rosterUrl)
      expect(await (await sharedHints).json()).toEqual({
        hints: [{ queryHash, studentId: selected.studentId, weight: 1 }],
      })
      await expect(readerRows).toHaveCount(3)

      await readerSearch.fill(label('MIRA', 'مِيرا'))
      await expect(readerRows).toHaveCount(2)
      await expect(readerRows.first()).toHaveAttribute('data-student-id', selected.studentId)
      await readerSearch.fill(exactName)
      await expect(readerRows.first()).toHaveAttribute('data-student-id', exact.studentId)
      await readerSearch.fill(phone)
      await expect(readerRows).toHaveCount(1)
      await expect(readerRows.first()).toHaveAttribute('data-student-id', unrelated.studentId)
      await readerSearch.fill('')
      await expect(readerRows).toHaveCount(3)
      expect(
        await readerRows.evaluateAll((items) =>
          items.map((item) => item.getAttribute('data-student-id')),
        ),
      ).toEqual(defaultOrder)

      await prepareOfflineReload(reader)
      readerConnected = false
      await fresh.setOffline(true)
      const readerOffline = reader.getByText(label('Offline', 'غير متصل'), { exact: true })
      await expect(readerOffline).toBeVisible()
      await readerSearch.fill(term)
      await expect(readerRows.first()).toHaveAttribute('data-student-id', selected.studentId)
      await reader.reload()
      await expect(readerOffline).toBeVisible()
      await expect(readerSearch).toHaveValue(term)
      await expect(readerRows.first()).toHaveAttribute('data-student-id', selected.studentId)
    } finally {
      await fresh.close()
    }
  },
)
