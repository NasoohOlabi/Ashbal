import { expect, type Locator, type Page, type TestInfo } from '@playwright/test'
import { clickAccountAction, openProfile } from './profileActions'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const eveningId = '40000000-0000-4000-8000-000000000002'

export async function verifySettingsHub(page: Page, info: TestInfo, language: 'en' | 'ar') {
  const ar = language === 'ar'
  const t = (en: string, arabic: string) => (ar ? arabic : en)
  const courses = [
    { id: courseId, name: t('Morning course', 'الدورة الصباحية'), open: true },
    { id: eveningId, name: t('Evening course', 'الدورة المسائية'), open: true },
  ]
  const groups = courses.map((course, index) => ({
    id: crypto.randomUUID(),
    courseId: course.id,
    courseName: course.name,
    name: index ? t('Evening group', 'المجموعة المسائية') : t('Morning group', 'المجموعة الصباحية'),
    teacherId: null,
    teacherName: null,
    studentIds: [],
  }))
  await mockSyntheticNotebook(page, { courses })
  await page.route(/\/api\/groups(?:\?.*)?$/, (route) => {
    const scope = new URL(route.request().url()).searchParams.get('courseId')
    expect(scope).toBe(eveningId)
    return route.fulfill({
      json: { groups: groups.filter((group) => group.courseId === scope), courses },
    })
  })
  await page.addInitScript(
    (locale) => localStorage.setItem('halaqa-language-preference', locale),
    language,
  )

  const nav = page.getByRole('navigation', { name: t('Main navigation', 'التنقل الرئيسي') })
  const settings = nav.getByRole('button', { name: t('Settings', 'الإعدادات'), exact: true })
  const main = page.getByRole('main')
  const heading = (name: string) => main.getByRole('heading', { name, exact: true })
  const search = main.getByRole('searchbox', { name: t('Search settings', 'البحث في الإعدادات') })
  const clear = main.getByRole('button', { name: t('Clear search', 'مسح البحث') })
  const course = main.getByRole('combobox', { name: t('Select course', 'اختيار الدورة') })
  const directory = main.getByRole('navigation', {
    name: t('Settings directory', 'دليل الإعدادات'),
  })
  const quick = main.getByRole('navigation', { name: t('Quick access', 'وصول سريع') })
  const back = page.getByRole('button', { name: t('Back to settings', 'العودة إلى الإعدادات') })
  const compact = () =>
    expect(
      main.getByRole('navigation', { name: t('Settings sections', 'أقسام الإعدادات') }),
    ).toHaveCount(0)
  const hub = () =>
    expect(page).toHaveURL(
      (url) =>
        url.searchParams.get('settingsSection') === 'hub' &&
        url.searchParams.get('view') === 'settings' &&
        !url.searchParams.has('rosterTeacherView'),
    )

  async function activate(control: Locator) {
    await expect(control).toBeVisible()
    if (info.project.use.hasTouch) await control.tap()
    else {
      await control.focus()
      await control.press('Enter')
    }
  }

  async function capture(name: string) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    )
    await info.attach(`${name}-${language}`, {
      body: await page.screenshot({
        scale: 'css',
        animations: 'disabled',
        fullPage: info.project.name !== 'mobile-landscape',
      }),
      contentType: 'image/png',
    })
  }

  await page.goto(`/?page=app&course=${courseId}`)
  await activate(settings)
  await hub()
  await expect(page.locator('html')).toHaveAttribute('dir', ar ? 'rtl' : 'ltr')
  await expect(heading(t('Settings', 'الإعدادات'))).toBeVisible()
  await expect(settings).toHaveAttribute('aria-current', 'page')
  for (const name of [
    t('Students', 'الطلاب'),
    t('Teachers', 'المعلمون'),
    t('Courses', 'الدورات'),
    t('History & corrections', 'السجل والتصحيحات'),
    t('Manage QR Codes', 'إدارة رموز QR'),
    t('Telegram', 'تيليغرام'),
  ])
    await expect(directory.getByRole('link', { name, exact: true })).toBeVisible()
  const addStudent = t('Add student', 'إضافة طالب')
  const addTeacher = t('Add teacher', 'إضافة معلم')
  const createCourse = t('Create course', 'إنشاء دورة')
  const manageGroups = t('Manage groups', 'إدارة المجموعات')
  for (const name of [addStudent, addTeacher, createCourse]) {
    const box = await quick.getByRole('link', { name, exact: true }).boundingBox()
    expect(Math.min(box?.height ?? 0, box?.width ?? 0)).toBeGreaterThanOrEqual(44)
  }
  await expect(course).toHaveValue(courseId)
  await expect(
    directory.getByRole('link', { name: t('Manage QR Codes', 'إدارة رموز QR') }),
  ).toHaveAttribute('href', new RegExp(`qrCourse=${courseId}`))
  await capture('settings-hub')
  if (info.project.name !== 'mobile-landscape') {
    await clickAccountAction(page, t('Dark', 'داكن'))
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await capture('settings-hub-dark')
    await clickAccountAction(page, t('Light', 'فاتح'))
  }

  await search.fill(t('zzzzz', 'ظظظظظ'))
  await expect(main.getByRole('status')).toHaveText(
    t('No matching settings', 'لا توجد نتائج مطابقة'),
  )
  await activate(clear)
  await expect(search).toHaveValue('')
  await expect(search).toBeFocused()
  await search.fill(t('message delivery', 'تسليم الرسائل'))
  await expect(heading(t('Search results', 'نتائج البحث'))).toBeVisible()
  await expect(
    main.getByRole('link', { name: t('Telegram', 'تيليغرام'), exact: true }),
  ).toBeVisible()
  await expect(main.getByRole('link', { name: t('Courses', 'الدورات'), exact: true })).toHaveCount(
    0,
  )

  await search.fill(t('groups', 'المجموعات'))
  const groupsLink = main.getByRole('link', { name: manageGroups, exact: true })
  await expect(groupsLink).toHaveAttribute('href', new RegExp(`course=${courseId}`))
  await course.selectOption(eveningId)
  await expect(course).toHaveValue(eveningId)
  await expect(groupsLink).toHaveAttribute('href', new RegExp(`course=${eveningId}`))
  await groupsLink.scrollIntoViewIfNeeded()
  await capture('settings-hub-groups-search')
  await activate(groupsLink)
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get('view') === 'courses' &&
      url.searchParams.get('courseView') === 'groups' &&
      url.searchParams.get('course') === eveningId &&
      !url.searchParams.has('settingsSearch'),
  )
  const group = main.getByRole('button', { name: groups[1].name, exact: true })
  await expect(group).toBeVisible()
  await expect(main.getByText(groups[0].name, { exact: true })).toHaveCount(0)
  await compact()
  await group.scrollIntoViewIfNeeded()
  await capture('settings-hub-course-groups')
  await activate(back)
  await hub()
  await expect(course).toHaveValue(eveningId)
  await expect(search).toHaveValue(t('groups', 'المجموعات'))
  await activate(clear)

  for (const [label, section] of [
    [t('Students', 'الطلاب'), 'students'],
    [t('Teachers', 'المعلمون'), 'teachers'],
  ]) {
    await activate(directory.getByRole('link', { name: label, exact: true }))
    await expect(page).toHaveURL((url) => url.searchParams.get('settingsSection') === section)
    await expect(heading(label)).toBeVisible()
    await compact()
    await expect(back).toHaveAttribute('title', t('Back to settings', 'العودة إلى الإعدادات'))
    const box = await back.boundingBox()
    expect(Math.min(box?.height ?? 0, box?.width ?? 0)).toBeGreaterThanOrEqual(44)
    await activate(back)
    await hub()
    await expect(course).toHaveValue(eveningId)
  }

  for (const name of [addStudent, addTeacher, createCourse]) {
    await activate(quick.getByRole('link', { name, exact: true }))
    await expect(heading(name)).toBeVisible()
    await activate(back)
    await hub()
  }

  await activate(nav.getByRole('button', { name: t('Dashboard', 'الرئيسية') }))
  await openProfile(page)
  await expect(
    page
      .locator('.profile-panel')
      .getByRole('button', { name: t('Settings', 'الإعدادات'), exact: true }),
  ).toHaveCount(0)
  await page.keyboard.press('Escape')
  await activate(settings)
  await hub()
  await expect(heading(t('Settings', 'الإعدادات'))).toBeVisible()
}
