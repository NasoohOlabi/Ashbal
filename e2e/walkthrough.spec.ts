import { expect, test, type Page } from '@playwright/test'
import { tours } from '../src/walkthrough/catalog'
import { offlineCheckpoint, reconnect } from './offlineCheckpoint'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

async function studentHome(page: Page, studentId: string) {
  const course = {
    id: courseId,
    name: 'Synthetic course',
    open: true,
    globalDefault: true,
    pointsEnabled: true,
    enrolled: true,
  }
  const account = {
    role: 'student',
    id: studentId,
    name: 'Synthetic Student',
    canRead: true,
    canWrite: false,
    expiresAt: null,
  }
  await page.route('**/api/me', (route) => route.fulfill({ json: { account } }))
  await page.route('**/api/student/attendance', (route) =>
    route.fulfill({
      json: {
        courses: [course],
        student: { studentId, name: account.name, group: 'Legacy', groupName: 'Synthetic Group' },
        attendance: [],
      },
    }),
  )
  const assignment = {
    id: crypto.randomUUID(),
    courseId,
    courseName: course.name,
    pointsEnabled: true,
    label: { en: 'Practice', ar: 'تدريب' },
    due: false,
  }
  const assignments: (typeof assignment)[] = []
  await page.route('**/api/homework/mine?*', (route) =>
    route.fulfill({
      json: {
        today: '2026-11-14',
        from: '2026-11-14',
        through: '2026-11-14',
        student: studentId,
        assignments,
      },
    }),
  )
  await page.route('**/api/points/records?*', (route) =>
    route.fulfill({
      json: {
        records: [],
        nextBefore: null,
        summary: { pages: 0, assessments: 0, manual: 0, suggestedPage: 582 },
      },
    }),
  )
  return { course, assign: () => assignments.push(assignment) }
}

for (const role of ['student', 'teacher'] as const) {
  for (const language of ['en', 'ar'] as const) {
    test(
      `${role} quick tour in ${language}`,
      { tag: ['@landscape', '@offline'] },
      async ({ page }, info) => {
        const ar = language === 'ar'
        const size = info.project.name
        if (size === 'mobile') await page.setViewportSize({ width: 320, height: 700 })
        if (size === 'chromium') await page.setViewportSize({ width: 1280, height: 800 })
        await page.addInitScript((lang) => {
          localStorage.setItem('halaqa-language-preference', lang)
          localStorage.setItem('halaqa-theme', lang === 'ar' ? 'dark' : 'light')
        }, language)
        const { students, courses } = await mockSyntheticNotebook(page, { role: 'teacher' })
        const student =
          role === 'student' ? await studentHome(page, students[0].studentId) : undefined
        await page.goto('/?page=app&course=' + courseId)
        const start = page.getByRole('button', {
          name: ar ? 'جولة سريعة' : 'Quick tour',
          exact: true,
        })
        const skip = page.getByRole('button', { name: ar ? 'تخطّي الجولة' : 'Skip tour' })
        const dialog = page.getByRole('dialog')
        const next = dialog.getByRole('button', { name: ar ? 'التالي' : 'Next' })
        const nav = page.locator('.workspace-rail nav')
        const homework = nav.locator('[data-tour=homework]')
        await expect(start).toBeVisible()
        if (student) {
          await expect(page.locator('.student-homework-empty')).toBeVisible()
          await expect(homework).toBeDisabled()
          await expect(page.locator('.student-score')).toBeVisible()
        } else {
          const scope = await page.locator('.student-scope').boundingBox()
          expect((await start.boundingBox())?.y).toBe(scope?.y)
        }
        const offline = await offlineCheckpoint(page, student ? 'signed-in' : 'staff')
        await page.evaluate(() => document.fonts.ready)
        async function capture(stage: string) {
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          ).toBe(true)
          await info.attach(`${role}-${language}-${stage}`, {
            body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
            contentType: 'image/png',
          })
        }
        await capture('home')
        const home = page.url()
        const catalog = Object.keys(tours[role])
        // Offline profile editing also depends on the device's cached profile.
        const enabled = nav.locator('[data-tour]:visible:not(:disabled)')
        await start.click()
        await expect(dialog.getByRole('progressbar')).toHaveAttribute(
          'max',
          String(await enabled.count()),
        )
        await next.click()
        await dialog.getByRole('button', { name: ar ? 'رجوع' : 'Back' }).click()
        await expect(dialog.getByRole('progressbar')).toHaveAttribute('value', '1')
        await skip.click()
        await expect(dialog).toBeHidden()
        await expect(skip).toHaveCount(0)
        if (offline) await reconnect(page)
        student?.assign()
        await page.reload()
        await expect(start).toHaveText('')
        await expect(skip).toHaveCount(0)
        if (student) await expect(homework).toBeEnabled()
        await start.focus()
        await page.keyboard.press('Enter')
        for (const [i, id] of catalog.entries()) {
          const target = nav.locator(`[data-tour="${id}"]`)
          const label = (await target.getAttribute('aria-label')) || (await target.innerText())
          await expect(dialog.getByRole('heading')).toHaveText(label)
          await expect(dialog.getByRole('progressbar')).toHaveAttribute('value', String(i + 1))
          await expect(dialog).toBeInViewport({ ratio: 1 })
          await expect(target).toBeInViewport({ ratio: 1 })
          expect(
            await dialog.evaluate(
              (el) =>
                el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1,
            ),
          ).toBe(true)
          const ring = await page.locator('.tour-spotlight').boundingBox()
          expect(ring).toEqual(await target.boundingBox())
          const box = await dialog.boundingBox()
          if (!box || !ring) throw new Error('Tour must show the highlighted destination')
          expect(
            box.x + box.width <= ring.x ||
              box.x >= ring.x + ring.width ||
              box.y + box.height <= ring.y ||
              box.y >= ring.y + ring.height,
          ).toBe(true)
          if (i === 0 || i === 1 || id === 'messages' || i === catalog.length - 1) await capture(id)
          if (i === catalog.length - 1)
            await dialog.getByRole('button', { name: ar ? 'إنهاء' : 'Finish' }).click()
          else await next.click()
        }
        await expect(dialog).toBeHidden()
        await expect(page).toHaveURL(home)
        await capture('replay')
        if (student) {
          const greeting = await page.locator('.student-greeting').boundingBox()
          const replay = await start.boundingBox()
          if (!greeting || !replay) throw new Error('Missing welcome header')
          expect(replay.y).toBeLessThan(greeting.y + greeting.height)
          student.course.pointsEnabled = false
        } else courses[0].pointsEnabled = false
        await page.reload()
        await expect(start).toHaveText('')
        await expect(nav.locator('[data-tour=points]')).toHaveCount(0)
        await start.click()
        await expect(dialog.getByRole('progressbar')).toHaveAttribute(
          'max',
          String(catalog.length - (student ? 2 : 1)),
        )
        await page.keyboard.press('Escape')
        await expect(start).toBeFocused()
      },
    )
  }
}
