import { expect, test } from '@playwright/test'
import { mockSiteMessages } from './siteMessagesFixture'

test.use({ trace: 'off' })
for (const lang of ['en', 'ar'] as const) {
  test(
    'primary contact requires permission before sending ' + lang,
    { tag: '@offline' },
    async ({ page, context }) => {
      const ar = lang === 'ar'
      const { learner } = await mockSiteMessages(page, lang)
      const course = '00000000-0000-4000-8000-000000000033'
      await page.route('**/api/messages/whatsapp', (route) =>
        route.fulfill({
          json: {
            course,
            courses: [{ id: course, name: 'Winter' }],
            activity: [],
            absent: [learner.peerId],
            people: [
              {
                studentId: learner.peerId,
                name: learner.peerName,
                roster: 'Al Fajr',
                groupId: null,
                groupName: '',
                contacts: [
                  {
                    field: 'primary',
                    relationship: 'mother',
                    phone: '+12025550123',
                    language: lang,
                    shared: false,
                    blocked: false,
                    revision: course,
                    purposes: [],
                  },
                  {
                    field: 'father',
                    relationship: 'father',
                    phone: '+12025550124',
                    language: lang,
                    shared: false,
                    blocked: false,
                    revision: course,
                    purposes: ['absence'],
                  },
                ],
              },
            ],
          },
        }),
      )
      await page.goto('/?page=app&view=messages')
      await page.getByRole('button', { name: ar ? 'واتساب' : 'WhatsApp', exact: true }).click()
      const ui = page.locator('.outreach')
      await ui.getByText(ar ? 'مراجعة الغياب' : 'Review absences', { exact: true }).click()
      await ui.getByText(learner.peerName, { exact: true }).click()
      await expect(
        ui.getByRole('button', { name: /Mother.*Primary|الأم.*الأساسي/ }),
      ).toHaveAttribute('aria-pressed', 'true')
      await expect(ui.getByText(ar ? 'يحتاج إلى مراجعة' : 'Needs review')).toBeVisible()
      await expect(ui.getByText(ar ? 'نسخ الرسالة للإرسال' : 'Copy message to send')).toHaveCount(0)
      await ui.getByRole('button', { name: /Father|الأب/ }).click()
      await expect(ui.getByText(ar ? 'نسخ الرسالة للإرسال' : 'Copy message to send')).toBeVisible()
      await context.setOffline(true)
      await expect(ui).toHaveCount(0)
    },
  )
  test(
    'Switch courses inside WhatsApp Community ' + lang,
    { tag: ['@landscape', '@offline'] },
    async ({ page, context }) => {
      const ar = lang === 'ar'
      await mockSiteMessages(page, lang, 'administrator')
      const first = '00000000-0000-4000-8000-000000000033'
      const linked = '00000000-0000-4000-8000-000000000034'
      await page.route('**/api/messages/whatsapp', (route) =>
        route.fulfill({
          json: {
            course: route.request().postDataJSON().course === linked ? linked : first,
            courses: [
              { id: first, name: 'Winter' },
              { id: linked, name: 'Summer' },
            ],
            people: [],
            activity: [],
            absent: [],
          },
        }),
      )
      await page.route('**/api/admin/whatsapp', (route) =>
        route.fulfill({
          json:
            route.request().postDataJSON().courseId === linked
              ? { phase: 'ready', snapshot: { groups: [] } }
              : { phase: 'other' },
        }),
      )
      await page.goto('/?page=app&view=messages&messageView=whatsapp')
      const ui = page.locator('.outreach')
      await ui.getByText(ar ? 'المجتمع' : 'Community', { exact: true }).click()
      await expect(
        ui.getByText(ar ? /اختر الدورة المرتبطة/ : /Choose the course linked/),
      ).toBeVisible()
      await ui.getByRole('combobox', { name: ar ? 'الدورة' : 'Course' }).selectOption(linked)
      await expect(ui.locator('.wa-nav')).toBeVisible()
      await expect(page).toHaveURL(new RegExp('waCourse=' + linked))
      await context.setOffline(true)
      await expect(ui).toHaveCount(0)
    },
  )
  test(
    'Link a WhatsApp number from Messages ' + lang,
    { tag: ['@landscape', '@offline'] },
    async ({ page, context }, info) => {
      const ar = lang === 'ar'
      const { learner } = await mockSiteMessages(page, lang, 'administrator')
      const course = '00000000-0000-4000-8000-000000000033'
      const phone = '+12025550129'
      const second = '+12025550128'
      const newcomer = '00000000-0000-4000-8000-000000000044'
      const group = '00000000-0000-4000-8000-000000000055'
      const writes: string[] = []
      let saved = false
      for (const path of [
        'admin/enrollments/membership',
        'groups/enrollments',
        'admin/google-contact',
      ]) {
        await page.route('**/api/' + path, (route) => {
          const body = route.request().postDataJSON()
          if (path === 'groups/enrollments')
            expect(body).toEqual({ courseId: course, studentIds: [newcomer], groupId: group })
          else if (path === 'admin/google-contact')
            expect(body).toEqual({
              studentId: newcomer,
              phone: second,
              account: 'office@example.org',
            })
          else expect(body).toMatchObject({ courseId: course, studentId: newcomer, active: true })
          writes.push(path)
          return route.fulfill({ json: { saved: true } })
        })
      }
      await page.route('**/api/messages/whatsapp', (route) =>
        route.fulfill({
          json: {
            course,
            courses: [{ id: course, name: 'Winter' }],
            activity: [],
            absent: [],
            people: [
              {
                studentId: learner.peerId,
                name: learner.peerName,
                roster: 'Al Fajr',
                groupId: null,
                groupName: '',
                contacts: saved
                  ? [
                      {
                        field: 'primary',
                        phone,
                        language: lang,
                        shared: false,
                        blocked: false,
                        revision: course,
                        purposes: [],
                      },
                    ]
                  : [],
              },
            ],
          },
        }),
      )
      await page.route('**/api/admin/whatsapp', (route) =>
        route.fulfill({
          json: {
            account: 'office@example.org',
            students: [
              {
                studentId: newcomer,
                name: ar ? 'أحمد جديد' : 'Sample New Student',
                nameQualifier: null,
                groupName: 'Morning',
                whatsapp: null,
                enrollmentId: null,
                enrolled: false,
                groupId: null,
              },
            ],
            groups: [{ id: group, name: 'Evening' }],
            phase: 'ready',
            owner: true,
            fresh: false,
            snapshot: {
              groups: [{ id: 'one', name: 'Community', phones: [phone, second], hidden: 0 }],
            },
          },
        }),
      )
      await page.route('**/api/student/sync', (route) => {
        const { operation } = route.request().postDataJSON()
        if (operation.studentId === newcomer) {
          expect(operation.changes).toEqual({ whatsapp: second })
          return route.fulfill({
            json: {
              id: operation.id,
              kind: 'saved',
              currentWhatsapp: second,
              profile: {
                firstName: 'New',
                lastName: 'Student',
                whatsapp: second,
                location: null,
                birthYear: null,
              },
            },
          })
        }
        expect(operation.studentId).toBe(learner.peerId)
        expect(operation.changes).toEqual({ whatsapp: phone })
        expect(operation.expected).toEqual({ whatsapp: null })
        saved = true
        return route.fulfill({
          json: {
            id: operation.id,
            kind: 'saved',
            currentWhatsapp: phone,
            profile: {
              firstName: learner.peerName,
              lastName: '',
              whatsapp: phone,
              location: null,
              birthYear: null,
            },
          },
        })
      })
      await page.goto('/?page=app&view=messages&messageView=whatsapp')
      const ui = page.locator('.outreach')
      await ui.getByText(ar ? 'المجتمع' : 'Community', { exact: true }).click()
      const assign = ui.getByRole('button', {
        name: (ar ? 'ربط بطالب ' : 'Assign to student ') + phone,
      })
      await expect(assign).toBeVisible()
      const lists = ui.locator('.wa-lists')
      const width = await page.locator('.messages-main').evaluate((el) => el.clientWidth)
      expect(await lists.evaluate((el) => el.clientWidth)).toBeGreaterThan(width * 0.9)
      expect(await ui.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await info.attach('comparison', { body: await page.screenshot(), contentType: 'image/png' })
      await assign.click()
      await ui.getByRole('button', { name: ar ? 'إلغاء' : 'Cancel', exact: true }).click()
      expect(saved).toBe(false)
      await assign.click()
      await ui.getByRole('button', { name: /Al Fajr/ }).click()
      await ui.getByRole('group').getByRole('combobox').selectOption('whatsapp')
      await ui.getByRole('button', { name: ar ? 'حفظ الرقم' : 'Save number' }).click()
      await expect(ui.getByRole('progressbar')).toHaveAttribute('value', '1')
      const root = page.locator('html')
      const original = await root.evaluate(({ dataset }) => ({
        palette: dataset.palette,
        theme: dataset.theme,
      }))
      const refresh = ui.getByRole('button', { name: ar ? 'تحديث العضوية' : 'Refresh membership' })
      const current = ui.locator('nav [aria-current="page"]')
      for (const palette of ['olive', 'tile-blue']) {
        for (const theme of ['light', 'dark']) {
          const colors = await root.evaluate(
            (el, selection) => {
              Object.assign(el.dataset, selection)
              const sample = document.createElement('span')
              sample.style.color = 'var(--dark-accent, var(--site-primary))'
              sample.style.backgroundColor = 'var(--dark-primary, var(--site-primary))'
              document.body.append(sample)
              const { color, backgroundColor } = getComputedStyle(sample)
              sample.remove()
              return { color, backgroundColor }
            },
            { palette, theme },
          )
          await expect(refresh).toHaveCSS('background-color', colors.backgroundColor)
          await expect(current).toHaveCSS('border-bottom-color', colors.color)
          await expect(ui.getByRole('progressbar')).toHaveCSS('accent-color', colors.color)
          expect(await ui.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
          await info.attach(`comparison-${palette}-${theme}`, {
            body: await ui.screenshot({ scale: 'css' }),
            contentType: 'image/png',
          })
        }
      }
      await root.evaluate((el, selection) => Object.assign(el.dataset, selection), original)
      await expect(assign).toHaveCount(0)
      expect(writes).toEqual([])
      const add = ui.getByRole('button', {
        name: (ar ? 'ربط بطالب ' : 'Assign to student ') + second,
      })
      await add.click()
      const picker = ui.locator('.wa-assign')
      await expect(
        picker.getByRole('region', { name: ar ? 'المسجلون' : 'Enrolled', exact: true }),
      ).toBeVisible()
      await picker.getByRole('searchbox').fill(ar ? 'احمد' : 'Sample')
      await expect(picker.getByRole('region')).toHaveCount(2)
      await expect(picker.getByRole('region').first()).toContainText(learner.peerName)
      expect(await picker.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await info.attach('student-search', {
        body: await picker.screenshot(),
        contentType: 'image/png',
      })
      await picker.getByRole('searchbox').fill(ar ? 'جديد' : 'New Student')
      await expect(picker.getByRole('region')).toHaveCount(1)
      await expect(
        picker.getByRole('region', { name: ar ? 'غير المسجلين' : 'Not enrolled' }),
      ).toBeVisible()
      await ui.getByRole('button', { name: ar ? /أحمد جديد/ : /New Student/ }).click()
      await ui
        .getByRole('combobox', { name: ar ? 'مجموعة الدورة' : 'Course group', exact: true })
        .selectOption(group)
      await ui
        .getByRole('combobox', { name: ar ? 'حفظ الرقم بصفة' : 'Save number as' })
        .selectOption('whatsapp')
      await ui.getByRole('checkbox', { name: /Google/ }).check()
      await ui.getByRole('button', { name: ar ? 'حفظ وتسجيل' : 'Save and enroll' }).click()
      await expect(ui.getByText(/Google contact created|تم إنشاء جهة اتصال Google/)).toBeVisible()
      expect(writes).toEqual([
        'admin/enrollments/membership',
        'groups/enrollments',
        'admin/google-contact',
      ])
      await ui
        .getByRole('button', { name: (ar ? 'ربط بطالب ' : 'Assign to student ') + second })
        .click()
      await ui.getByRole('button', { name: /Al Fajr/ }).click()
      await ui.getByRole('group').getByRole('combobox').selectOption('fatherPhone')
      await context.setOffline(true)
      await expect(ui).toHaveCount(0)
    },
  )
  test(
    'WhatsApp reviewed organization batch ' + lang,
    { tag: ['@landscape', '@offline'] },
    async ({ page, context }) => {
      const ar = lang === 'ar'
      const { learner } = await mockSiteMessages(page, lang, 'administrator')
      const course = '00000000-0000-4000-8000-000000000033'
      const messages: unknown[] = []
      await page.route('**/api/messages/whatsapp', (route) =>
        route.fulfill({
          json: {
            managed: true,
            course,
            courses: [{ id: course, name: 'Winter' }],
            activity: [],
            absent: [],
            people: [],
          },
        }),
      )
      await page.route('**/api/messages/organization', (route) => {
        const input = route.request().postDataJSON()
        if (input.action === 'queue') {
          expect(input.recipients).toEqual([learner.peerId])
          messages.push({
            id: course,
            phone: '+12025550129',
            body: 'Test',
            batch: input.batch,
            at: new Date().toISOString(),
            due: new Date().toISOString(),
            unread: false,
            closed: false,
            mine: true,
            state: 'queued',
          })
        }
        if (input.action === 'cancel') messages.pop()
        return route.fulfill({
          json: {
            messages,
            sender: 'Test',
            enabled: true,
            cap: 5000,
            templates: [{ name: 'reminder', language: lang, body: 'Test', cost_micros: 500 }],
            contacts: [
              {
                name: learner.peerName,
                language: lang,
                phone: '+12025550129',
                revision: learner.peerId,
                announce: true,
              },
            ],
          },
        })
      })
      await page.goto('/?page=app&view=messages&messageView=whatsapp')
      const ui = page.locator('.outreach')
      await ui.getByText(ar ? 'محادثات المؤسسة' : 'Organization conversations').click()
      await ui.getByText(ar ? 'جدولة قالب معتمد' : 'Schedule an approved template').click()
      await ui
        .getByLabel(ar ? 'القالب' : 'Template', { exact: true })
        .selectOption('reminder-' + lang)
      const submit = ui.getByRole('button', { name: ar ? /جدولة الرسائل/ : /Schedule messages/ })
      await expect(submit).toBeDisabled()
      await ui.getByRole('checkbox').check()
      page.once('dialog', (d) => d.accept())
      await submit.click()
      const cancel = ui.getByRole('button', { name: ar ? /إلغاء المتبقي/ : /Cancel remaining/ })
      await cancel.click()
      await expect(cancel).toHaveCount(0)
      expect(messages).toHaveLength(0)
      await context.setOffline(true)
      await expect(ui).toHaveCount(0)
    },
  )
  test(
    'WhatsApp handoff and outcome ' + lang,
    { tag: ['@landscape', '@offline'] },
    async ({ page, context }, info) => {
      const ar = lang === 'ar'
      const { learner } = await mockSiteMessages(page, lang)
      const course = '00000000-0000-4000-8000-000000000033'
      const actions: unknown[] = []
      await page.route('**/api/messages/whatsapp', (route) => {
        const input = route.request().postDataJSON()
        if (input.action === 'list')
          return route.fulfill({
            json: {
              course,
              courses: [{ id: course, name: 'Winter' }],
              activity: actions,
              absent: [learner.peerId],
              people: [
                {
                  studentId: learner.peerId,
                  name: learner.peerName,
                  roster: 'Al Fajr',
                  groupId: null,
                  groupName: '',
                  contacts: [
                    {
                      field: 'primary',
                      relationship: 'mother',
                      label: null,
                      phone: '+12025550123',
                      language: lang,
                      shared: false,
                      blocked: false,
                      revision: course,
                      purposes: ['absence'],
                    },
                    {
                      field: 'unspecified',
                      relationship: 'unspecified',
                      label: null,
                      phone: '+12025550124',
                      language: lang,
                      shared: false,
                      blocked: false,
                      revision: course,
                      purposes: ['absence'],
                    },
                  ],
                },
              ],
            },
          })
        expect(input).not.toHaveProperty('body')
        actions.unshift({
          id: input.id,
          student: input.student,
          action: input.action,
          topic: input.topic,
          owner: 'Test',
          at: new Date().toISOString(),
          field: input.field,
          due: null,
          mine: true,
        })
        return route.fulfill({ json: { link: null } })
      })
      await page.goto('/?page=app&view=messages')
      await page.getByRole('button', { name: ar ? 'واتساب' : 'WhatsApp', exact: true }).click()
      const ui = page.locator('.outreach')
      await expect(ui).toBeVisible()
      await expect(ui.getByText(ar ? 'المجتمع' : 'Community', { exact: true })).toHaveCount(0)
      await ui.getByText(ar ? 'مراجعة الغياب' : 'Review absences', { exact: true }).click()
      await ui.getByText(learner.peerName, { exact: true }).click()
      await expect(
        ui.getByRole('button', { name: /Mother.*Primary|الأم.*الأساسي/ }),
      ).toHaveAttribute('aria-pressed', 'true')
      await expect(ui.locator('textarea')).toContainText(learner.peerName)
      await info.attach('recipient', {
        body: await page.screenshot({ scale: 'css' }),
        contentType: 'image/png',
      })
      await ui
        .getByText(ar ? 'نسخ الرسالة للإرسال' : 'Copy message to send')
        .evaluate((element) => element.scrollIntoView({ block: 'center' }))
      await info.attach('recipient-actions', {
        body: await page.screenshot({ scale: 'css' }),
        contentType: 'image/png',
      })
      await ui.getByText(ar ? 'نسخ الرسالة للإرسال' : 'Copy message to send').click()
      await expect(ui.getByRole('link')).toHaveAttribute('href', 'https://wa.me/12025550123')
      expect(actions).toHaveLength(1)
      await ui.getByText(ar ? 'أرسلت الرسالة' : 'I sent it', { exact: true }).click()
      await expect(ui.getByRole('link')).toHaveCount(0)
      expect(actions).toHaveLength(2)
      expect(page.url()).not.toContain('12025550123')
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      await context.setOffline(true)
      await expect(ui).toHaveCount(0)
    },
  )
}
