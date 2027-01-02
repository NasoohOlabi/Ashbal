import { verifyMemorization } from './memorizationJourney'
import { verifyWorkspaceBack } from './workspaceBackJourney'
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test'
import { z } from 'zod'
import { makeEvent } from '../shared/ledger'
import { verifyDawnArches } from './dawnArchJourney'
import { verifyAttendanceDateGuard } from './attendanceDateJourney'
import { verifyAttendanceEnrollment } from './attendanceEnrollmentJourney'
import { verifyPageEntry, verifySurahEntry } from './pageEntryJourney'
import { clickAccountAction } from './profileActions'
import { photoColors, stripedProfilePhoto } from './profilePhotoFixture'
import { verifyRosterAccounts } from './rosterAccountJourney'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'
import { expectSeparateProfileForms, syntheticInvitation } from './inviteRecipient'
import { verifyCourseInvitation } from './inviteCourseJourney'
import { verifyStudentTrash } from './studentTrashJourney'
import { verifyStudentContacts } from './studentContactJourney'
import { verifyCourseGroups } from './courseGroupJourney'
import { verifyCoursePointsVisibility } from './coursePointsVisibilityJourney'
import { verifyStudentPointsNavigation } from './studentPointsNavigationJourney'
import { verifyOfflinePoints } from './offlinePointsJourney'
import { verifyTeacherHome } from './teacherHomeJourney'
import { mockDashboardAbsences, sharedAbsenceNames } from './dashboardAbsencesFixture'
import { verifySettingsHub } from './settingsHubJourney'
import { verifyRosterPhotos } from './rosterPhotoJourney'
import { verifyAttendanceConsent } from './mcpConsentJourney'
import { mockSiteMessages } from './siteMessagesFixture'
import { verifyStudentAttendanceCalendar } from './studentAttendanceCalendarJourney'
import {
  verifyEntryDownload,
  verifyNotebookRecovery,
  verifyWorkspaceDownload,
} from './startupRecoveryJourney'

async function capture(page: Page, testInfo: TestInfo, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    (page.viewportSize()?.width ?? 0) + 1,
  )
  await testInfo.attach(name, {
    body: await page.screenshot({ scale: 'css', animations: 'disabled' }),
    contentType: 'image/png',
  })
}

async function touchTarget(control: Locator, minimum = 44) {
  await expect(control).toBeInViewport({ ratio: 0.99 })
  const box = await control.boundingBox()
  if (!box) throw new Error('Missing touch target')
  expect(box.width).toBeGreaterThanOrEqual(minimum)
  expect(box.height).toBeGreaterThanOrEqual(minimum)
  return box
}

async function checkChatKeyboard(page: Page, field: Locator, submit: Locator, ar: boolean) {
  await expect(field).toBeInViewport({ ratio: 1 })
  await touchTarget(submit)
  await expect(page.locator('.chat-tab')).toBeInViewport({ ratio: 1 })
  await field.fill(ar ? 'نص تجريبي' : 'Sample text')
  await expect(submit).toBeEnabled()
  await page.evaluate(() => {
    const viewport = window.visualViewport!
    Object.defineProperty(viewport, 'height', { value: 172, configurable: true })
    viewport.dispatchEvent(new Event('resize'))
  })
  const button = await touchTarget(submit, 48)
  expect(button.y + button.height).toBeLessThanOrEqual(172)
  const input = await touchTarget(field)
  if (ar) expect(button.x + button.width).toBeLessThanOrEqual(input.x)
  else expect(input.x + input.width).toBeLessThanOrEqual(button.x)
  await submit.tap({ trial: true })
  await page.evaluate(() => {
    const viewport = window.visualViewport!
    Reflect.deleteProperty(viewport, 'height')
    viewport.dispatchEvent(new Event('resize'))
  })
  await field.clear()
}

for (const language of ['en', 'ar'] as const) {
  test(
    `student calendar edits selected attendance in ${language}`,
    { tag: '@landscape' },
    ({ page }, info) => verifyStudentAttendanceCalendar(page, info, language),
  )
  for (const entry of ['home', 'station'] as const) {
    test(
      `an interrupted ${entry} download fits Android landscape in ${language}`,
      { tag: '@landscape' },
      async ({ page }, info) => verifyEntryDownload(page, info, language, entry),
    )
  }
  test(
    `an interrupted workspace download fits Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, info) => verifyWorkspaceDownload(page, info, language),
  )

  test(
    `notebook recovery keeps Android navigation available in ${language}`,
    { tag: '@landscape' },
    async ({ page }, info) => verifyNotebookRecovery(page, info, language),
  )

  test(
    `offline Points lists and forms fit Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, info) => verifyOfflinePoints(page, info, language),
  )

  test(
    `workspace Back follows parents in ${language}`,
    { tag: '@landscape' },
    async ({ page }, info) => verifyWorkspaceBack(page, info, language),
  )
  test(`Masjid Attendance consent in ${language}`, { tag: '@landscape' }, async ({ page }, info) =>
    verifyAttendanceConsent(page, info, language),
  )
  test(`roster photos in ${language}`, { tag: '@landscape' }, async ({ page }, info) =>
    verifyRosterPhotos(page, info, language),
  )
  test(
    `administrator Settings and course groups fit Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, info) => verifySettingsHub(page, info, language),
  )
  test(`course Points visibility in ${language}`, { tag: '@landscape' }, async ({ page }, info) =>
    verifyCoursePointsVisibility(page, info, language),
  )
  test(`student Points navigation in ${language}`, { tag: '@landscape' }, async ({ page }, info) =>
    verifyStudentPointsNavigation(page, info, language),
  )
  test(
    `course groups on student pages in ${language}`,
    { tag: '@landscape' },
    async ({ page }, info) => verifyCourseGroups(page, info, language),
  )
  const ar = language === 'ar'
  test(
    `Contact admin composer fits Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, info) => {
      const { calls } = await mockSiteMessages(page, language)
      const studentId = crypto.randomUUID()
      await page.route('**/api/me', (route) =>
        route.fulfill({
          json: {
            account: {
              role: 'student',
              id: studentId,
              name: 'Omar',
              canRead: true,
              canWrite: false,
              expiresAt: null,
            },
          },
        }),
      )
      await page.route('**/api/student/attendance', (route) =>
        route.fulfill({
          json: {
            student: { studentId, name: 'Omar', group: '' },
            attendance: [],
          },
        }),
      )
      await page.route('**/api/messages/contact-admin/history', (route) =>
        route.fulfill({
          json: {
            messages: [
              {
                id: crypto.randomUUID(),
                body: ar ? 'السلام عليكم' : 'Hello',
                mine: true,
                createdAt: '2026-12-30T10:00:00Z',
              },
            ],
          },
        }),
      )
      await page.goto('/?page=app&view=messages')
      const entry = page.getByRole('link', { name: ar ? 'تواصل مع الإدارة' : 'Contact admin' })
      await touchTarget(entry)
      await entry.tap()
      await checkChatKeyboard(
        page,
        page.locator('.chat-compose textarea'),
        page.locator('.chat-send'),
        ar,
      )
      await expect(page.locator('.chat-bubble')).toBeInViewport()
      await capture(page, info, `contact-admin-${language}`)
      expect(calls).toEqual([])
    },
  )
  test(
    `Messages, assistant and staff contacts fit Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      const t = (en: string, arabic: string) => (ar ? arabic : en)
      const fixture = await mockSiteMessages(page, language, 'administrator')
      await page.goto('/?page=app&view=messages')
      const open = page.getByRole('button', { name: t('Open site assistant', 'فتح مساعد الموقع') })
      await expect(open).toContainText(fixture.recent)
      const newChat = page.getByRole('button', {
        name: t('New assistant chat', 'محادثة جديدة مع المساعد'),
      })
      const history = page.getByRole('button', {
        name: t('Assistant chat history', 'سجل محادثات المساعد'),
      })
      await touchTarget(newChat)
      await touchTarget(history)
      // The site fixture has no push key. Keep manual settings reachable without a prompt.
      await touchTarget(
        page.getByRole('button', { name: t('Message notifications', 'إشعارات الرسائل') }),
      )
      await expect(
        page.getByRole('button', { name: t('Never ask again', 'لا تسألني مرة أخرى') }),
      ).toHaveCount(0)
      await capture(page, testInfo, `messages-${language}`)
      const attendance = page.getByRole('button', { name: t('Attendance', 'الحضور'), exact: true })
      await attendance.tap()
      await expect(attendance).toHaveAttribute('aria-current', 'page')
      await page.getByRole('link', { name: t('Messages', 'الرسائل'), exact: true }).tap()
      await expect(open).toContainText(fixture.recent)
      await attendance.tap()
      await expect(page.getByRole('button', { name: 'Omar', exact: true })).toBeVisible()
      await capture(page, testInfo, `warm-attendance-${language}`)
      await page.goBack()
      await expect(page.locator('.dashboard')).toBeVisible()
      await page.getByRole('link', { name: t('Messages', 'الرسائل'), exact: true }).tap()
      await expect(open).toContainText(fixture.recent)
      await open.tap()
      const dialog = page.getByRole('dialog', { name: t('Site assistant', 'مساعد الموقع') })
      await expect(dialog.getByRole('log')).toContainText(fixture.recent)
      const question = dialog.getByRole('textbox', { name: t('Your question', 'سؤالك') })
      const submit = dialog.getByRole('button', { name: t('Send question', 'إرسال السؤال') })
      await checkChatKeyboard(page, question, submit, ar)
      const navigation = page.locator('.workspace-rail nav')
      await expect(navigation).toBeInViewport()
      await navigation.locator('a[aria-current="page"]').click({ trial: true })
      await capture(page, testInfo, `site-assistant-${language}`)
      const close = dialog.getByRole('button', { name: t('Close assistant', 'إغلاق المساعد') })
      await touchTarget(close)
      await close.tap()
      await history.tap()
      await expect(dialog.getByTestId('assistant-chat-history')).toBeVisible()
      await capture(page, testInfo, `assistant-history-${language}`)
      await close.tap()
      const contacts = page.getByRole('button', { name: t('New message', 'رسالة جديدة') })
      await touchTarget(contacts)
      await contacts.tap()
      const peer = page.getByRole('link', { name: new RegExp(fixture.learner.peerName, 'u') })
      await touchTarget(peer)
      await capture(page, testInfo, `message-contacts-${language}`)
      await peer.tap()
      const transcript = page.getByRole('log')
      const received = transcript.getByRole('button', { name: fixture.message.body, exact: true })
      await touchTarget(received)
      const timestamp = transcript.locator('time')
      await expect(timestamp).toHaveCount(0)
      await received.tap()
      await expect(timestamp).toHaveAttribute('datetime', fixture.message.createdAt)
      await expect(timestamp).toBeInViewport({ ratio: 1 })
      await received.tap()
      await expect(timestamp).toHaveCount(0)
      const send = page.getByRole('button', { name: t('Send message', 'إرسال الرسالة') })
      const message = page.getByRole('textbox', { name: t('Your message', 'رسالتك') })
      await checkChatKeyboard(page, message, send, ar)
      await capture(page, testInfo, `direct-message-${language}`)
    },
  )
  test(
    `dashboard keeps a single follow-up beside three missed dates in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      const { students, enrollments, events, teacher } = await mockSyntheticNotebook(page, {
        role: 'teacher',
        names: ['Ahmad', 'Fixture learner 0025'],
        sessionDate: '2026-10-29',
      })
      for (const date of ['2026-10-30', '2026-12-18'])
        events.push(
          makeEvent(teacher.name, {
            kind: 'attendance',
            studentId: students[0].studentId,
            enrollmentId: enrollments[0].id,
            date,
            status: 'present',
          }),
        )
      await page.addInitScript(
        (value) => localStorage.setItem('halaqa-language-preference', value),
        language,
      )
      await page.goto('/?page=app&date=2026-12-18')
      const dates = page.locator('.dashboard-strip time')
      await expect(dates).toHaveCount(3)
      await touchTarget(
        page.getByRole('button', {
          name: ar ? 'مراجعة الغياب عبر واتساب' : 'Review absences in WhatsApp',
        }),
      )
      const name = await touchTarget(page.locator('.dashboard-student'))
      const last = await dates.last().boundingBox()
      expect(last?.y).toBeGreaterThanOrEqual(name.y)
      expect(last?.y).toBeLessThan(name.y + name.height)
      await capture(page, testInfo, `dashboard-single-followup-${language}`)
    },
  )
  test(
    `dashboard groups shared absence dates in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      await mockDashboardAbsences(page)
      await page.addInitScript(
        (value) => localStorage.setItem('halaqa-language-preference', value),
        language,
      )
      await page.goto('/?page=app&date=2026-12-12')
      const group = page.locator('.dashboard-followups > li').first()
      const dates = group.getByRole('list', { name: ar ? 'تواريخ الغياب' : 'Missed dates' })
      await expect(dates.locator('time')).toHaveCount(6)
      await expect(group.getByRole('button')).toHaveCount(sharedAbsenceNames.length)
      await group.evaluate((element) => element.scrollIntoView({ block: 'center' }))
      await expect(group).toBeInViewport({ ratio: 0.99 })
      for (const name of sharedAbsenceNames) {
        await touchTarget(group.getByRole('button', { name, exact: true }))
      }
      await capture(page, testInfo, `dashboard-shared-absences-${language}`)
      await group.getByRole('button', { name: 'Omar', exact: true }).tap()
      await expect(page.getByRole('dialog')).toBeVisible()
    },
  )

  test(
    `course teacher move dialog distinguishes same-name accounts in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      const { students } = await mockSyntheticNotebook(page, { names: ['Sample Student'] })
      const name = ar ? 'معلم تجريبي' : 'Sample Teacher'
      const accounts = (['administrator', 'teacher'] as const).map((role) => ({
        authUserId: crypto.randomUUID(),
        teacherId: crypto.randomUUID(),
        studentId: null,
        name,
        role,
        active: true,
        expiresAt: null,
      }))
      await page.route('**/api/admin', (route) =>
        route.fulfill({
          json: {
            accounts,
            teachers: [{ teacherId: accounts[1].teacherId, name, active: true }],
            teacherDirectory: [{ ...accounts[0], groups: [], approvedAccess: false }],
            students: students.map((student) => ({
              ...student,
              firstName: 'Sample',
              lastName: 'Student',
              teacherId: accounts[0].teacherId,
            })),
          },
        }),
      )
      await page.addInitScript(
        (value) => localStorage.setItem('halaqa-language-preference', value),
        language,
      )
      await page.goto(`/?page=app&view=courses&courseView=group-assignments&course=${courseId}`)
      await page.locator('[data-course-group="unassigned"]').tap()
      const moveName = ar ? 'نقل Sample Student إلى مجموعة' : 'Move Sample Student to group'
      await page.getByRole('button', { name: moveName }).tap()
      for (const role of ar ? ['معلم', 'مسؤول'] : ['Teacher', 'Administrator']) {
        const choice = page.getByRole('dialog').getByRole('button', {
          name: `${name} (${role})`,
          exact: true,
        })
        await expect(choice).toBeVisible()
        await touchTarget(choice)
      }
      await capture(page, testInfo, `course-teacher-move-${language}`)
    },
  )

  test(
    `course membership save uses the olive toast in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      const { students, enrollments } = await mockSyntheticNotebook(page)
      await page.addInitScript((value) => {
        localStorage.setItem('halaqa-language-preference', value)
        localStorage.setItem('halaqa-theme', 'light')
      }, language)
      await page.route('**/api/admin', (route) =>
        route.fulfill({
          json: {
            accounts: [],
            teachers: [],
            students: students.map((student) => ({
              ...student,
              firstName: student.name,
              lastName: '',
              teacherId: null,
            })),
          },
        }),
      )
      await page.route('**/api/admin/enrollments/assignment', (route) => {
        expect(route.request().postDataJSON()).toEqual({
          kind: 'edit',
          courseId,
          id: enrollments[1].id,
          active: false,
        })
        enrollments[1].active = false
        return route.fulfill({ json: { saved: true } })
      })
      await page.goto(`/?page=app&view=courses&courseView=students&course=${courseId}`)

      const membership = page.getByRole('switch', { name: `${ar ? 'مسجل' : 'Enrolled'}: Omar` })
      await expect(membership).toBeChecked()
      await membership.tap()
      const toast = page.locator('.course-save-status > span')
      await expect(toast).toHaveText(ar ? 'تم الحفظ' : 'Saved')
      await expect(toast).toHaveCSS('background-color', 'rgb(98, 93, 48)')
      await expect(toast).toBeInViewport({ ratio: 1 })
      await expect(membership).not.toBeChecked()
      await capture(page, testInfo, `course-membership-saved-${language}`)
    },
  )

  test(
    `compact profile menu fits Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      await mockSyntheticNotebook(page)
      await page.addInitScript(
        (value) => localStorage.setItem('halaqa-language-preference', value),
        language,
      )
      await page.route('**/api/device-accounts', (route) =>
        route.fulfill({
          json: {
            accounts: [
              {
                userId: '10000000-0000-4000-8000-000000000001',
                name: 'Synthetic User',
                identifier: '+12025550121',
              },
              ...Array.from({ length: 4 }, (_, index) => ({
                userId: crypto.randomUUID(),
                name: `Synthetic Teacher ${index + 1}`,
                identifier: `+1202555013${index}`,
              })),
            ],
          },
        }),
      )
      await page.goto('/?page=app')
      await page.locator('.profile-trigger').tap()
      const panel = page.locator('.profile-panel')
      await expect(panel.getByText('+12025550121')).toBeVisible()
      await expect(
        panel.getByRole('group', { name: ar ? 'المظهر' : 'Theme' }).getByRole('button'),
      ).toHaveCount(3)
      for (const button of await panel.getByRole('button').all()) await touchTarget(button)
      await capture(page, testInfo, `profile-panel-${language}`)
      await panel.getByRole('button', { name: ar ? 'تبديل' : 'Switch', exact: true }).tap()
      await expect(panel.locator('[aria-current=true]')).toBeDisabled()
      await touchTarget(
        panel.getByRole('button', {
          name: ar ? 'تسجيل الدخول إلى حساب آخر' : 'Sign in to another account',
        }),
      )
      await capture(page, testInfo, `profile-accounts-${language}`)
      const last = panel.getByRole('button', { name: /Synthetic Teacher 4/ })
      await last.scrollIntoViewIfNeeded()
      await touchTarget(last)
      await panel.getByRole('button', { name: ar ? 'رجوع' : 'Back', exact: true }).tap()
      await expect(panel.getByRole('button', { name: ar ? 'English' : 'العربية' })).toBeVisible()
    },
  )

  test(
    `profile photo zoom and touch repositioning fit Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page, context }, testInfo) => {
      await mockSyntheticNotebook(page)
      await page.addInitScript(
        (value) => localStorage.setItem('halaqa-language-preference', value),
        language,
      )
      await page.goto('/?page=app&view=profile')
      await page
        .getByLabel(ar ? 'اختيار صورة' : 'Choose photo')
        .setInputFiles(await stripedProfilePhoto(page))
      const title = ar ? 'تعديل الصورة' : 'Edit photo'
      const editor = page.getByRole('dialog', { name: title })
      const apply = editor.getByRole('button', { name: ar ? 'تطبيق' : 'Apply' })
      await apply.tap()
      const photo = page.locator('.profile-photo img')
      await expect.poll(() => photoColors(photo)).toEqual(['red', 'green', 'blue'])

      const edit = page.getByRole('button', { name: title })
      await touchTarget(edit)
      await edit.tap()
      await editor.getByRole('slider', { name: ar ? 'التكبير' : 'Zoom' }).press('End')
      const canvas = editor.locator('canvas')
      await expect.poll(() => photoColors(canvas)).toEqual(['green', 'green', 'green'])
      const bounds = await canvas.boundingBox()
      if (!bounds) throw new Error('Missing crop preview')
      const x = Math.round(bounds.x + bounds.width * 0.25)
      const y = Math.round(bounds.y + bounds.height * 0.5)
      const session = await context.newCDPSession(page)
      try {
        await session.send('Input.synthesizeScrollGesture', {
          x,
          y,
          xDistance: Math.round(bounds.width * 0.6),
          yDistance: 0,
          speed: 240,
          preventFling: true,
          gestureSourceType: 'touch',
        })
      } finally {
        await session.detach()
      }
      await expect.poll(() => photoColors(canvas)).not.toEqual(['green', 'green', 'green'])
      const crop = await photoColors(canvas)
      expect(crop).toContain('red')
      await touchTarget(apply)
      await touchTarget(editor.getByRole('button', { name: ar ? 'إلغاء' : 'Cancel' }))
      await capture(page, testInfo, `profile-photo-editor-${language}`)
      await apply.tap()
      await expect(editor).toHaveCount(0)
      await expect.poll(() => photoColors(photo)).toEqual(crop)
    },
  )

  test(
    `teacher invitation opens and saves the chosen course in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      await verifyCourseInvitation(page, testInfo, language)
    },
  )

  test(
    `additional student phones fit Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => verifyStudentContacts(page, testInfo, language),
  )

  test(
    `teacher Home quick actions fit Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => verifyTeacherHome(page, testInfo, language),
  )

  test(
    `Surah picker fits Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => verifySurahEntry(page, testInfo, language),
  )

  test(
    `Add pages fits Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => verifyPageEntry(page, testInfo, language),
  )

  test(
    `roster accounts fit Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => verifyRosterAccounts(page, testInfo, language),
  )

  test(
    `past attendance confirmation fits Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      await verifyAttendanceDateGuard(page, testInfo, language)
    },
  )

  test(
    `student trash and confirmations fit Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      await verifyStudentTrash(page, testInfo, language)
    },
  )

  test(
    `invitation and password creation fit Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      const invite = syntheticInvitation()
      await invite.mock(page)
      await page.addInitScript(
        (value) => localStorage.setItem('halaqa-language-preference', value),
        language,
      )
      await page.goto(invite.href)
      await expect(page.locator('.dashboard-actions')).toBeVisible()
      await expect(page.locator('html')).toHaveAttribute('dir', ar ? 'rtl' : 'ltr')
      await capture(page, testInfo, `invited-notebook-${language}`)
      await clickAccountAction(page, ar ? 'إعدادات الملف الشخصي' : 'Profile settings')
      const details = await expectSeparateProfileForms(page, language)
      await testInfo.attach(`profile-cards-${language}`, {
        body: await page.screenshot({ fullPage: true, animations: 'disabled', scale: 'css' }),
        contentType: 'image/png',
      })
      const password = details.getByLabel(ar ? 'إنشاء كلمة مرور' : 'Create password')
      const save = details.getByRole('button', { name: ar ? 'حفظ البيانات' : 'Save details' })
      await password.fill('new-synthetic-password')
      await save.scrollIntoViewIfNeeded()
      await touchTarget(save)
      await capture(page, testInfo, `invited-profile-password-${language}`)
      await save.tap()
      await expect(
        details.getByLabel(ar ? 'كلمة المرور الحالية' : 'Current password'),
      ).toBeVisible()
      expect(invite.submissions()).toBe(1)
    },
  )

  test(
    `public homepage and sign-in fit Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page, isMobile, hasTouch }, testInfo) => {
      expect(isMobile && hasTouch).toBe(true)
      await page.route('**/api/auth/**', (route) => route.fulfill({ json: null }))
      await page.route('**/api/device-accounts', (route) =>
        route.fulfill({ json: { accounts: [] } }),
      )
      await page.route('**/api/public/dawn-attendance-journey', (route) =>
        route.fulfill({ json: { dates: ['2026-11-06', '2026-11-07'], patterns: { '11': 9 } } }),
      )
      await page.goto('/')
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      if (ar) await clickAccountAction(page, 'العربية')
      await expect(page.locator('html')).toHaveAttribute('dir', ar ? 'rtl' : 'ltr')
      await page.evaluate(() => scrollTo(0, 0))
      await capture(page, testInfo, `home-${language}`)

      const journey = page.locator('[data-dawn-attendance-journey]')
      const chart = journey.locator('[data-journey-orientation="horizontal"]')
      await expect(chart).toHaveAttribute('data-playback', 'idle')
      const initialHeight = await chart.evaluate((svg) => svg.getBoundingClientRect().height)
      await chart.locator('[data-journey-station="0"] rect').scrollIntoViewIfNeeded()
      await expect(chart.locator('[data-journey-dot][data-stop="1"]')).toHaveCount(9)
      await expect(chart).toHaveAttribute('data-playback', 'complete')
      expect(await chart.evaluate((svg) => svg.getBoundingClientRect().height)).toBe(initialHeight)
      const firstStop = chart.locator('[data-journey-station="0"]')
      await expect(firstStop.locator('.dawn-journey-platform')).toHaveCount(0)
      await expect(firstStop.locator('.dawn-journey-count')).toHaveText(
        ar ? '٩ حاضرًا' : '9 present',
      )
      const [first, second] = await chart
        .locator('.dawn-journey-date')
        .evaluateAll((dates) => dates.map((date) => date.getBoundingClientRect().x))
      expect(ar ? first > second : first < second).toBe(true)
      await expect(journey.locator('.dawn-journey-legend li')).toHaveCount(5)
      await expect(journey.locator('.dawn-journey-stats')).toBeVisible()
      await firstStop.locator('.dawn-journey-station-trigger').tap()
      await expect(firstStop).toHaveAttribute('data-current', 'true')
      await chart.locator('[data-journey-station="1"] .dawn-journey-station-trigger').tap()
      await expect(chart.locator('[data-journey-station="1"]')).toHaveAttribute(
        'data-current',
        'true',
      )
      await chart.scrollIntoViewIfNeeded()
      await capture(page, testInfo, `home-dawn-journey-${language}`)

      const { teacher } = await mockSyntheticNotebook(page)
      const savedAccount = { userId: teacher.id, name: teacher.name, identifier: '+12025550121' }
      let selected = false
      await page.route('**/api/auth/get-session', (route) =>
        selected ? route.fallback() : route.fulfill({ json: null }),
      )
      await page.route('**/api/device-accounts', (route) =>
        route.fulfill({ json: { accounts: [savedAccount] } }),
      )
      await page.route('**/api/device-accounts/switch', (route) => {
        expect(route.request().method()).toBe('POST')
        expect(route.request().postDataJSON()).toEqual({ userId: savedAccount.userId })
        selected = true
        return route.fulfill({ json: { ok: true } })
      })
      await page.goto('/?page=app')
      const form = page.locator('form[aria-busy]')
      await expect(form.locator('input[type="tel"]')).toBeVisible()
      await expect(form.locator('input[type="password"]')).toBeVisible()
      const signIn = form.getByRole('button', {
        name: ar ? 'تسجيل الدخول' : 'Sign in',
        exact: true,
      })
      await signIn.scrollIntoViewIfNeeded()
      await touchTarget(signIn)
      await capture(page, testInfo, `sign-in-${language}`)
      const savedSignIn = page.getByRole('button', {
        name: ar ? /Synthetic User.*تسجيل الدخول/ : /Synthetic User.*Sign in/,
      })
      await savedSignIn.scrollIntoViewIfNeeded()
      await touchTarget(savedSignIn)
      await capture(page, testInfo, `saved-account-sign-in-${language}`)
      await savedSignIn.tap()
      await expect(page.locator('.dashboard-actions')).toBeVisible()
    },
  )

  test(
    `Dawn missed report fits Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      await mockSyntheticNotebook(page)
      await page.addInitScript(
        (value) => localStorage.setItem('halaqa-language-preference', value),
        language,
      )
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const dates = ['2026-11-06', '2026-11-07', '2026-11-08']
      const student = {
        name: ar ? 'طالب تجريبي طويل الاسم من حلقة الفجر' : 'Synthetic Alexander Montgomery',
        group: ar ? 'حلقة تجريبية' : 'Synthetic group',
      }
      await page.route('**/api/public/dawn-attendance-journey', (route) =>
        route.fulfill({ json: { dates, patterns: { '100': 1, '111': 1 } } }),
      )
      await page.route('**/api/admin/dawn-attendance-journey**', (route) => {
        const date = new URL(route.request().url()).searchParams.get('missedDate')
        return route.fulfill({
          json:
            date === null
              ? {
                  dates,
                  students: [
                    { id: 'c0000000-0000-4000-8000-000000000001', pattern: '100' },
                    { id: 'c0000000-0000-4000-8000-000000000002', pattern: '111' },
                  ],
                }
              : { students: date === dates[0] ? [] : [student] },
        })
      })
      await page.goto('/')
      await expect(page.locator('html')).toHaveAttribute('dir', ar ? 'rtl' : 'ltr')

      const title = ar ? 'تقرير الغياب' : 'Missed report'
      const trigger = page.getByRole('button', { name: title, exact: true })
      await trigger.scrollIntoViewIfNeeded()
      await touchTarget(trigger)
      await trigger.tap()
      const report = page.getByRole('dialog', { name: title })
      const date = report.getByRole('combobox', { name: ar ? 'تاريخ الحضور' : 'Attendance date' })
      await expect(date).toHaveValue(dates[2])
      await date.selectOption(dates[1])
      await expect(report.getByText(student.name, { exact: true })).toBeVisible()
      await expect(report.getByText(student.group, { exact: true })).toBeVisible()
      await expect(report).toBeInViewport({ ratio: 0.99 })
      await touchTarget(date)
      const save = report.getByRole('button', {
        name: ar ? 'تنزيل تقرير الغياب' : 'Download missed report',
      })
      await touchTarget(save)
      const close = report.getByRole('button', { name: ar ? 'إغلاق' : 'Close', exact: true })
      await touchTarget(close)
      await capture(page, testInfo, `dawn-missed-report-${language}`)
      const [download] = await Promise.all([page.waitForEvent('download'), save.tap()])
      expect(download.suggestedFilename()).toBe(`missed-report-${dates[1]}.png`)
      await close.tap()
      await expect(report).toBeHidden()
      await expect(trigger).toBeFocused()
    },
  )

  test(
    `Dawn honor roll fits Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      await mockSyntheticNotebook(page)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.addInitScript(
        (value) => localStorage.setItem('halaqa-language-preference', value),
        language,
      )
      const dates = Array.from(
        { length: 10 },
        (_, index) => `2026-11-${String(index + 1).padStart(2, '0')}`,
      )
      const students = [
        { days: 10, count: 23 },
        { days: 9, count: 19 },
        { days: 8, count: 9 },
      ].flatMap(({ days, count }) =>
        Array.from({ length: count }, (_, index) => ({
          name:
            language === 'ar'
              ? `${index === 5 ? 'عبد الرحمن' : 'اسم'} تجريبي ${index + 1}`
              : `${index === 5 ? 'Abdul Rahman' : 'Sample'} ${index + 1}`,
          days,
        })),
      )
      const recent = {
        dates: Array.from({ length: 7 }, (_, index) => `2026-11-${index + 11}`),
        students: [{ name: students[0].name, days: 7 }],
      }
      const all = {
        dates: [...dates, ...recent.dates],
        students: [{ name: students[0].name, days: 17 }],
      }
      await page.route('**/api/public/dawn-milestones?periods=1', (route) =>
        route.fulfill({ json: { all, periods: [{ dates, students }, recent] } }),
      )
      await page.goto('/')
      const posters = page.locator('[data-dawn-milestone-posters]')
      const tabs = posters.getByRole('tab')
      await expect(tabs).toHaveCount(3)
      await posters
        .locator('.dawn-posters-header')
        .evaluate((header) => header.scrollIntoView({ block: 'start' }))
      for (const tab of await tabs.all()) await touchTarget(tab)
      await tabs.last().click()
      await expect(posters.locator('.dawn-poster-score')).toHaveText(['7/7', '6/7', '5/7'])
      await capture(page, testInfo, `dawn-periods-${language}`)
      await tabs.first().click()
      await expect(posters.locator('.dawn-poster-score')).toHaveText(['17/17', '16/17', '15/17'])
      await tabs.nth(1).click()
      const cards = posters.getByRole('article')
      await expect(cards).toHaveCount(3)
      const towerNames = cards.nth(0).getByRole('listitem')
      await expect(towerNames).toHaveCount(23)
      const firstName = await towerNames.nth(0).boundingBox()
      const nextName = await towerNames.nth(1).boundingBox()
      if (!firstName || !nextName) throw new Error('Dawn student names are missing')
      expect(firstName.x).toBeGreaterThan(nextName.x)
      const bounds = await cards.evaluateAll((items) =>
        items.map((item) => {
          const { x, y, bottom } = item.getBoundingClientRect()
          return { x, y, bottom }
        }),
      )
      expect(bounds.map(({ x }) => x)).toEqual(bounds.map(() => bounds[0].x))
      expect(bounds[1].y).toBeGreaterThan(bounds[0].bottom)
      expect(bounds[2].y).toBeGreaterThan(bounds[1].bottom)
      const arc = cards.nth(1).locator('.dawn-lantern-arc')
      const lanterns = arc.locator('[data-dawn-lamp]')
      const frameBoxes = await lanterns.locator('.lantern-frame').evaluateAll((frames) =>
        frames.map((frame) => {
          const { x, width } = frame.getBoundingClientRect()
          return { center: x + width / 2, width }
        }),
      )
      expect(frameBoxes).toHaveLength(10)
      const arcBox = await arc.boundingBox()
      if (!arcBox) throw new Error('Dawn lantern arc is missing')
      const span = (frameBoxes[0].center - frameBoxes[9].center) / arcBox.width
      expect(span).toBeGreaterThan(0.8)
      expect(span).toBeLessThan(0.9)
      expect(frameBoxes[0].width).toBeLessThan(30)
      await expect(cards.nth(1).locator('[data-dawn-lamp="lit"]')).toHaveCount(9)
      await expect(cards.nth(2).locator('[data-dawn-lamp="lit"]')).toHaveCount(8)
      await arc.scrollIntoViewIfNeeded()
      await arc.evaluate((element) => {
        const recordFlash = (event: Event) => {
          if (
            !(event instanceof AnimationEvent) ||
            !event.animationName.startsWith('lantern-sputter')
          )
            return
          element.setAttribute('data-test-lantern-animation', event.animationName)
          element.removeEventListener('animationstart', recordFlash)
        }
        element.addEventListener('animationstart', recordFlash)
      })
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await expect(arc).toHaveAttribute('data-test-lantern-animation', /^lantern-sputter-/)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const button = posters.getByRole('button', { name: /Download|تنزيل/ }).first()
      await expect(button).toBeEnabled()
      await cards
        .first()
        .locator('header')
        .evaluate((header) => header.scrollIntoView({ block: 'start' }))
      await touchTarget(button)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      await capture(page, testInfo, `dawn-milestones-${language}`)
      const [gif] = await Promise.all([page.waitForEvent('download'), button.click()])
      expect(gif.suggestedFilename()).toBe('dawn-milestone-10.gif')
      await testInfo.attach(`lanterns-${language}`, {
        path: await gif.path(),
        contentType: 'image/gif',
      })
      await verifyDawnArches(page, testInfo, language)
    },
  )

  test(
    `notebook controls and a draft survive Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      const arabicStudent = 'طالب جمعة'
      const participants = Array.from({ length: 18 }, (_, index) => `Participant ${index}`)
      const { enrollments, events, students, teacher } = await mockSyntheticNotebook(page, {
        courses: [{ id: courseId, name: 'رجال الفجر', open: true }],
        names: ['أحمد', 'Omar', ...participants, arabicStudent],
      })
      const fatherName = ar ? 'والد تجريبي' : 'Sample Parent'
      students[1].fatherName = fatherName
      const customFlag = 'متابعة خاصة – Sample flag'
      await page.route('**/api/admin/student-flags?*', (route) => {
        const student = new URL(route.request().url()).searchParams.get('studentId')
        return route.fulfill({
          json: { flags: student === students[1].studentId ? ['card-printed', customFlag] : [] },
        })
      })
      events[0].receivedAt = new Date(Date.now() + 2 * 86_400_000).toISOString()
      const attendance = events[0].payload
      if (attendance.kind !== 'attendance') throw new Error('Expected synthetic attendance')
      for (let day = 1; day <= 6; day++) {
        const date = `2025-12-0${day}`
        events.push(
          ...enrollments.map(({ id, studentId }) =>
            makeEvent(teacher.name, { ...attendance, studentId, enrollmentId: id, date }),
          ),
        )
      }
      const arabicEnrollment = enrollments.at(-1)!
      events.push(
        makeEvent(teacher.name, {
          ...attendance,
          studentId: arabicEnrollment.studentId,
          enrollmentId: arabicEnrollment.id,
          status: 'excused',
        }),
      )
      await page.goto(`/?page=app&course=${courseId}`)
      const controls = page.locator('.dashboard-actions')
      await expect(controls).toBeVisible()
      if (ar) await clickAccountAction(page, 'العربية')
      await expect(page.locator('html')).toHaveAttribute('dir', ar ? 'rtl' : 'ltr')

      const nav = page.getByRole('navigation', { name: ar ? 'التنقل الرئيسي' : 'Main navigation' })
      const home = nav.getByRole('button', { name: ar ? 'الرئيسية' : 'Dashboard', exact: true })
      const homeBox = await touchTarget(home, 48)
      const rail = await nav.boundingBox()
      if (!rail) throw new Error('Missing navigation rail')
      expect(rail.width).toBeLessThanOrEqual(112)
      expect(ar ? homeBox.x > 400 : homeBox.x < 400).toBe(true)

      const studentsLink = nav.getByRole('button', {
        name: ar ? 'الطلاب' : 'Students',
        exact: true,
      })
      await studentsLink.tap()
      const rosterCount = page.locator('.roster-count')
      await expect(rosterCount).toHaveText(`${students.length} ${ar ? 'الطلاب' : 'Students'}`)
      await expect(rosterCount).toBeInViewport()
      await expect(page.locator('.workspace-count')).toHaveCount(0)
      const groups = page.getByRole('link', { name: ar ? 'حسب المجموعة' : 'By group' })
      await touchTarget(groups)
      const rosterRow = page.locator('.roster-students-table tbody tr').first()
      await expect(
        rosterRow.getByRole('img', { name: ar ? 'اسم المجموعة' : 'Group name', exact: true }),
      ).toBeVisible()
      const rosterCourses = rosterRow.locator('.roster-courses-mobile summary')
      const metadata = await rosterRow
        .locator('.roster-field')
        .evaluateAll((fields) => fields.map((field) => field.getBoundingClientRect().top))
      expect(new Set(metadata).size).toBe(1)
      await capture(page, testInfo, `students-${language}`)
      await rosterCourses.scrollIntoViewIfNeeded()
      await touchTarget(rosterCourses)
      await rosterCourses.tap()
      await expect(rosterRow.locator('.roster-course-badge:visible')).toHaveCount(1)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      await capture(page, testInfo, `students-courses-${language}`)
      await rosterCourses.tap()
      await groups.tap()
      await expect(groups).toHaveAttribute('aria-current', 'page')
      await expect(rosterCount).toBeInViewport()
      await home.tap()

      const attend = controls.getByRole('button', {
        name: ar ? 'تسجيل الحضور' : 'Take attendance',
        exact: true,
      })
      const add = controls.getByRole('button', {
        name: ar ? 'إضافة طالب' : 'Add student',
        exact: true,
      })
      const date = controls.locator('input[type="date"]')
      const [dateBox, attendBox] = await Promise.all([touchTarget(date), touchTarget(attend)])
      const sessionDay = await date.inputValue()
      expect(attendBox.y).toBeLessThan(dateBox.y + dateBox.height)
      expect(attendBox.y + attendBox.height).toBeGreaterThan(dateBox.y)
      await touchTarget(add)
      await attend.tap()

      const attendancePages = page.getByRole('navigation', {
        name: ar ? 'صفحات الحضور' : 'Attendance pages',
      })
      const session = attendancePages.getByRole('button', { name: ar ? 'الجلسة' : 'Session' })
      await expect(session).toHaveAttribute('aria-current', 'page')
      await expect(session).toHaveCSS('color', 'rgb(255, 247, 231)')
      await expect(page.getByRole('main')).toHaveCSS('background-image', /linear-gradient/)
      await touchTarget(session)
      await capture(page, testInfo, `dawn-attendance-${language}`)

      const qr = attendancePages.getByRole('link', { name: 'QR', exact: true })
      await touchTarget(qr)
      await qr.tap()
      await expect(qr).toHaveAttribute('aria-current', 'page')
      await expect(page.locator('.qr-toolbar')).toBeInViewport({ ratio: 0.99 })
      await capture(page, testInfo, `dawn-qr-${language}`)
      await session.tap()

      const search = page.getByRole('searchbox', { name: ar ? 'ابحث عن طالب' : 'Find a student' })
      await search.tap()
      await page.evaluate(() => window.scrollTo(0, 650))
      const firstMatch = page.getByRole('button', { name: participants[0], exact: true })
      await expect(firstMatch).not.toBeInViewport()
      await page.keyboard.insertText('Participant')
      await expect(firstMatch).toBeInViewport({ ratio: 1 })
      await expect(search).toBeFocused()
      await capture(page, testInfo, `attendance-search-${language}`)
      await page.getByRole('button', { name: ar ? 'مسح البحث' : 'Clear search' }).tap()
      await expect(search).toBeEmpty()
      await expect(page.locator('.attendance-session tbody tr').first()).toBeInViewport({
        ratio: 1,
      })
      await expect(search).toBeFocused()

      await search.pressSequentially('[lum')
      await expect(search).toHaveValue('[lum')
      await expect(page.getByRole('button', { name: arabicStudent, exact: true })).toBeInViewport()
      await expect(page.locator('.attendance-session tbody tr')).toHaveCount(1)
      await capture(page, testInfo, `attendance-keyboard-search-${language}`)
      await page.getByRole('button', { name: ar ? 'مسح البحث' : 'Clear search' }).tap()

      const row = page.getByRole('row').filter({ hasText: 'Omar' })
      const present = row.getByRole('button', { name: ar ? 'حاضر' : 'present', exact: true })
      await expect(row.getByRole('group').getByRole('button')).toHaveCount(1)
      await expect(
        row.getByRole('button', { name: ar ? /تصحيح العلامة/ : /Correct this mark/ }),
      ).toHaveCount(0)
      await present.scrollIntoViewIfNeeded()
      await touchTarget(present)
      await expect(present).toHaveAttribute('aria-pressed', 'false')
      await present.tap()
      await expect(present).toHaveAttribute('aria-pressed', 'true')
      await capture(page, testInfo, `attendance-${language}`)
      await expect(
        page.locator('[data-workspace-toast][data-kind="success"]:visible'),
      ).toBeVisible()
      await present.tap()
      await expect(present).toHaveAttribute('aria-pressed', 'false')

      await page.getByRole('button', { name: ar ? 'الملخص' : 'Summary', exact: true }).tap()
      await expect(page.locator('.summary-kpi-card')).toHaveCount(4)
      const trend = page.getByRole('region', {
        name: ar ? 'الحضور حسب التاريخ' : 'Attendance by date',
      })
      await expect(trend.getByRole('list')).toHaveCount(1)
      await expect(trend.getByRole('listitem')).toHaveCount(7)
      const breakdownButton = trend.getByRole('button', {
        name: ar ? 'التفصيل' : 'Breakdown',
        exact: true,
      })
      await trend.evaluate((element) => element.scrollIntoView({ block: 'center' }))
      await touchTarget(breakdownButton)
      await breakdownButton.tap()
      await expect(trend.locator('.summary-trend-legend')).toBeVisible()
      const downloadBreakdown = trend.getByRole('button', {
        name: ar
          ? 'تنزيل تفصيل الحضور حسب التاريخ كصورة PNG'
          : 'Download attendance breakdown by date as PNG',
      })
      await touchTarget(downloadBreakdown)
      const [png] = await Promise.all([page.waitForEvent('download'), downloadBreakdown.tap()])
      expect(png.suggestedFilename()).toBe('attendance-by-date-breakdown.png')
      await png.saveAs(testInfo.outputPath('breakdown.png'))
      await capture(page, testInfo, `attendance-by-date-${language}`)
      const histogram = page.getByRole('region', {
        name: ar ? 'الحضور حسب عدد الأيام' : 'Attendance by days present',
      })
      const buckets = histogram.getByRole('listitem')
      await expect(buckets).toHaveCount(7)
      await expect(buckets.first()).toHaveAccessibleName(
        ar ? 'أيام الحضور: 7، عدد الطلاب: 1' : 'Days present: 7, students: 1',
      )
      await expect(buckets.nth(1)).toHaveAccessibleName(
        ar ? 'أيام الحضور: 6، عدد الطلاب: 20' : 'Days present: 6, students: 20',
      )
      await histogram.evaluate((element) => element.scrollIntoView({ block: 'center' }))
      await expect(histogram).toBeInViewport({ ratio: 0.9 })
      await touchTarget(
        histogram.getByRole('button', {
          name: ar
            ? 'تنزيل الحضور حسب عدد الأيام كصورة PNG'
            : 'Download attendance by days present as PNG',
        }),
      )
      await buckets.first().getByRole('button').tap()
      const bucketChip = page.getByRole('button', {
        name: ar ? 'أيام الحضور: 7' : 'Days present: 7',
        exact: true,
      })
      await bucketChip.scrollIntoViewIfNeeded()
      await expect(bucketChip).toBeVisible()
      await touchTarget(bucketChip)
      await bucketChip.tap()
      await expect(bucketChip).toHaveCount(0)
      await histogram.evaluate((element) => element.scrollIntoView({ block: 'center' }))
      await capture(page, testInfo, `attendance-histogram-${language}`)
      const weekdays = page.getByRole('region', {
        name: ar ? 'الحضور حسب أيام الأسبوع' : 'Attendance by weekday',
      })
      await weekdays.evaluate((element) => element.scrollIntoView({ block: 'center' }))
      const fullDay = ar ? 'السبت' : 'Saturday'
      const day = weekdays.getByRole('button', { name: new RegExp(`^${fullDay} ·`) })
      await touchTarget(day)
      await day.tap()
      const dayDetails = page.getByRole('dialog', { name: fullDay, exact: true })
      await expect(dayDetails).toBeInViewport()
      await expect(dayDetails.getByText(fullDay, { exact: true })).toBeVisible()
      await capture(page, testInfo, `attendance-weekday-${language}`)
      await day.tap()
      await expect(dayDetails).toBeHidden()
      const recordingChart = page.getByRole('region', {
        name: ar ? 'الحضور حسب وقت التسجيل' : 'Attendance by recording time',
      })
      await expect(
        recordingChart.getByText(ar ? /الوسيط \d{2}:\d{2}/ : /Median \d{2}:\d{2}/),
      ).toBeVisible()
      await recordingChart.evaluate((element) => element.scrollIntoView({ block: 'center' }))
      const picker = recordingChart.getByLabel(ar ? 'يوم الجلسة' : 'Session day')
      await picker.scrollIntoViewIfNeeded()
      await touchTarget(picker)
      const minutes = recordingChart.getByRole('table')
      const recorded = minutes.getByRole('button').first()
      await expect(recorded).toContainText(/\d{2}:\d{2}–\d{2}:\d{2}/)
      await recorded.scrollIntoViewIfNeeded()
      await touchTarget(recorded)
      await recorded.tap()
      await expect(recorded).toHaveAttribute('aria-expanded', 'true')
      await expect(minutes.getByRole('heading', { name: /^\d{2}:\d{2}$/ })).toBeInViewport()
      await expect(minutes.getByText('أحمد', { exact: true })).toBeInViewport()
      await capture(page, testInfo, `attendance-recording-time-${language}`)
      const summaryTable = page.locator('.summary-table')
      await summaryTable.scrollIntoViewIfNeeded()
      await expect(summaryTable.locator('thead')).toBeVisible()
      expect(
        await summaryTable.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
      ).toBe(true)
      expect(
        await summaryTable.locator('tbody td').evaluateAll(
          (cells) =>
            cells.filter((cell) => {
              const content = getComputedStyle(cell, '::before').content
              return content !== 'none' && content !== 'normal' && content !== '""'
            }).length,
        ),
      ).toBe(0)
      await capture(page, testInfo, `summary-table-${language}`)

      await page.getByRole('button', { name: ar ? 'الطلاب' : 'Students', exact: true }).tap()
      await page.getByRole('link', { name: ar ? 'الكل' : 'All', exact: true }).tap()
      const rosterTable = page.locator('.roster-students-table')
      await expect(rosterTable).toBeVisible()
      expect(
        await rosterTable.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
      ).toBe(true)
      expect(
        await rosterTable.locator('tbody td').evaluateAll(
          (cells) =>
            cells.filter((cell) => {
              const content = getComputedStyle(cell, '::before').content
              return content !== 'none' && content !== 'normal' && content !== '""'
            }).length,
        ),
      ).toBe(0)
      await capture(page, testInfo, `roster-table-${language}`)
      await page.getByRole('button', { name: ar ? 'الحضور' : 'Attendance', exact: true }).tap()

      await page.getByRole('link', { name: 'QR', exact: true }).tap()
      const start = page.getByRole('button', { name: ar ? 'الماسح' : 'Scanner', exact: true })
      await start.scrollIntoViewIfNeeded()
      await touchTarget(start)
      await expect(page.getByRole('region', { name: ar ? 'المحطات' : 'Stations' })).toBeVisible()
      await capture(page, testInfo, `qr-stations-${language}`)

      await home.tap()
      await expect(controls).toBeVisible()
      await page.evaluate(() => scrollTo(0, 0))
      const followup = page.locator('.dashboard-followups').getByRole('button', { name: 'Omar' })
      await touchTarget(followup)
      const count = page.locator('.dashboard-followup-heading strong').first()
      await expect(count).toBeInViewport()
      const recentDates = page.locator('.dashboard-strip time')
      await expect(recentDates.first()).toBeVisible()
      expect(
        await recentDates.evaluateAll((dates) =>
          dates.every((date) => {
            const label = date.getBoundingClientRect()
            const card = date.parentElement?.getBoundingClientRect()
            return card && label.left >= card.left && label.right <= card.right
          }),
        ),
      ).toBe(true)
      expect(
        await count.evaluate((element) => {
          const { left, right, top, height } = element.getBoundingClientRect()
          return [left + 1, right - 1].every((x) =>
            element.contains(document.elementFromPoint(x, top + height / 2)),
          )
        }),
      ).toBe(true)
      await capture(page, testInfo, `dashboard-${language}`)
      await followup.tap()
      const profile = page.locator('.student-detail-profile')
      await expect(profile.getByText(ar ? /^اسم الأب/ : /^Father’s name/)).toBeVisible()
      const father = profile.getByText(fatherName, { exact: true })
      const flags = page.getByRole('region', { name: ar ? 'علامات الطالب' : 'Student flags' })
      await expect(
        flags.getByText(ar ? 'طُبعت البطاقة' : 'Card printed', { exact: true }),
      ).toBeVisible()
      await expect(flags.getByText(customFlag, { exact: true })).toBeVisible()
      await father.scrollIntoViewIfNeeded()
      await expect(father).toBeInViewport()
      await capture(page, testInfo, `student-information-${language}`)
      await flags.scrollIntoViewIfNeeded()
      await capture(page, testInfo, `student-flags-${language}`)
      const history = page.getByRole('region', {
        name: ar ? 'سجل الحضور' : 'Attendance history',
      })
      const sessionMark = history
        .getByRole('table')
        .getByRole('button')
        .filter({ has: page.locator(`time[datetime="${sessionDay}"]`) })
      const previousMonth = history.getByRole('button', {
        name: ar ? 'الشهر السابق' : 'Previous month',
      })
      const nextMonth = history.getByRole('button', {
        name: ar ? 'الشهر التالي' : 'Next month',
      })
      await expect(sessionMark).toHaveAccessibleName(ar ? /غائب/ : /absent/i)
      await previousMonth.evaluate((control) => control.scrollIntoView({ block: 'start' }))
      await touchTarget(previousMonth)
      await touchTarget(nextMonth)
      await capture(page, testInfo, `student-attendance-calendar-${language}`)
      await previousMonth.tap()
      await expect(sessionMark).toHaveCount(0)
      await nextMonth.tap()
      await expect(sessionMark).toHaveAttribute('aria-pressed', 'true')
      await page.getByRole('button', { name: ar ? 'إضافة ملاحظة' : 'Add note', exact: true }).tap()
      const note = page.getByRole('textbox', { name: ar ? 'الملاحظة' : 'Note', exact: true })
      await note.fill('Synthetic draft مسودة تجريبية')
      await page.setViewportSize({ width: 360, height: 800 })
      await expect(note).toHaveValue('Synthetic draft مسودة تجريبية')
      await page.setViewportSize({ width: 800, height: 360 })
      await expect(note).toHaveValue('Synthetic draft مسودة تجريبية')
      const save = page.getByRole('button', {
        name: ar ? 'حفظ الملاحظة' : 'Save note',
        exact: true,
      })
      await save.scrollIntoViewIfNeeded()
      await touchTarget(save)
      await capture(page, testInfo, `note-editor-${language}`)
      await save.tap()
      await expect(page.getByText('Synthetic draft مسودة تجريبية', { exact: true })).toBeVisible()
    },
  )

  test(
    `enroll an existing student and mark Present in Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      await verifyAttendanceEnrollment(page, testInfo, language)
    },
  )

  test(
    `Session ranks enrolled students by attendance and keeps walk-ins last in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      const regularName = ar ? 'نور عابد' : 'Nour Abed'
      const otherName = ar ? 'أمل سعيد' : 'Amal Said'
      const walkInName = ar ? 'نور' : 'Nour'
      const courses = [
        {
          id: courseId,
          name: ar ? 'الدورة التجريبية' : 'Synthetic course',
          open: true,
          requiresEnrollment: false,
        },
      ]
      const { enrollments } = await mockSyntheticNotebook(page, {
        courses,
        names: [regularName, walkInName, otherName],
        role: 'teacher',
      })
      enrollments[1].provisional = true
      await page.addInitScript(
        (value) => localStorage.setItem('halaqa-language-preference', value),
        language,
      )
      await page.goto(`/?page=app&tab=attendance&course=${courseId}`)
      const list = page.getByRole('region', { name: ar ? 'قائمة الحضور' : 'Attendance list' })
      const names = list.locator('.student-name-link')
      await expect(names).toHaveText([regularName, otherName])
      await names.last().scrollIntoViewIfNeeded()
      await expect(names.first()).toBeInViewport()
      await capture(page, testInfo, `attendance-count-order-${language}`)
      const search = page.getByRole('searchbox', { name: ar ? 'ابحث عن طالب' : 'Find a student' })
      await search.fill(walkInName)
      await expect(names).toHaveText([regularName, walkInName])
      const present = list
        .getByRole('row')
        .last()
        .getByRole('button', {
          name: ar ? 'حاضر' : 'present',
          exact: true,
        })
      await present.scrollIntoViewIfNeeded()
      await touchTarget(present)
      await capture(page, testInfo, `attendance-walk-ins-${language}`)
    },
  )

  test(
    `station link, history and review controls fit Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      await mockSyntheticNotebook(page, { role: 'administrator' })
      await page.addInitScript(
        (locale) => localStorage.setItem('halaqa-language-preference', locale),
        language,
      )
      const sessionsPath = '/api/attendance/qr/sessions'
      const station = {
        sessionId: '4d184490-978f-47dd-ac83-07433ec313f0',
        name: ar ? 'محطة المدخل الجانبي للقاعة' : 'Side entrance to the main hall',
        enabled: true,
        autoApprove: false,
        paired: true,
        ended: false,
        expiresAt: '2099-01-01T00:00:00.000Z',
      }
      await page.route(
        (url) => url.pathname === sessionsPath,
        (route) => route.fulfill({ json: { stations: [station] } }),
      )
      await page.route(`**${sessionsPath}/${station.sessionId}/station`, (route) => {
        const action = z
          .discriminatedUnion('action', [
            z.object({ action: z.literal('get_link') }),
            z.object({ action: z.literal('set_auto_approve'), autoApprove: z.boolean() }),
          ])
          .parse(route.request().postDataJSON())
        if (action.action === 'set_auto_approve') {
          station.autoApprove = action.autoApprove
          return route.fulfill({ json: station })
        }
        return route.fulfill({ json: { ...station, magicCode: 'L'.repeat(43) } })
      })
      await page.route(`**${sessionsPath}/${station.sessionId}/activity`, (route) =>
        route.fulfill({
          json: {
            entries: [
              {
                id: '1',
                at: '2026-12-01T04:30:00.000Z',
                date: '2026-12-01',
                kind: 'saved',
                autoApproved: true,
                studentName: ar ? 'أحمد' : 'Omar',
              },
            ],
            nextBefore: null,
          },
        }),
      )
      const studentName = ar ? 'طالب تجريبي من المجموعة الثانية' : 'Synthetic student in group two'
      await page.route(`**${sessionsPath}/${station.sessionId}/review`, (route) => {
        expect(route.request().method()).toBe('GET')
        return route.fulfill({
          json: {
            entries: [{ id: '2', at: '2026-12-01T04:30:00.000Z', date: '2026-12-01', studentName }],
            nextBefore: null,
            through: '2',
            pendingCount: 1,
          },
        })
      })
      await page.goto(`/?page=app&tab=attendance&course=${courseId}`)
      await page.getByRole('link', { name: 'QR', exact: true }).tap()
      const row = page.getByRole('listitem', { name: station.name, exact: true })
      const link = row.getByRole('button', {
        name: ar ? 'رابط المحطة' : 'Station link',
        exact: true,
      })
      const history = row.getByRole('button', {
        name: ar ? 'نشاط المحطة' : 'Station activity',
        exact: true,
      })
      const reviewLabel = ar ? 'مراجعة الحضور' : 'Review attendance'
      const reviewTrigger = row.getByRole('button', { name: reviewLabel, exact: true })
      const autoApprove = row.getByRole('switch', {
        name: ar ? 'اعتماد المسح تلقائيًا' : 'Auto-approve scans',
        exact: true,
      })
      await autoApprove.scrollIntoViewIfNeeded()
      await touchTarget(autoApprove)
      await expect(autoApprove).not.toBeChecked()
      await autoApprove.tap()
      await expect(autoApprove).toBeChecked()
      await link.scrollIntoViewIfNeeded()
      await touchTarget(link)
      await touchTarget(history)
      await touchTarget(reviewTrigger)
      await capture(page, testInfo, `station-control-row-${language}`)
      await link.tap()
      const copy = page.getByRole('button', { name: ar ? 'نسخ رابط المحطة' : 'Copy station link' })
      await copy.scrollIntoViewIfNeeded()
      await touchTarget(copy)
      await capture(page, testInfo, `station-link-dialog-${language}`)
      await page.keyboard.press('Escape')
      await history.tap()
      const activity = page.getByRole('dialog')
      await expect(activity.getByText(ar ? 'أحمد' : 'Omar', { exact: true })).toBeVisible()
      await expect(
        activity.getByText(ar ? 'تم اعتماد الحضور تلقائيًا' : 'Attendance auto-approved', {
          exact: true,
        }),
      ).toBeVisible()
      const refresh = activity.getByRole('button', {
        name: ar ? 'تحديث النشاط' : 'Refresh activity',
      })
      await touchTarget(refresh)
      await capture(page, testInfo, `station-history-dialog-${language}`)
      await page.keyboard.press('Escape')
      await reviewTrigger.tap()
      const review = page.getByRole('dialog', { name: reviewLabel })
      await expect(review.getByText(studentName, { exact: true })).toBeVisible()
      const approve = review.getByRole('button', { name: ar ? 'موافقة' : 'Approve', exact: true })
      const reject = review.getByRole('button', { name: ar ? 'رفض' : 'Reject', exact: true })
      const approveAll = review.getByRole('button', {
        name: ar ? 'الموافقة على الكل' : 'Approve all',
        exact: true,
      })
      const rejectAll = review.getByRole('button', {
        name: ar ? 'رفض الكل' : 'Reject all',
        exact: true,
      })
      for (const control of [approve, reject, approveAll, rejectAll]) {
        await control.scrollIntoViewIfNeeded()
        await touchTarget(control)
      }
      await capture(page, testInfo, `station-review-dialog-${language}`)
      await rejectAll.tap()
      const confirm = page.getByRole('button', { name: ar ? 'تأكيد الرفض' : 'Confirm rejection' })
      await confirm.scrollIntoViewIfNeeded()
      await touchTarget(confirm)
      await capture(page, testInfo, `station-review-confirmation-${language}`)
      const cancel = page.getByRole('button', { name: ar ? 'إلغاء' : 'Cancel', exact: true })
      await cancel.scrollIntoViewIfNeeded()
      await touchTarget(cancel)
      await cancel.tap()
      await expect(confirm).toBeHidden()
      await expect(review.getByText(studentName, { exact: true })).toBeVisible()
    },
  )

  test(
    `station progress and install controls fit Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      const theme = ar ? 'dark' : 'light'
      await page.emulateMedia({ colorScheme: theme })
      await page.addInitScript((locale) => {
        localStorage.setItem('halaqa-language-preference', locale)
        localStorage.setItem('halaqa-theme', 'system')
      }, language)
      const currentName = ar ? 'محطة المدخل الجانبي للقاعة' : 'Side entrance to the main hall'
      const secondName = ar ? 'محطة بوابة المدرسة' : 'School gate station'
      await page.route('**/attendance-station/status', (route) =>
        route.fulfill({
          json: {
            courseName: ar ? 'دورة تجريبية' : 'Synthetic course',
            date: '2099-01-01',
            enabled: false,
            expiresAt: '2099-01-01T04:00:00.000Z',
            name: currentName,
            nextSequence: 1,
            pairingId: 'A'.repeat(43),
          },
        }),
      )
      await page.route('**/attendance-station/progress', (route) =>
        route.fulfill({
          json: {
            today: 24,
            yesterday: 19,
            rank: 1,
            rankedStations: 2,
            competition: {
              today: '2099-01-01',
              yesterday: '2098-12-31',
              stations: [
                {
                  name: currentName,
                  active: true,
                  current: true,
                  today: 24,
                  yesterday: 19,
                  total: 43,
                  todayRank: 1,
                  yesterdayRank: 1,
                  totalRank: 1,
                },
                {
                  name: secondName,
                  active: true,
                  today: 10,
                  yesterday: 12,
                  total: 22,
                  todayRank: 2,
                  yesterdayRank: 2,
                  totalRank: 2,
                },
              ],
            },
          },
        }),
      )
      await page.goto('/attendance-station')
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      const progressLabel = ar ? 'تقدّم المحطة' : 'Station progress'
      const progress = page.getByRole('button', { name: progressLabel, exact: true })
      await progress.scrollIntoViewIfNeeded()
      await touchTarget(progress)
      await progress.tap()
      const dashboard = page.getByRole('dialog', { name: progressLabel })
      await expect(
        dashboard.getByText(ar ? 'المركز الأول اليوم' : 'First place today'),
      ).toBeVisible()
      await expect(dashboard.locator('dl dd')).toHaveText(ar ? ['٢٤', '١٩'] : ['24', '19'])
      const chart = dashboard.getByRole('region', {
        name: ar ? 'منافسة المحطات' : 'Station competition',
      })
      const current = chart.locator('li[data-current="true"]')
      await expect(chart).toBeVisible()
      await expect(current.getByText(currentName, { exact: true })).toBeVisible()
      await expect(
        current.getByText(ar ? 'هذه المحطة' : 'This station', { exact: true }),
      ).toBeVisible()
      await expect(chart.getByText(secondName, { exact: true })).toBeVisible()
      const expectNoOverflow = async () => {
        for (const element of [dashboard, chart]) {
          expect(
            await element.evaluate(({ scrollWidth, clientWidth }) => scrollWidth - clientWidth),
          ).toBeLessThanOrEqual(0)
        }
      }
      await expectNoOverflow()
      const close = dashboard.getByRole('button', { name: ar ? 'إغلاق' : 'Close', exact: true })
      await touchTarget(close)
      await capture(page, testInfo, `station-progress-${language}`)
      const lastStation = chart.getByText(secondName, { exact: true })
      await lastStation.scrollIntoViewIfNeeded()
      await expect(lastStation).toBeInViewport()
      await touchTarget(close)
      await capture(page, testInfo, `station-competition-${language}`)
      const alternateTheme = ar ? 'light' : 'dark'
      await page.emulateMedia({ colorScheme: alternateTheme })
      await expect(page.locator('html')).toHaveAttribute('data-theme', alternateTheme)
      await expectNoOverflow()
      await capture(page, testInfo, `station-competition-${language}-${alternateTheme}`)
      await close.tap()
      const install = page.getByRole('button', {
        name: ar ? 'تثبيت المحطة' : 'Install station',
        exact: true,
      })
      await install.scrollIntoViewIfNeeded()
      await touchTarget(install)
      await capture(page, testInfo, `station-install-${language}`)
    },
  )

  test(
    `explicit QR card selection fits Android landscape in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      const { students } = await mockSyntheticNotebook(page)
      await page.addInitScript(
        (locale) => localStorage.setItem('halaqa-language-preference', locale),
        language,
      )
      await page.route('**/api/admin/qr-cards/status', (route) => {
        expect(route.request().postDataJSON().language).toBe(language)
        return route.fulfill({
          json: {
            students: students.map((student, index) => ({
              studentId: student.studentId,
              displayName: student.name,
              active: true,
              presentDays: 1,
              cardPrinted: index === 1,
              hasQrToken: index === 1,
              inactiveTwinHasCard: index === 0,
            })),
          },
        })
      })
      await page.route('**/api/admin/qr-cards/export', (route) => {
        const [selected] = students
        expect(route.request().postDataJSON()).toEqual({ studentIds: [selected.studentId] })
        return route.fulfill({
          json: {
            cards: [
              {
                studentId: selected.studentId,
                name: ar
                  ? 'طالب تجريبي طويل الاسم للتأكد من ملاءمة النص'
                  : 'Synthetic Alexander Montgomery',
                qr: 'ABQ1.AAAAAAAAAAAAAAAAAAAAAA',
                revision: '1',
              },
            ],
          },
        })
      })
      await page.goto('/?page=app&view=settings&settingsSection=qr-cards')
      await expect(page.locator('html')).toHaveAttribute('dir', ar ? 'rtl' : 'ltr')
      const scope = page.getByRole('combobox', { name: ar ? 'الطلاب' : 'Students', exact: true })
      await expect(scope).toHaveValue('selection')
      const course = page.getByRole('combobox', { name: ar ? 'الدورة' : 'Course', exact: true })
      await course.scrollIntoViewIfNeeded()
      await touchTarget(course)
      await capture(page, testInfo, `qr-card-filters-${language}`)
      await page.getByRole('button', { name: ar ? /^الكل/ : /^All \d/ }).tap()
      const selectAll = page.getByRole('button', {
        name: ar ? 'تحديد كل النتائج' : 'Select all filtered',
      })
      await selectAll.scrollIntoViewIfNeeded()
      await touchTarget(selectAll)
      await selectAll.tap()
      const student = page.getByRole('checkbox', { name: 'Omar', exact: true })
      await expect(student).toBeChecked()
      const row = page.locator('label').filter({ has: student })
      await row.scrollIntoViewIfNeeded()
      await touchTarget(row)
      await row.tap()
      await expect(student).not.toBeChecked()
      await capture(page, testInfo, `qr-card-selection-${language}`)
      const download = page.getByRole('button', { name: ar ? 'تنزيل PDF' : 'Download PDF' })
      await download.scrollIntoViewIfNeeded()
      await touchTarget(download)
      await expect(download).toBeEnabled()
      const layout = page.getByRole('combobox', { name: ar ? 'تخطيط PDF' : 'PDF layout' })
      await expect(layout).toHaveAccessibleDescription(ar ? /تتلاصق البطاقات/ : /edge to edge/)
      const printOptions = page.getByText(ar ? 'خيارات المطبعة' : 'Print shop options', {
        exact: true,
      })
      await printOptions.tap()
      const bleed = page.getByRole('combobox', { name: ar ? 'امتداد الخلفية للقص' : 'Bleed' })
      await expect(bleed).toHaveValue('0')
      await bleed.scrollIntoViewIfNeeded()
      await touchTarget(bleed)
      await capture(page, testInfo, `qr-card-print-options-${language}`)
      await layout.selectOption('card')
      await download.scrollIntoViewIfNeeded()
      const [file] = await Promise.all([page.waitForEvent('download'), download.tap()])
      const confirm = page.getByRole('button', { name: ar ? 'تأكيد الطباعة' : 'Mark as printed' })
      await confirm.scrollIntoViewIfNeeded()
      await touchTarget(confirm)
      await capture(page, testInfo, `qr-print-confirmation-${language}`)
      await testInfo.attach(`synthetic-wallet-card-${language}`, {
        path: await file.path(),
        contentType: 'application/pdf',
      })
    },
  )

  test(
    `course controls fit a shorter Android landscape window in ${language}`,
    { tag: '@landscape' },
    async ({ page }, testInfo) => {
      await mockSyntheticNotebook(page)
      await page.goto('/?page=app&view=courses')
      await expect(page.locator('.course-list-table').getByText('Synthetic course')).toBeVisible()
      if (ar) await clickAccountAction(page, 'العربية')
      const personal = page.getByLabel(ar ? 'دورتي الافتراضية' : 'My default', { exact: true })
      const global = page.getByLabel(ar ? 'الدورة الافتراضية للجميع' : 'Global default', {
        exact: true,
      })
      await expect(personal).toHaveValue(courseId)
      await expect(global).toHaveValue('')
      await global.scrollIntoViewIfNeeded()
      await touchTarget(personal)
      await touchTarget(global)
      await capture(page, testInfo, `course-defaults-${language}`)

      await page.setViewportSize({ width: 640, height: 300 })
      const sortLabel = ar ? 'خيارات الفرز' : 'Sort options'
      const sort = page.getByRole('button', { name: sortLabel, exact: true })
      await sort.scrollIntoViewIfNeeded()
      await touchTarget(sort)
      await sort.tap()
      const dialog = page.getByRole('dialog', { name: sortLabel })
      await expect(dialog).toBeInViewport({ ratio: 0.99 })
      await capture(page, testInfo, `course-sort-${language}`)
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await expect(sort).toBeFocused()

      const create = page.getByRole('button', { name: ar ? 'إنشاء دورة' : 'Create course' })
      await create.scrollIntoViewIfNeeded()
      await touchTarget(create)
      await create.tap()
      await expect(page).toHaveURL(/courseView=create/)
      await expect(
        page.getByRole('heading', { name: ar ? 'إنشاء دورة' : 'Create course' }),
      ).toBeVisible()
      await capture(page, testInfo, `course-form-${language}`)
    },
  )
}

for (const ar of [false, true])
  test(`individual surah recording @landscape ${ar ? 'Arabic' : 'English'}`, async ({
    page,
  }, info) => verifyMemorization(page, info, ar))
