import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { mockSiteMessages } from './siteMessagesFixture'

test.use({ trace: 'off' })

async function family(page: Page, language: 'en' | 'ar', guardian: boolean) {
  const fixture = await mockSiteMessages(page, language)
  const children = ['Omar خالد', 'Ali خالد'].map((name) => ({
    student: { studentId: crypto.randomUUID(), name, group: '', groupName: 'النور' },
    attendance: [],
  }))
  const account = {
    role: 'student',
    id: children[0].student.studentId,
    name: 'Omar',
    canRead: true,
    canWrite: false,
    expiresAt: null,
    ...(guardian ? { guardian } : {}),
  }
  await page.route('**/api/me', (route) => route.fulfill({ json: { account } }))
  await page.route('**/api/student/attendance', (route) =>
    route.fulfill({ json: guardian ? { children } : children[0] }),
  )
  await page.route('**/api/messages/direct/rooms*', (route) =>
    route.fulfill({ json: { rooms: [fixture.teacher] } }),
  )
  return { children, fixture }
}

type Message = { id: string; body: string; mine: boolean; createdAt: string }
function message(body: string, mine = false, id = crypto.randomUUID()): Message {
  return { id, body, mine, createdAt: '2026-12-30T07:24:00Z' }
}

async function capture(page: Page, info: TestInfo, name: string, scroll = false) {
  const viewports =
    info.project.name === 'mobile'
      ? [
          [390, 844],
          [320, 640],
        ]
      : [
          [1280, 800],
          [800, 360],
        ]
  for (const [width, height] of viewports) {
    await page.setViewportSize({ width, height })
    await page.evaluate(async () => {
      await document.fonts.ready
      window.scrollTo(0, 0)
    })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    )
    const composer = page.locator('.chat-send')
    if (await composer.count()) await expect(composer).toBeInViewport({ ratio: 1 })
    const child = page.locator('.student-identity:has(+ .contact-entry)')
    if (await child.count()) {
      const selected = await child.boundingBox()
      const entry = await page.locator('.contact-entry').boundingBox()
      expect(entry?.x).toBe(selected?.x)
      expect(entry?.width).toBe(selected?.width)
    }
    const shot = async (suffix = '') => {
      const label = name + '-' + width + suffix
      await info.attach(label, {
        body: await page.screenshot({
          path: '.artifacts/verification/contact-after/' + label + '.png',
          animations: 'disabled',
          scale: 'css',
        }),
        contentType: 'image/png',
      })
    }
    await shot()
    if (
      scroll &&
      (await page.evaluate(() => document.documentElement.scrollHeight > innerHeight + 1))
    ) {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
      await shot('-bottom')
    }
  }
}

test(
  'A manual family reply clears the proposed write and disconnect hides the private draft',
  { tag: '@offline' },
  async ({ page }) => {
    await page.clock.install()
    await mockSiteMessages(page, 'en')
    const id = crypto.randomUUID()
    const messages = [message('He memorized page 42 today.')]
    let reply: string | undefined
    let laterDraft = false
    await page.route('**/api/messages/contact-admin/review', (route) => {
      const { page: requested = 42, date = '2025-01-08' } = route.request().postDataJSON()
      return route.fulfill({
        json: {
          studentName: 'Omar',
          guardian: true,
          courseName: 'Recitation',
          groupName: 'Al Nour',
          teacherName: 'Samer',
          repliedBy: reply ? 'Samer' : null,
          revision: reply ? 'resolved' : String(requested),
          messages,
          action: reply ? null : { page: requested, date, points: 10 },
          canRecord: !reply,
          evidence: [],
          draft: laterDraft ? 'A later suggestion' : 'We recorded page ' + requested + '.',
          aiDraft: laterDraft,
          replyOnlyDraft: 'Please recite it at the next session.',
        },
      })
    })
    await page.route('**/api/messages/contact-admin/decide', (route) => {
      const data = route.request().postDataJSON()
      expect(data).toMatchObject({ id, action: null, body: 'Which page?' })
      reply = data.body
      messages.push(message(data.body, true))
      return route.fulfill({ json: { sent: true } })
    })
    await page.goto('/?page=app&view=messages&messageView=review&messagePeer=' + id)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const field = page.locator('#contact-reply')
    await expect(field).toHaveValue('We recorded page 42.')
    await button('Edit page or date').click()
    await page.getByLabel('Page', { exact: true }).fill('٤٣')
    await page.getByLabel('Memorization date').fill('2025-01-07')
    await button('Preview').click()
    await expect(field).toHaveValue('We recorded page 43.')
    await button('Record page & send').click()
    await expect(page.locator('.contact-confirm')).toContainText('2025-01-07')
    await button('Back to editing').click()
    await field.fill('staff edit')
    laterDraft = true
    await page.clock.fastForward(11000)
    await expect(page.locator('.contact-caption')).toContainText('AI suggestion')
    await expect(field).toHaveValue('staff edit')
    await page.context().setOffline(true)
    await expect(field).toHaveCount(0)
    await expect(page.getByRole('log')).toHaveCount(0)
    await page.context().setOffline(false)
    await expect(field).toHaveValue('A later suggestion')
    await button('Write my own reply').click()
    await expect(field).toHaveValue('')
    await field.fill('Which page?')
    expect(reply).toBeUndefined()
    await button('Approve & send').click()
    await expect(page.locator('.contact-result')).toContainText('No record changed.')
  },
)

for (const language of ['en', 'ar'] as const) {
  const ar = language === 'ar'
  const contact = ar ? 'تواصل مع الإدارة' : 'Contact admin'
  const tab = ar ? 'للمراجعة' : 'For review'
  for (const role of ['student', 'guardian'] as const) {
    test(
      'Contact admin keeps ' + role + ' chat private and continuous in ' + language,
      { tag: '@offline' },
      async ({ page }, info) => {
        const guardian = role === 'guardian'
        const { fixture, children } = await family(page, language, guardian)
        const turns: Message[] = []
        const requests: { id: string; body: string; studentId?: string }[] = []
        const first = ar ? 'شو حفظ عمر الأسبوع الماضي؟' : 'What did Omar memorize last week?'
        const second = ar ? 'حفظ الصفحة ٤٢ اليوم.' : 'He memorized page 42 today.'
        const answer = ar ? 'حفظ الصفحتين ٤٠ و٤١.' : 'He memorized pages 40 and 41.'
        await page.route('**/api/messages/contact-admin/*', async (route) => {
          const request = route.request()
          const data = request.postDataJSON()
          expect(request.method()).toBe('POST')
          if (request.url().endsWith('/send')) {
            requests.push(data)
            if (requests.length === 1) return route.fulfill({ status: 503 })
            turns.push(message(data.body, true, data.id))
          }
          if (guardian && data.studentId === children[1].student.studentId)
            return route.fulfill({ json: { messages: [] } })
          expect(data.studentId).toBe(guardian ? children[0].student.studentId : undefined)
          return route.fulfill({ json: { messages: turns } })
        })
        await page.goto(guardian ? '/?page=app' : '/?page=app&view=messages')
        if (guardian) {
          await page.locator('.family-child').first().click()
          await expect(page.getByRole('combobox')).toBeVisible()
        } else await expect(page.locator('.messages-list a').first()).toBeVisible()
        const row = page.getByRole('link', { name: contact, exact: true })
        await expect(row).toHaveCount(1)
        await expect(page.locator('.inbox-assistant')).toHaveCount(0)
        await capture(page, info, role + '-' + language)
        await row.focus()
        await row.press('Enter')
        const input = page.locator('.chat-compose textarea')
        const send = page.locator('.chat-send')
        await expect(input).toBeVisible()
        if (guardian)
          await expect(page.locator('.contact-child')).toHaveText(children[0].student.name)
        await input.fill(first)
        await send.click()
        await expect(page.getByRole('alert')).toBeVisible()
        await send.click()
        await expect(page.getByRole('log')).toContainText(first)
        expect(requests[0]).toEqual(requests[1])
        turns.push(message(answer))
        await input.fill(second)
        await send.click()
        await expect(page.getByRole('log')).toContainText(second)
        await expect(page.locator('.chat-bubble')).toHaveText([first, answer, second])
        await expect(page.locator('[data-outgoing="true"]')).toHaveCount(2)
        await expect(page.locator('article time')).toHaveCount(3)
        await expect(input).toBeEditable()
        await expect(page.locator('main')).not.toContainText(
          /pending|approval|review|assistant|ticket|مراجعة|المساعد|الذكاء الاصطناعي|قيد الانتظار/i,
        )
        await capture(page, info, role + '-chat-' + language)
        await input.fill('unsent')
        await page.context().setOffline(true)
        await expect(page.getByRole('log')).toHaveCount(0)
        await expect(send).toBeDisabled()
        await expect(input).toHaveValue('unsent')
        await page.context().setOffline(false)
        await expect(page.getByRole('log')).toContainText(first)
        await expect(input).toHaveValue('unsent')
        await page.getByRole('button', { name: ar ? 'رجوع' : 'Back', exact: true }).click()
        if (guardian) {
          await page.getByRole('combobox').selectOption(children[1].student.studentId)
          await row.click()
          await expect(input).toHaveValue('')
          await expect(page.locator('.contact-child')).toHaveText(children[1].student.name)
          await expect(page.locator('.chat-bubble')).toHaveCount(0)
          expect(fixture.directCalls).toEqual([])
        } else {
          await row.click()
          await expect(input).toHaveValue('')
          await expect(page.locator('.chat-bubble')).toHaveText([first, answer, second])
        }
        expect(fixture.calls).toEqual([])
        await page.route('**/api/messages/contact-admin/send', (route) =>
          route.fulfill({ status: 403 }),
        )
        await input.fill('do not retain')
        await send.click()
        await expect(input).toHaveCount(0)
        await expect(page.getByRole('log')).toHaveCount(0)
      },
    )
  }
  for (const role of ['teacher', 'administrator'] as const) {
    test('Staff approve family messages as ' + role + ' in ' + language, async ({ page }, info) => {
      await mockSiteMessages(page, language, role)
      const record = role === 'teacher'
      const first = record
        ? ar
          ? 'حفظ ابني الصفحة ٤٢ اليوم.'
          : 'My son memorized page 42 today.'
        : ar
          ? 'شو حفظ عمر الأسبوع الماضي؟'
          : 'What did Omar memorize last week?'
      const answer = record
        ? ar
          ? 'سجّلنا حفظ الصفحة ٤٢.'
          : 'We recorded page 42.'
        : ar
          ? 'حفظ الصفحتين ٤٠ و٤١.'
          : 'He memorized pages 40 and 41.'
      const safe = ar ? 'سيتحقق المعلّم من الحفظ.' : 'The teacher will check the recitation.'
      const teacherName = ar ? 'سامر' : 'Samer'
      const item = {
        id: crypto.randomUUID(),
        studentName: 'Omar خالد',
        groupName: ar ? 'مجموعة النور' : 'Al Nour',
        teacherName,
        guardian: false,
        courseName: ar ? 'حلقة التلاوة' : 'Recitation',
        updatedAt: '2026-12-30T07:24:00Z',
        latestMessage: first,
      }
      const messages = [message(first)]
      const action = record ? { page: 42, date: '2026-12-30', points: 10 } : null
      const evidence = record
        ? [ar ? 'الصفحة غير مسجّلة' : 'No existing credit']
        : [
            '2026-12-19 – 2026-12-25',
            '2026-12-20 · ' + (ar ? 'الصفحة 40' : 'page 40'),
            '2026-12-23 · ' + (ar ? 'الصفحة 41' : 'page 41'),
          ]
      const decisions: { action: typeof action; body: string; operationId: string }[] = []
      let repliedBy: string | null = null
      await page.route('**/api/messages/contact-admin/*', (route) => {
        const request = route.request()
        if (request.url().endsWith('/queue'))
          return route.fulfill({ json: { reviews: [{ ...item, repliedBy }] } })
        const data = request.postDataJSON()
        expect(data.id).toBe(item.id)
        if (request.url().endsWith('/review'))
          return route.fulfill({
            json: {
              ...item,
              messages,
              action,
              evidence,
              canRecord: record,
              draft: answer,
              aiDraft: true,
              replyOnlyDraft: safe,
              revision: messages.length.toString(),
              repliedBy,
            },
          })
        decisions.push(data)
        if (!record && decisions.length === 1) {
          messages.push(message(ar ? 'وهل الحفظ كامل؟' : 'Were they complete pages?'))
          return route.fulfill({ status: 409 })
        }
        if (record && decisions.length === 1) return route.fulfill({ status: 503 })
        repliedBy = record ? teacherName : 'Admin'
        messages.push(message(data.body, true))
        return route.fulfill({ json: { sent: true } })
      })
      await page.goto('/?page=app&view=messages')
      await expect(page.locator('.inbox-assistant')).toBeVisible()
      await expect(page.locator('.contact-count')).toBeVisible()
      await capture(page, info, role + '-' + language)
      await page.getByRole('button', { name: tab, exact: true }).click()
      const row = page.getByRole('link', { name: item.studentName, exact: true })
      await expect(row).toHaveCount(1)
      await expect(row).toContainText(item.groupName)
      if (!record) await expect(row).toContainText(teacherName)
      await capture(page, info, role + '-queue-' + language)
      await row.click()
      await expect(page.getByRole('log')).toContainText(first)
      const input = page.locator('#contact-reply')
      await expect(input).toHaveValue(answer)
      await capture(page, info, role + '-review-' + language, true)
      const button = (en: string, arabic: string) =>
        page.getByRole('button', { name: ar ? arabic : en, exact: true })
      const approve = button('Approve & send', 'اعتماد وإرسال')
      const edited = answer + ' ' + (ar ? 'بارك الله فيه.' : 'Well done.')
      if (record) {
        await button('Reply without recording', 'الرد دون تسجيل الصفحة').click()
        await expect(input).toHaveValue(safe)
        await expect(approve).toBeEnabled()
        await button('Write my own reply', 'كتابة رد جديد').click()
        await expect(input).toHaveValue('')
        await expect(approve).toBeDisabled()
        await input.fill('Clarification?')
        await expect(approve).toBeEnabled()
        await button('Restore page proposal', 'العودة إلى اقتراح التسجيل').click()
        await input.fill(edited)
        await button('Record page & send', 'تسجيل الصفحة وإرسال الرد').click()
        const confirm = page.locator('.contact-confirm')
        for (const value of [item.courseName, '42', '10', '2026-12-30', edited])
          await expect(confirm).toContainText(value)
        await capture(page, info, role + '-confirm-' + language, true)
        expect(decisions).toEqual([])
        await button('Yes, record & send', 'نعم، سجّل وأرسل').click()
        await button('Retry sending', 'إعادة الإرسال').click()
      } else {
        await expect(page.locator('.contact-actions')).toHaveCount(0)
        for (const line of evidence)
          await expect(page.locator('.contact-evidence')).toContainText(line)
        await input.fill(edited)
        expect(decisions).toEqual([])
        await approve.click()
        await expect(page.getByRole('log')).toContainText(messages[1].body)
        await expect(approve).toBeDisabled()
        await expect(page.locator('.contact-changed')).toContainText(edited)
        await button('I reviewed the changes', 'راجعت التغييرات').click()
        await input.fill(edited)
        await approve.click()
      }
      await expect(page.locator('.contact-result')).toContainText(record ? teacherName : 'Admin')
      await expect(page.getByRole('log')).toContainText(edited)
      await expect(input).toHaveCount(0)
      expect(decisions[1]).toMatchObject({ body: edited, action })
      if (record) expect(decisions[1]).toEqual(decisions[0])
      await capture(page, info, role + '-resolved-' + language, true)
      await page.getByRole('button', { name: ar ? 'رجوع' : 'Back', exact: true }).click()
      await expect(row).toContainText(record ? teacherName : 'Admin')
      await expect(page.locator('.contact-count')).toHaveCount(0)
    })
  }
}
