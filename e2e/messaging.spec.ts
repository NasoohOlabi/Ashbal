import { expect, test } from '@playwright/test'
import type { AssistantChat } from '../src/siteAssistantApi'
import { mockSiteMessages } from './siteMessagesFixture'

test.use({ trace: 'off' })

test(
  'Students and Messages keep their content on every return',
  { tag: '@offline' },
  async ({ page, context }) => {
    const fixture = await mockSiteMessages(page, 'ar', 'administrator')
    const calls: string[] = []
    page.on('request', (req) => {
      const url = new URL(req.url())
      if (
        [
          '/api/notebook',
          '/api/assistant/chats',
          '/api/messages/direct/rooms',
          '/api/roster-photos',
        ].includes(url.pathname)
      )
        calls.push(url.pathname + url.search)
    })
    await page.goto('/?page=app&view=messages')
    const students = page.getByRole('button', { name: 'الطلاب', exact: true })
    const messages = page.getByRole('link', { name: 'الرسائل', exact: true })
    const latest = page.getByRole('button', { name: 'فتح مساعد الموقع' })
    await expect(latest).toContainText(fixture.recent)
    await expect(page.getByText(fixture.learner.peerName, { exact: true })).toBeVisible()
    const targets = () =>
      page.locator('.workspace-rail nav > :is(button,a)').evaluateAll((items) =>
        items.map((item) => {
          const { x, y, width, height } = item.getBoundingClientRect()
          return [x, y, width, height]
        }),
      )
    const initial = await targets()
    await page.evaluate((title) => {
      const seen = new Set<string>()
      new MutationObserver(() => {
        if (document.querySelector('.workspace-loading')) seen.add('skeleton')
        const inbox = document.querySelector('.inbox-assistant')
        if (inbox && !inbox.textContent.includes(title)) seen.add('missing title')
        if (inbox && document.querySelector('.messages-main > [role=status]'))
          seen.add('loading messages')
        document.documentElement.dataset.flashes = [...seen].join(',')
      }).observe(document.body, { childList: true, subtree: true })
    }, fixture.recent)
    // A fast local read can finish before the first scheduled sync. Hold the
    // clock through the tap so that timing is covered on slower machines too.
    const now = Date.now()
    await page.clock.install({ time: new Date(now) })
    await page.clock.pauseAt(new Date(now + 1000))
    const photos = page.waitForResponse('**/api/roster-photos?kind=student')
    await students.click()
    await expect(page.locator('.roster-count')).toBeVisible()
    await (await photos).finished()
    expect.soft(await targets()).toEqual(initial)
    expect(calls.filter((url) => url.startsWith('/api/notebook'))).toHaveLength(1)
    calls.length = 0
    await page.clock.runFor(250)
    await page.clock.resume()
    for (let i = 0; i < 3; i++) {
      await messages.click()
      await expect(latest).toContainText(fixture.recent)
      await students.click()
      await expect(page.locator('.roster-count')).toBeVisible()
    }
    expect.soft(calls).toEqual([])
    expect(await page.locator('html').getAttribute('data-flashes')).toBe('')
    await context.setOffline(true)
    await messages.click()
    await expect(latest).toHaveCount(0)
    await expect(page.getByText(fixture.learner.peerName, { exact: true })).toHaveCount(0)
    await context.setOffline(false)
    await expect(latest).toContainText(fixture.recent)
    await expect(page.getByText(fixture.learner.peerName, { exact: true })).toBeVisible()
    expect(fixture.calls).toEqual(['list', 'list'])
    expect(fixture.directCalls).toEqual(['rooms', 'rooms'])
  },
)

test('Students and Messages refresh stale previews in place and discard expired ones', async ({
  page,
}) => {
  await page.clock.install()
  const fixture = await mockSiteMessages(page, 'en', 'administrator')
  await page.goto('/?page=app&view=messages')
  const students = page.getByRole('button', { name: 'Students', exact: true })
  const messages = page.getByRole('link', { name: 'Messages', exact: true })
  const title = page.getByRole('button', { name: 'Open site assistant' })
  const learner = page.getByText(fixture.learner.peerName, { exact: true })
  await expect(title).toContainText(fixture.recent)
  await expect(learner).toBeVisible()
  for (const expired of [false, true]) {
    await students.click()
    await expect(page.locator('.roster-count')).toBeVisible()
    await page.clock.fastForward(expired ? 61_000 : 16_000)
    const pending = page.waitForRequest('**/api/messages/direct/rooms')
    let release!: () => void
    const hold = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route(
      '**/api/messages/direct/rooms',
      async (route) => {
        await hold
        await route.fulfill({ json: { rooms: [expired ? fixture.learner : fixture.teacher] } })
      },
      { times: 1 },
    )
    try {
      await messages.click()
      await pending
      if (expired) {
        await expect(page.getByText(fixture.teacher.peerName, { exact: true })).toHaveCount(0)
        await expect(page.getByText('Loading messages…')).toBeVisible()
      } else {
        await expect(learner).toBeVisible()
        await expect(page.getByText('Loading messages…')).toHaveCount(0)
      }
    } finally {
      release()
    }
    await expect(
      expired ? learner : page.getByText(fixture.teacher.peerName, { exact: true }),
    ).toBeVisible()
  }
  expect(fixture.calls).toEqual(['list', 'list', 'list'])
})

for (const compact of [false, true])
  test(
    `warm staff tabs never show a skeleton or restart the ${compact ? 'focused' : 'full'} snapshot`,
    { tag: '@offline' },
    async ({ page, context }) => {
      const { notebook } = await mockSiteMessages(page, 'en', compact ? 'administrator' : 'teacher')
      await page.route('**/api/points/records?*', (route) =>
        route.fulfill({ json: { records: [], nextBefore: null } }),
      )
      if (compact) {
        await page.addInitScript(() =>
          Object.defineProperty(navigator, 'connection', { value: { saveData: true } }),
        )
        await page.route('**/api/notebook?focusView=session&**', (route) =>
          route.fulfill({
            json: { ...notebook, focus: { kind: 'session', recordedEnrollmentIds: [] } },
          }),
        )
      }
      // Exercise a fast tap before the catalog can validate the saved default.
      // Hold both full and focused reads, including requests triggered by the tap.
      let releaseCatalog!: () => void
      const catalog = new Promise<void>((resolve) => {
        releaseCatalog = resolve
      })
      await page.route('**/api/notebook*', async (route) => {
        await catalog
        await route.fallback()
      })
      const firstRead = page.waitForRequest('**/api/notebook*')
      await page.goto('/?page=app')
      await firstRead
      const dashboard = page.getByRole('button', { name: 'Dashboard', exact: true })
      const attendance = page.getByRole('button', { name: 'Attendance', exact: true })
      const messages = page.getByRole('link', { name: 'Messages', exact: true })
      const section = (name: string) =>
        page
          .getByRole('navigation', { name: 'Main navigation' })
          .getByRole('button', { name, exact: true })
      try {
        await attendance.click()
        await expect(attendance).toHaveAttribute('aria-current', 'page')
        await expect(page.getByRole('main')).toContainText('Loading records')
        expect.soft(new URL(page.url()).searchParams.get('course')).toBeNull()
        if (compact) {
          await section('Settings').click()
          await expect(section('Settings')).toHaveAttribute('aria-current', 'page')
          await attendance.click()
          await expect(attendance).toHaveAttribute('aria-current', 'page')
          expect(new URL(page.url()).searchParams.get('course')).toBeNull()
        }
      } finally {
        releaseCatalog()
      }
      await expect(page).toHaveURL(new RegExp(`course=${notebook.courses[0].id}`))
      await expect(page.getByLabel('Session date')).toBeVisible()
      await expect(page.getByRole('button', { name: 'Omar', exact: true })).toBeVisible()
      const snapshots: string[] = []
      page.on('request', (request) => {
        if (new URL(request.url()).pathname === '/api/notebook') snapshots.push(request.method())
      })
      await page.evaluate(() => {
        new MutationObserver((records) => {
          for (const record of records)
            for (const node of record.addedNodes)
              if (
                node instanceof Element &&
                (node.matches('.workspace-loading') || node.querySelector('.workspace-loading'))
              )
                document.documentElement.dataset.skeleton = 'seen'
        }).observe(document.body, { childList: true, subtree: true })
      })
      for (const destination of [dashboard, attendance, dashboard, attendance]) {
        await messages.click()
        await expect(page.getByRole('button', { name: 'Open site assistant' })).toBeVisible()
        await destination.click()
        await expect(destination).toHaveAttribute('aria-current', 'page')
      }
      for (const name of compact
        ? ['Points', 'Settings', 'Dashboard', 'Attendance']
        : ['Students', 'Points', 'Dashboard', 'Attendance']) {
        await section(name).click()
        await expect(section(name)).toHaveAttribute('aria-current', 'page')
      }
      await expect(page.getByRole('button', { name: 'Omar', exact: true })).toBeVisible()
      expect.soft(snapshots).toEqual([])
      if (compact) {
        let release = () => {}
        const held = new Promise<void>((resolve) => {
          release = resolve
        })
        await page.route('**/api/notebook?focusView=summary&**', async (route) => {
          await held
          await route.fulfill({
            json: {
              ...notebook,
              focus: {
                kind: 'summary',
                summary: { dates: [], students: [], enrollments: [], marks: [], notes: [] },
              },
            },
          })
        })
        const lateSummary = page.waitForResponse('**/api/notebook?focusView=summary&**')
        try {
          const loading = page.waitForRequest('**/api/notebook?focusView=summary&**')
          await section('Students').click()
          await loading
          await expect(section('Students')).toHaveAttribute('aria-current', 'page')
          await expect(page.getByRole('main')).toContainText('Loading records')
          await attendance.click()
          await expect(page.getByRole('button', { name: 'Omar', exact: true })).toBeVisible()
        } finally {
          release()
        }
        await (await lateSummary).finished()
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
        )
        await expect(attendance).toHaveAttribute('aria-current', 'page')
        await expect(page.getByRole('button', { name: 'Omar', exact: true })).toBeVisible()
        expect(snapshots).toEqual(['GET'])
      }
      if (!compact) {
        await context.setOffline(true)
        await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
        await messages.click()
        await expect(page.getByText('Connect to Ashbal to open messages.')).toBeVisible()
        await dashboard.click()
        await attendance.click()
        await expect(page.getByRole('button', { name: 'Omar', exact: true })).toBeVisible()
        await page.goBack()
        await expect(dashboard).toHaveAttribute('aria-current', 'page')
      }
      expect(await page.locator('html').getAttribute('data-skeleton')).toBeNull()
    },
  )

for (const language of ['en', 'ar'] as const) {
  test(
    `Messages separates assistant history from staff contacts and direct replies in ${language}`,
    { tag: '@offline' },
    async ({ page, isMobile, context }, testInfo) => {
      const t = (en: string, ar: string) => (language === 'ar' ? ar : en)
      if (isMobile) await page.setViewportSize({ width: 320, height: 640 })
      // Exercise each language in both themes across the two projects.
      const dark = isMobile ? language === 'ar' : language === 'en'
      await page.addInitScript(
        (theme) => localStorage.setItem('halaqa-theme', theme),
        dark ? 'dark' : 'light',
      )
      const fixture = await mockSiteMessages(page, language)
      await page.goto('/?page=app')
      await page.getByRole('link', { name: t('Messages', 'الرسائل'), exact: true }).click()
      const assistant = page.getByRole('button', {
        name: t('Open site assistant', 'فتح مساعد الموقع'),
      })
      await expect(assistant).toContainText(fixture.recent)
      expect(fixture.calls).toEqual(['list'])
      expect(fixture.directCalls).not.toContain('contacts')
      const history = page.getByRole('button', {
        name: t('Assistant chat history', 'سجل محادثات المساعد'),
      })
      const newChat = page.getByRole('button', {
        name: t('New assistant chat', 'محادثة جديدة مع المساعد'),
      })
      for (const control of [history, newChat]) {
        const box = await control.boundingBox()
        expect(box?.width).toBeGreaterThanOrEqual(44)
        expect(box?.height).toBeGreaterThanOrEqual(44)
      }
      await newChat.click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await expect(page.getByRole('dialog').getByRole('log')).not.toContainText(fixture.recent)
      await page.keyboard.press('Escape')
      expect(fixture.calls).not.toContain('open')

      await page.getByRole('button', { name: t('New message', 'رسالة جديدة') }).click()
      await expect(page).toHaveURL(/messageView=new/)
      await expect(assistant).toHaveCount(0)
      expect(fixture.directCalls).toContain('contacts')
      const search = page.getByRole('searchbox', {
        name: t('Search contacts', 'البحث في جهات الاتصال'),
      })
      await search.fill(t('Learner', 'سالم'))
      await expect(
        page.getByRole('link', { name: new RegExp(fixture.teacher.peerName, 'u') }),
      ).toHaveCount(0)
      await page.getByRole('link', { name: new RegExp(fixture.learner.peerName, 'u') }).click()
      await expect(page).toHaveURL(new RegExp(`messagePeer=${fixture.learner.peerId}$`))
      const transcript = page.getByRole('log')
      const received = transcript.getByRole('button', { name: fixture.message.body, exact: true })
      await expect(received).toBeVisible()
      await expect(transcript).not.toContainText(fixture.learner.peerName)
      const timestamp = transcript.locator('time')
      await expect(timestamp).toHaveCount(0)
      await received.press('Enter')
      await expect(received).toHaveAttribute('aria-expanded', 'true')
      await expect(timestamp).toHaveAttribute('datetime', fixture.message.createdAt)
      await expect(received).not.toContainText(await timestamp.innerText())
      await received.press('Space')
      await expect(received).toHaveAttribute('aria-expanded', 'false')
      await expect(timestamp).toHaveCount(0)
      await page
        .getByRole('button', { name: t('Load earlier messages', 'تحميل الرسائل السابقة') })
        .click()
      await expect(transcript).toContainText(fixture.older.body)
      const input = page.getByRole('textbox', { name: t('Your message', 'رسالتك') })
      const tab = page.locator('.chat-tab')
      await expect(tab).toHaveText(t('Private message', 'رسالة خاصة'))
      const send = page.getByRole('button', { name: t('Send message', 'إرسال الرسالة') })
      await expect(send).toBeDisabled()
      await expect(send).toBeInViewport({ ratio: 1 })
      await input.press('Enter')
      await expect(input).toHaveValue('')
      await expect(received).toHaveCSS(
        'background-color',
        dark ? 'rgb(48, 46, 38)' : 'rgb(255, 255, 255)',
      )
      await input.fill('a'.repeat(2001))
      await expect(input).toHaveAttribute('aria-invalid', 'true')
      await expect(send).toBeDisabled()
      await expect(send).toBeInViewport({ ratio: 1 })
      await expect(received).toBeInViewport({ ratio: 1 })
      await input.press('Enter')
      await expect(input).toHaveValue('a'.repeat(2001))
      const firstLine = t('Synthetic reply', 'رد تجريبي')
      const secondLine = t('<b>safe text</b>', '<b>نص آمن</b>')
      const reply = `${firstLine}\n${secondLine}`
      await input.fill(firstLine)
      await input.press('Shift+Enter')
      await expect(input).toHaveValue(`${firstLine}\n`)
      await page.keyboard.insertText(secondLine)
      await input.dispatchEvent('keydown', {
        key: 'Enter',
        isComposing: true,
        bubbles: true,
        cancelable: true,
      })
      await expect(input).toHaveValue(reply)
      expect(fixture.draftRequests).toHaveLength(0)
      const accent = dark ? 'rgb(224, 200, 121)' : 'rgb(98, 93, 48)'
      await expect(send).toHaveCSS('background-color', accent)
      // Another tab's first grant notice may arrive after this tab already
      // verified the same grant. Keep the pending draft and its retry ID.
      await page.route(
        '**/api/messages/direct/send',
        async (route) => {
          await page.evaluate(() => {
            const key = 'ashbal-local-grant'
            const newValue = localStorage.getItem(key)
            if (!newValue) throw new Error('Expected the verified grant')
            window.dispatchEvent(new StorageEvent('storage', { key, oldValue: null, newValue }))
          })
          await route.fallback()
        },
        { times: 1 },
      )
      await input.press('Enter')
      await expect(tab).toHaveText(t('Retry sending', 'إعادة الإرسال'))
      await expect(page.getByRole('alert')).toBeVisible()
      await expect(input).not.toBeEditable()
      await page.getByRole('button', { name: t('Retry sending', 'إعادة الإرسال') }).click()
      await expect(transcript.getByText(reply, { exact: true })).toHaveCount(1)
      await expect(transcript.locator('b')).toHaveCount(0)
      const sent = transcript.getByRole('button', { name: reply, exact: true })
      await expect(sent).toHaveCSS('background-color', accent)
      await expect(sent).toBeInViewport({ ratio: 1 })
      await expect(transcript).not.toContainText(fixture.teacher.peerName)
      await expect(timestamp).toHaveCount(0)
      await expect(input).toHaveValue('')
      await expect(send).toBeDisabled()
      await page.screenshot({ path: testInfo.outputPath(`private-${language}.png`), scale: 'css' })
      expect(fixture.draftRequests).toHaveLength(2)
      expect(fixture.draftRequests[0]).toEqual(fixture.draftRequests[1])
      await page.reload()
      await expect(page.getByRole('log')).toContainText(reply)
      await context.setOffline(true)
      await expect(page.getByRole('log')).toHaveCount(0)
      await expect(
        page.getByText(t('Connect to Ashbal to open messages.', 'اتصل بأشبال لفتح الرسائل.')),
      ).toBeVisible()
      expect(
        await page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage })),
      ).not.toContain(reply)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        page.viewportSize()!.width + 1,
      )
    },
  )
}

test('switching accounts in another tab clears an open assistant and ignores its late answer', async ({
  context,
  page,
}) => {
  const first = {
    userId: '00000000-0000-4000-8000-000000000051',
    name: 'First Synthetic Account',
    identifier: 'first@example.test',
  }
  const second = {
    userId: '00000000-0000-4000-8000-000000000052',
    name: 'Second Synthetic Account',
    identifier: 'second@example.test',
  }
  const chats: Record<string, AssistantChat> = {}
  const time = '2026-11-18T10:00:00Z'
  for (const [index, account] of [first, second].entries())
    chats[account.userId] = {
      id: crypto.randomUUID(),
      title: index === 0 ? 'First private chat' : 'Second private chat',
      preview: '',
      updatedAt: time,
      revision: 1,
      pinned: false,
      archived: false,
    }
  const askStarted = Promise.withResolvers<void>()
  const oldAnswer = Promise.withResolvers<void>()
  const response = Promise.withResolvers<void>()
  const opens: { userId: string; id: string }[] = []
  let active = first
  await context.route('**/api/**', async (route) => {
    const request = route.request()
    const account = {
      id: active.userId,
      name: active.name,
      role: 'teacher',
      canRead: true,
      canWrite: true,
      expiresAt: null,
    }
    const chat = chats[active.userId]
    switch (new URL(request.url()).pathname) {
      case '/api/auth/get-session':
        return route.fulfill({
          json: {
            user: {
              id: active.userId,
              name: active.name,
              email: active.identifier,
              emailVerified: true,
              createdAt: time,
              updatedAt: time,
            },
            session: {
              id: 'synthetic-session',
              userId: active.userId,
              token: 'synthetic',
              expiresAt: new Date(Date.now() + 3600000).toISOString(),
              createdAt: time,
              updatedAt: time,
            },
          },
        })
      case '/api/device-accounts':
        return route.fulfill({ json: { accounts: [first, second] } })
      case '/api/device-accounts/switch':
        expect(request.postDataJSON()).toEqual({ userId: second.userId })
        active = second
        return route.fulfill({ json: { ok: true } })
      case '/api/me':
        return route.fulfill({ json: { account } })
      case '/api/notebook':
        return route.fulfill({ json: { teacher: account, students: [], courses: [], events: [] } })
      case '/api/messages/direct/rooms':
        return route.fulfill({ json: { rooms: [] } })
      case '/api/assistant/chats': {
        expect(request.headers()['x-user-id']).toBe(active.userId)
        const { action, conversationId } = request.postDataJSON()
        if (action === 'list') return route.fulfill({ json: { chats: [chat] } })
        expect(action).toBe('open')
        opens.push({ userId: active.userId, id: conversationId })
        expect(conversationId).toBe(chat.id)
        return route.fulfill({
          json: { chat, messages: [{ kind: 'answer', text: `${chat.title} answer`, at: time }] },
        })
      }
      case '/api/assistant':
        expect(request.headers()['x-user-id']).toBe(first.userId)
        askStarted.resolve()
        await oldAnswer.promise
        await route
          .fulfill({ json: { kind: 'answer', text: 'Late first-account answer' } })
          .catch(() => {})
        response.resolve()
        return
      default:
        return route.fulfill({ status: 404 })
    }
  })

  const otherTab = await context.newPage()
  await Promise.all([
    page.goto('/?page=app&view=messages'),
    otherTab.goto('/?page=app&view=profile'),
  ])
  const dialog = page.getByRole('dialog', { name: 'Site assistant' })
  const launch = page.getByRole('button', { name: 'Open site assistant' })
  try {
    await launch.click()
    await expect(dialog.getByRole('log')).toContainText('First private chat answer')
    await dialog.getByRole('textbox', { name: 'Your question' }).fill('Show another record')
    await dialog.getByRole('button', { name: 'Send question' }).click()
    await askStarted.promise
    await otherTab.locator('.profile-trigger').click()
    const panel = otherTab.locator('.profile-panel')
    await panel.getByRole('button', { name: 'Switch', exact: true }).click()
    // Record only whether the previous workspace has been retired. The next
    // document can take time to open after the browser starts navigating.
    for (const tab of [page, otherTab])
      await tab.evaluate(() => {
        window.addEventListener(
          'beforeunload',
          () => {
            const hidden =
              !!document.querySelector('.workspace-loading') &&
              !document.querySelector('.workspace-rail, dialog')
            sessionStorage.setItem('test-session-hidden', String(hidden))
          },
          { once: true },
        )
      })
    await panel.getByRole('button', { name: /Second Synthetic Account/u }).click()
    await expect(page).toHaveURL(/\?page=app$/)
    await expect(dialog).toHaveCount(0)
    await page.getByRole('link', { name: 'Messages', exact: true }).click()
    await expect(launch).toContainText('Second private chat')
    for (const tab of [page, otherTab])
      expect(await tab.evaluate(() => sessionStorage.getItem('test-session-hidden'))).toBe('true')
    await launch.click()
    await expect(dialog.getByRole('log')).toContainText('Second private chat answer')
    oldAnswer.resolve()
    await response.promise
    await expect(dialog).not.toContainText(/First private chat answer|Late first-account answer/u)
    expect(opens).toEqual([
      { userId: first.userId, id: chats[first.userId].id },
      { userId: second.userId, id: chats[second.userId].id },
    ])
  } finally {
    oldAnswer.resolve()
    await otherTab.close()
  }
})
