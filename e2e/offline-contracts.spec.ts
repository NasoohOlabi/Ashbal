import { expandMembership } from './courseGroupJourney'
import { expect, test } from '@playwright/test'
import { disconnect, expectQueued, reconnect } from './offlineCheckpoint'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const app = '/?page=app'
const session = `${app}&tab=attendance&course=${courseId}`

test.describe('Connection boundaries', { tag: '@offline' }, () => {
  test('an unprepared device keeps private pages locked and can retry when reconnected', async ({
    page,
  }) => {
    await page.route('**/api/auth/**', (route) => route.fulfill({ json: null }))
    await page.route('**/api/device-accounts', (route) => route.fulfill({ json: { accounts: [] } }))
    await page.goto('/')
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    await disconnect(page, 'public')
    await page.goto(app)
    await expect(page.getByRole('alert')).toContainText('Could not check your session')
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Open offline notebook' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Try again', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('Could not check your session')
    await reconnect(page)
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled()
    await expect(page.getByLabel('Password', { exact: true })).toBeVisible()
  })

  test('a guest reopening offline can sign in once the connection returns without an online event', async ({
    page,
  }) => {
    await page.route('**/api/auth/**', (route) => route.fulfill({ json: null }))
    await page.goto(app)
    const signIn = page.getByRole('button', { name: 'Sign in', exact: true })
    await expect(signIn).toBeEnabled()
    await disconnect(page, 'public')
    await page.addInitScript(() => {
      window.addEventListener('online', (event) => event.stopImmediatePropagation(), true)
    })
    await page.reload()
    await expect(page.getByRole('alert')).toContainText('Could not check your session')
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(0)
    await reconnect(page)
    await expect(signIn).toBeEnabled()
    await expect(page.getByLabel('Password', { exact: true })).toBeVisible()
  })

  test('offline sign-out hides private records before the server confirms', async ({ page }) => {
    await mockSyntheticNotebook(page, { role: 'teacher' })
    await page.goto(session)
    const records = page.getByRole('region', { name: 'Attendance list' })
    await expect(records).toBeVisible()
    await disconnect(page)
    await expect(page.getByRole('status').filter({ hasText: /^Offline/ })).toBeVisible()
    await page.getByRole('button', { name: 'Profile', exact: true }).click()
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(records).toHaveCount(0)
    await expect(page.getByRole('alert')).toContainText('Could not confirm sign-out')
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('halaqa-offline-access')))
      .toBeNull()
    await reconnect(page)
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    await expect(records).toHaveCount(0)
  })

  test('identity and account provisioning controls require a live session', async ({ page }) => {
    await mockSyntheticNotebook(page)
    await page.goto(app)
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible()
    await disconnect(page)
    await page.getByRole('button', { name: 'Profile', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Profile settings' })).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Switch', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Sign in to another account' })).toHaveCount(0)
    await page.goto(`${app}&view=settings&settingsSection=teachers`)
    const accounts = page.getByRole('button', { name: 'Create accounts', exact: true })
    await expect(accounts).toBeDisabled()
    await page.goto(`${app}&view=settings&settingsSection=qr-cards`)
    await expect(
      page.getByRole('status').filter({ hasText: /save administration changes/ }),
    ).toBeVisible()
    await expect(page.getByRole('button', { name: 'Download PDF' })).toHaveCount(0)
  })

  test('course administration can read the cached list and protects server-side writes', async ({
    page,
  }) => {
    const { enrollments, students, teacher } = await mockSyntheticNotebook(page, {
      courses: [{ id: courseId, name: 'Synthetic course', open: true, pointsEnabled: false }],
    })
    enrollments[1].teacherId = teacher.id
    enrollments[1].teacherName = teacher.name
    enrollments[1].groupId = crypto.randomUUID()
    enrollments[1].groupName = 'Cached course group'
    await page.route('**/api/admin', (route) =>
      route.fulfill({
        json: {
          accounts: [],
          teachers: [{ teacherId: teacher.id, name: teacher.name, active: true }],
          students: students.map((student) => ({
            ...student,
            firstName: student.name,
            lastName: '',
            teacherId: teacher.id,
          })),
        },
      }),
    )
    await page.route('**/api/groups?*', (route) =>
      route.fulfill({
        json: {
          groups: [
            {
              id: enrollments[1].groupId,
              name: 'Cached course group',
              studentIds: [students[1].studentId],
              courseId,
              teacherId: teacher.id,
              teacherName: teacher.name,
              courseName: 'Synthetic course',
            },
          ],
        },
      }),
    )
    const members = `${app}&view=courses&courseView=students&course=${courseId}`
    const whatsapp = page.getByRole('button', { name: 'WhatsApp', exact: true })
    const enrolled = page.getByRole('switch', { name: 'Enrolled: Omar' })
    await page.goto(members)
    await expect(enrolled).toBeEnabled()
    await expect(whatsapp).toBeVisible()
    const group = page.getByLabel('Course group: Omar', { exact: true })
    await expect(group).toHaveValue(enrollments[1].groupId!)
    await disconnect(page)
    await page.goto(`${app}&view=courses`)
    const course = page.getByRole('row').filter({ hasText: 'Synthetic course' })
    await expect(course).toBeVisible()
    const close = course.getByRole('button', { name: 'Close course', exact: true })
    if (!(await close.isVisible()))
      await course.getByRole('button', { name: 'Actions for Synthetic course' }).click()
    await expect(close).toBeEnabled()
    await expect(page.getByLabel('Global default', { exact: true })).toBeDisabled()
    await page.goto(`${app}&view=courses&courseView=create`)
    await page.getByLabel('Course name').fill('Offline course')
    await page.getByRole('button', { name: 'Save course' }).click()
    await expect(page.getByRole('link', { name: 'Offline course', exact: true })).toBeVisible()
    await page.reload()
    await expect(page.getByRole('link', { name: 'Offline course', exact: true })).toBeVisible()
    await page.goto(`${app}&view=courses&courseView=edit&course=${courseId}`)
    await expect(page.getByRole('switch', { name: 'Show points' })).not.toBeChecked()
    await page.getByLabel('Course name').fill('Edited offline')
    await page.getByRole('button', { name: 'Save course' }).click()
    await expect(page.getByRole('link', { name: 'Edited offline', exact: true })).toBeVisible()
    await page.goto(`${app}&view=points&course=${courseId}`)
    await expect(page.getByRole('region', { name: 'Attendance list' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Points', exact: true })).toHaveCount(0)
    await page.goto(members)
    await expect(enrolled).toBeChecked()
    await expect(whatsapp).toHaveCount(0)
    await expect(enrolled).toBeEnabled()
    await expect(group).toHaveValue(enrollments[1].groupId!)
    await expandMembership(page, 'Omar')
    const folder = page.getByLabel('Folder received: Omar', { exact: true })
    await folder.check()
    await expect(
      page.getByText('Saved on this device. Waiting to sync.', { exact: true }),
    ).toBeVisible()
    await page.reload()
    await expect(folder).toBeChecked()
    await page.getByRole('button', { name: 'Export Excel' }).click()
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Download Excel' }).click()
    expect((await download).suggestedFilename()).toMatch(/Edited offline.*\.xlsx$/)
    await page.goto(`${app}&view=courses&courseView=groups&course=${courseId}`)
    await expect(page.getByRole('button', { name: 'Cached course group' })).toBeVisible()
    await page.getByRole('link', { name: 'Course teacher assignments' }).click()
    await page.locator('summary').filter({ hasText: teacher.name }).click()
    await expect(page.getByText('Omar', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Move Omar to group' })).toBeEnabled()
    await page.goto(`${app}&view=changes`)
    await expect(page.getByText('No changes waiting to sync.')).toHaveCount(0)
    await expect(
      page.getByRole('region', { name: 'Workspace changes' }).locator('time'),
    ).toHaveCount(3)
  })

  test('QR attendance degrades to a cached session with manual marking', async ({ page }) => {
    const { events } = await mockSyntheticNotebook(page, { role: 'teacher' })
    await page.goto(session)
    const mark = page
      .getByLabel('Attendance for Omar')
      .getByRole('button', { name: 'present', exact: true })
    await expect(mark).toBeEnabled()
    await disconnect(page)
    await page.goto(`${session}&view=qr-scanner`)
    await expect(page.getByText('The QR scanner is unavailable.')).toBeVisible()
    await page.getByRole('button', { name: 'Session', exact: true }).click()
    await mark.click()
    await expectQueued(page, 1)
    expect(events).toHaveLength(2)
    await page.reload()
    await expect(mark).toHaveAttribute('aria-pressed', 'true')
    await reconnect(page)
    await page.reload()
    await expect.poll(() => events.length).toBe(3)
  })

  test('OAuth capability routes do not open from the cached public shell', async ({ page }) => {
    await page.goto('/')
    await expect(page.locator('.ashbal-home')).toBeVisible()
    await disconnect(page, 'public')
    // Chromium can commit the error page after rejecting goto. Keep that navigation in its own tab.
    const consent = await page.context().newPage()
    await expect(consent.goto('/mcp/consent')).rejects.toThrow(/ERR_INTERNET_DISCONNECTED/)
    await consent.close()
    await expect(page.locator('.ashbal-home')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
  })

  test('private messages and Telegram diagnostics show a connection requirement', async ({
    page,
  }) => {
    await mockSyntheticNotebook(page)
    await page.goto(session)
    await disconnect(page)
    for (const view of ['telegram', 'invitation-message']) {
      await page.goto(`${app}&view=${view}`)
      await expect(page.getByRole('status').filter({ hasText: /to open this page/ })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeEnabled()
      await expect(page.getByRole('button', { name: 'Copy message' })).toHaveCount(0)
    }
  })

  test('uncached points and memorization show a connection requirement beside cached attendance', async ({
    page,
  }) => {
    const secondCourse = crypto.randomUUID()
    const { students, teacher } = await mockSyntheticNotebook(page, {
      role: 'teacher',
      courses: [
        { id: courseId, name: 'Synthetic course', open: true },
        { id: secondCourse, name: 'Second course', open: true },
      ],
    })
    await page.route('**/api/points/records?*', (route) =>
      route.fulfill({
        json: {
          records: [
            {
              id: crypto.randomUUID(),
              studentId: students[0].studentId,
              studentName: students[0].name,
              teacherName: teacher.name,
              date: '2026-11-29',
              pageNumber: 23,
            },
          ],
          nextBefore: '20',
        },
      }),
    )
    await page.goto(session)
    await expect(page.getByRole('region', { name: 'Attendance list' })).toBeVisible()
    await page.getByRole('button', { name: 'Points', exact: true }).click()
    const knownRecord = page.getByRole('cell', { name: '23', exact: true })
    await expect(knownRecord).toBeVisible()
    await disconnect(page)
    const points = `${app}&view=points&course=${courseId}`
    const needsConnection = page.getByText(/Connect to .* to open this page/)
    await page.reload()
    await expect(knownRecord).toBeVisible()
    await expect(needsConnection).toBeVisible()
    await expect(page.getByRole('button', { name: 'Load more' })).toBeHidden()
    for (const query of [
      `${points}&pointsView=manual`,
      `${app}&view=points&course=${secondCourse}`,
      `${points}&studentScope=all`,
      `${points}&pointsAction=add`,
    ]) {
      await page.goto(query)
      await expect(needsConnection).toBeVisible()
      await expect(knownRecord).toHaveCount(0)
      await expect(page.getByRole('button', { name: /^(Save|Save pages)$/ })).toHaveCount(0)
    }
    for (const view of ['record-pages', 'memorization']) {
      await page.goto(`${app}&view=${view}&student=${students[0].studentId}`)
      await expect(page.getByRole('alert').filter({ hasText: /memorization/ })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Save pages' })).toHaveCount(0)
      await expect(knownRecord).toHaveCount(0)
    }
    await page.goto(session)
    await expect(page.getByRole('region', { name: 'Attendance list' })).toBeVisible()
  })

  test('an open homepage stays usable offline and a new visit needs a connection', async ({
    page,
  }) => {
    await page.goto('/')
    await disconnect(page, 'public')
    await expect(page.getByRole('heading', { name: 'Attendance journey' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    const visit = await page.context().newPage()
    try {
      await expect(visit.goto('/')).rejects.toThrow(/ERR_INTERNET_DISCONNECTED/)
    } finally {
      await visit.close()
    }
    await reconnect(page)
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Attendance journey' })).toBeVisible()
  })
})
