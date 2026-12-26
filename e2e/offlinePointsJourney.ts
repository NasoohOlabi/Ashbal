import { expect, type Locator, type Page, type TestInfo } from '@playwright/test'
import { disconnect, reconnect } from './offlineCheckpoint'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const date = '2026-11-29'
const bonus = 'Offline study bonus'
const assessment = 'Offline revision assessment'

export async function verifyOfflinePoints(page: Page, info: TestInfo, language: 'en' | 'ar') {
  const ar = language === 'ar'
  const t = (en: string, arabic: string) => (ar ? arabic : en)
  const activate = (item: Locator) => (info.project.use.hasTouch ? item.tap() : item.click())
  if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 844 })
  const { students, enrollments } = await mockSyntheticNotebook(page)
  const [student] = students
  const [enrollment] = enrollments
  const teacher = { id: crypto.randomUUID(), name: 'Synthetic instructor' }
  await page.addInitScript(
    (locale) => localStorage.setItem('halaqa-language-preference', locale),
    language,
  )
  await page.route('**/api/points/options', (route) =>
    route.fulfill({
      json: {
        students: [{ id: student.studentId, name: student.name, teacherId: teacher.id }],
        teachers: [teacher],
        enrollments: [{ ...enrollment, courseName: 'Synthetic course' }],
      },
    }),
  )
  await page.route('**/api/memorization?*', (route) => route.fulfill({ json: { pages: [] } }))

  const row = {
    studentId: student.studentId,
    studentName: student.name,
    teacherName: teacher.name,
    date,
  }
  const record = () => ({ ...row, id: crypto.randomUUID() })
  const records = {
    pages: [12, 11].map((pageNumber) => ({ ...record(), pageNumber })),
    manual: [{ ...record(), points: 3, reason: 'Earlier bonus' }],
    cst: [{ ...record(), sabr: 'Earlier assessment', mark: null }],
  }
  const older = { ...record(), pageNumber: 10 }
  const kinds = [
    {
      kind: 'pages',
      tab: t('Pages', 'الصفحات'),
      add: t('Add pages', 'إضافة صفحات'),
      cached: '11 → 12',
      saved: '5 → 6',
      path: '/api/memorization/record',
      payload: { teacherId: teacher.id, fromPage: 5, toPage: 6, memorizedOn: date },
    },
    {
      kind: 'manual',
      tab: t('Manual points', 'نقاط يدوية'),
      add: t('Add manual points', 'إضافة نقاط يدوية'),
      cached: 'Earlier bonus',
      saved: bonus,
      path: '/api/points/manual',
      payload: { teacherId: teacher.id, points: 7, reason: bonus, date },
    },
    {
      kind: 'cst',
      tab: t('Awqaf assessment', 'سبر أوقاف'),
      add: t('Add CST', 'إضافة سبر أوقاف'),
      cached: 'Earlier assessment',
      saved: assessment,
      path: '/api/points/cst',
      payload: { sabr: assessment, mark: '', date },
    },
  ] as const
  await page.route('**/api/points/records?*', (route) => {
    const query = new URL(route.request().url()).searchParams
    const entry = kinds.find(({ kind }) => kind === query.get('kind'))
    if (!entry || query.get('course') !== courseId) return route.fulfill({ status: 400 })
    return route.fulfill({
      json: query.has('before')
        ? { records: [older], nextBefore: null }
        : { records: records[entry.kind], nextBefore: entry.kind === 'pages' ? '20' : null },
    })
  })

  const writes: { path: string; body: unknown }[] = []
  for (const { path, kind } of kinds) {
    await page.route(`**${path}`, (route) => {
      writes.push({ path, body: route.request().postDataJSON() })
      if (kind === 'pages') {
        records.pages.unshift({ ...record(), pageNumber: 6 }, { ...record(), pageNumber: 5 })
      } else if (kind === 'manual') {
        records.manual.unshift({ ...record(), points: 7, reason: bonus })
      } else {
        records.cst.unshift({ ...record(), sabr: assessment, mark: null })
      }
      return route.fulfill({ json: { ok: true } })
    })
  }

  const text = (value: string) => page.getByText(value, { exact: true })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const tab = (name: string) => page.getByRole('tab', { name, exact: true })
  const learner = page.getByRole('combobox', { name: t('Student', 'الطالب'), exact: true })
  const back = button(t('Back to points records', 'العودة إلى سجلات النقاط'))
  const more = button(t('Load more', 'تحميل المزيد'))
  const save = button(t('Save', 'حفظ'))
  const pointStatusLabel = t('Pending point entries:', 'إدخالات النقاط المعلّقة:')
  const pending = page.getByRole('list', {
    name: t('Pending point entries', 'إدخالات النقاط المعلّقة'),
  })
  const queued = (count: number) =>
    page.getByRole('status').filter({
      hasText: `${pointStatusLabel} ${new Intl.NumberFormat(language).format(count)}`,
    })
  async function checkLayout(state: string) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (info.project.name === 'mobile-landscape') {
      await info.attach(`offline-points-${state}-${language}`, {
        body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
        contentType: 'image/png',
      })
    }
  }

  await page.goto(`/?page=app&tab=attendance&course=${courseId}`)
  await expect(page.locator('html')).toHaveAttribute('dir', ar ? 'rtl' : 'ltr')
  await expect(
    page.getByRole('region', { name: t('Attendance list', 'قائمة الحضور') }),
  ).toBeVisible()
  await activate(button(t('Points', 'نقاط')))
  await expect(text(kinds[0].cached)).toBeVisible()
  await activate(more)
  await expect(text('10 → 12')).toBeVisible()
  await activate(button(kinds[0].add))
  await expect(learner).toBeEnabled()
  await activate(back)
  for (const entry of kinds.slice(1)) {
    await activate(tab(entry.tab))
    await expect(text(entry.cached)).toBeVisible()
  }
  await activate(tab(kinds[0].tab))

  await disconnect(page)
  await page.reload()
  await expect(text(kinds[0].cached)).toBeVisible()
  await activate(more)
  await expect(text('10 → 12')).toBeVisible()
  await checkLayout('records')

  for (const [index, entry] of kinds.entries()) {
    await activate(tab(entry.tab))
    await expect(text(entry.kind === 'pages' ? '10 → 12' : entry.cached)).toBeVisible()
    await activate(button(entry.add))
    await expect(learner).toBeEnabled()
    await expect(learner).toHaveAttribute('placeholder', t('Find student', 'ابحث عن طالب'))
    if (entry.kind === 'cst') {
      await expect(page.getByLabel(t('Assessment', 'السبر'), { exact: true })).toHaveAttribute(
        'placeholder',
        t('e.g. Juz 1', 'مثلاً الجزء الأول'),
      )
      await expect(page.getByLabel(t('Mark (optional)', 'العلامة (اختياري)'))).toHaveAttribute(
        'placeholder',
        t('e.g. 95', 'مثلاً ٩٥'),
      )
      await learner.evaluate((field) => field.scrollIntoView({ block: 'start' }))
      await checkLayout('assessment-empty')
    }
    if (entry.kind === 'manual') {
      await expect(page.getByLabel(t('Points', 'النقاط'), { exact: true })).toHaveAttribute(
        'placeholder',
        t('e.g. 5', 'مثلاً ٥'),
      )
      await expect(page.getByLabel(t('Reason', 'السبب'))).toHaveAttribute(
        'placeholder',
        t('e.g. Helping a classmate', 'مثلاً مساعدة زميل'),
      )
    }
    await activate(learner)
    await activate(page.getByRole('option', { name: student.name, exact: true }))
    if (entry.kind === 'pages') {
      await page.getByLabel(t('From page or surah', 'من صفحة أو سورة')).fill(ar ? '٥' : '5')
      await page.getByLabel(t('To page or surah', 'إلى صفحة أو سورة')).fill(ar ? '٦' : '6')
    } else {
      if (entry.kind === 'manual') {
        await page.getByLabel(t('Points', 'النقاط'), { exact: true }).fill(ar ? '٧' : '7')
        await page.getByLabel(t('Reason', 'السبب')).fill(bonus)
      } else {
        await page.getByLabel(t('Assessment', 'السبر'), { exact: true }).fill(assessment)
      }
      await page.getByLabel(t('Course credit', 'احتساب الدورة')).selectOption(enrollment.id)
    }
    await page.getByLabel(t('Date', 'التاريخ'), { exact: true }).fill(date)
    await save.scrollIntoViewIfNeeded()
    await expect(save).toBeInViewport({ ratio: 0.99 })
    if (info.project.name === 'mobile-landscape') {
      const bounds = await save.boundingBox()
      expect(bounds?.width).toBeGreaterThanOrEqual(44)
      expect(bounds?.height).toBeGreaterThanOrEqual(44)
    }
    await checkLayout(entry.kind)
    await activate(save)
    await expect(queued(index + 1)).toBeVisible()
    if (info.project.name === 'mobile-landscape') {
      const notice = page.locator('[data-workspace-toast][data-kind="success"]:visible')
      await expect(notice).toHaveText(t('Saved on this device.', 'تم الحفظ على هذا الجهاز.'))
      await activate(notice.getByTitle(t('Close notification', 'إغلاق الإشعار')))
      await expect(notice).toHaveCount(0)
    }
    await activate(back)
    await expect(pending).toContainText(entry.saved)
    await expect(pending.getByRole('listitem')).toHaveCount(1)
    await pending.scrollIntoViewIfNeeded()
    await expect(pending).toBeInViewport({ ratio: 0.99 })
    await checkLayout(`pending-${entry.kind}`)
  }
  expect(writes).toHaveLength(0)
  await page.reload()
  await expect(queued(3)).toBeVisible()
  await expect(pending).toContainText(kinds[2].saved)
  await expect(text(kinds[2].cached)).toBeVisible()
  const pointsUrl = page.url()
  await reconnect(page)
  await expect(text(kinds[2].saved)).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: pointStatusLabel })).toBeHidden()
  await expect(pending).toHaveCount(0)
  await expect(page).toHaveURL(pointsUrl)
  expect(writes).toEqual(
    kinds.map(({ path, payload }) => ({
      path,
      body: expect.objectContaining({
        ...payload,
        id: expect.any(String),
        studentId: student.studentId,
        enrollmentId: enrollment.id,
      }),
    })),
  )
  for (const entry of kinds) {
    await activate(tab(entry.tab))
    await expect(text(entry.saved)).toHaveCount(1)
  }
  expect(writes).toHaveLength(3)
}
