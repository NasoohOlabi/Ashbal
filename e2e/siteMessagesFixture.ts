import { expect, type Page } from '@playwright/test'
import type { DirectMessage } from '../src/messaging/directMessagesApi'
import { chatFixture } from './assistantHistory'
import { mockSyntheticNotebook } from './syntheticNotebook'

export async function mockSiteMessages(
  page: Page,
  language: 'en' | 'ar',
  role: 'administrator' | 'teacher' = 'teacher',
) {
  const ar = language === 'ar'
  const history = chatFixture(ar)
  const notebook = await mockSyntheticNotebook(page, { role })
  await page.addInitScript(
    (value) => localStorage.setItem('halaqa-language-preference', value),
    language,
  )
  const learner = {
    peerId: '00000000-0000-4000-8000-000000000022',
    peerName: ar ? 'أحمد سالم' : 'Sample Learner',
    canPost: true,
    peerRole: 'student',
  }
  const teacher = {
    peerId: '00000000-0000-4000-8000-000000000023',
    peerName: ar ? 'خالد عمر' : 'Sample Teacher',
    canPost: true,
    peerRole: 'teacher',
  }
  const callLog: string[] = []
  await page.route('**/api/assistant/chats', (route) => {
    callLog.push(route.request().postDataJSON().action)
    return history.history(route)
  })
  const directCalls: string[] = []
  const draftRequests: { id: string; peerId: string; body: string }[] = []
  const message: DirectMessage = {
    id: '00000000-0000-4000-8000-000000000024',
    sequence: 2,
    body: ar ? 'مرحبًا، هل الدرس اليوم؟' : 'Hello, is the lesson today?',
    senderName: learner.peerName,
    mine: false,
    createdAt: '2026-11-18T10:00:00Z',
  }
  const older: DirectMessage = {
    ...message,
    id: '00000000-0000-4000-8000-000000000025',
    sequence: 1,
    body: ar ? 'أراك في الدرس.' : 'See you in class.',
  }
  let sent: DirectMessage | undefined
  await page.route('**/api/messages/direct/**', (route) => {
    const request = route.request()
    const { pathname, searchParams } = new URL(request.url())
    const action = pathname.split('/').at(-1) ?? ''
    if (action === 'push') return route.fulfill({ json: { publicKey: null } })
    directCalls.push(action)
    if (action === 'rooms') return route.fulfill({ json: { rooms: [learner] } })
    if (action === 'contacts') return route.fulfill({ json: { rooms: [learner, teacher] } })
    if (action === 'send') {
      expect(request.method()).toBe('POST')
      const { id, peerId, body } = request.postDataJSON()
      expect(peerId).toBe(learner.peerId)
      draftRequests.push({ id, peerId, body })
      if (draftRequests.length === 1) return route.fulfill({ status: 503 })
      sent = { ...message, id, body, mine: true, senderName: teacher.peerName, sequence: 3 }
      return route.fulfill({ json: { message: sent } })
    }
    if (searchParams.get('peerId') !== learner.peerId) return route.fulfill({ status: 403 })
    if (action === 'room') return route.fulfill({ json: { room: learner } })
    if (action !== 'history') return route.fulfill({ status: 404 })
    if (searchParams.has('before')) {
      expect(searchParams.get('before')).toBe('2')
      return route.fulfill({ json: { messages: [older], hasMore: false } })
    }
    if (searchParams.has('after')) {
      const messages = sent && Number(searchParams.get('after')) < sent.sequence ? [sent] : []
      return route.fulfill({ json: { messages, hasMore: false } })
    }
    return route.fulfill({ json: { messages: sent ? [message, sent] : [message], hasMore: true } })
  })
  return {
    ...history,
    notebook,
    calls: callLog,
    directCalls,
    draftRequests,
    learner,
    teacher,
    message,
    older,
  }
}
