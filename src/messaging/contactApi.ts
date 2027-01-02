import { z } from 'zod'
import { AccessDeniedEvent, NeonRequestError } from '../neon'
import { sessionFetch } from '../sessionFetch'

const timestamp = z.iso.datetime({ offset: true })
const messages = z.array(
  z.strictObject({
    id: z.uuid(),
    body: z.string(),
    mine: z.boolean(),
    createdAt: timestamp,
  }),
)
const history = z.strictObject({ messages })
const context = z.object({
  studentName: z.string(),
  guardian: z.boolean(),
  courseName: z.string().nullable(),
  groupName: z.string().nullable(),
  teacherName: z.string().nullable(),
  repliedBy: z.string().nullable(),
})
const queue = z.object({
  reviews: z.array(
    context.extend({ id: z.uuid(), updatedAt: timestamp, latestMessage: z.string() }),
  ),
})
export const pagePreview = z.object({ page: z.int().min(1).max(604), date: z.iso.date() })
const review = context.extend({
  revision: z.string(),
  messages,
  draft: z.string(),
  evidence: z.array(z.string()),
  replyOnlyDraft: z.string(),
  aiDraft: z.boolean(),
  action: pagePreview.extend({ points: z.number() }).nullable(),
  canRecord: z.boolean(),
})
const receipt = z.object({ sent: z.literal(true) })

export type ContactMessage = z.infer<typeof messages>[number]
export type QueueEntry = z.infer<typeof queue>['reviews'][number]
export type Review = z.infer<typeof review>
export type Preview = z.infer<typeof pagePreview>
export function familyName(item: Review | QueueEntry, ar: boolean) {
  return item.guardian ? (ar ? 'ولي أمر ' : 'Guardian of ') + item.studentName : item.studentName
}

export type Decision = {
  id: string
  operationId: string
  revision: string
  body: string
  action: Review['action']
  preview: Preview | null
}

async function post<T>(
  userId: string,
  signal: AbortSignal,
  endpoint: string,
  body: object,
  schema: z.ZodType<T>,
) {
  const response = await sessionFetch('/api/messages/contact-admin/' + endpoint, {
    method: 'POST',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    headers: { 'X-User-Id': userId, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  signal.throwIfAborted()
  if (response.status === 401) window.dispatchEvent(new AccessDeniedEvent(userId, 401))
  if (!response.ok) throw new NeonRequestError(response.status)
  const raw: unknown = await response.json()
  signal.throwIfAborted()
  return schema.parse(raw)
}

export const contactApi = {
  history: (userId: string, signal: AbortSignal, studentId?: string) =>
    post(userId, signal, 'history', { studentId }, history),
  send: (
    userId: string,
    signal: AbortSignal,
    draft: { id: string; body: string },
    studentId?: string,
  ) => post(userId, signal, 'send', { studentId, ...draft }, history),
  queue: (userId: string, signal: AbortSignal) => post(userId, signal, 'queue', {}, queue),
  review: (userId: string, signal: AbortSignal, id: string, preview: Preview | null) =>
    post(userId, signal, 'review', { id, ...preview }, review),
  decide: (userId: string, signal: AbortSignal, decision: Decision) =>
    post(userId, signal, 'decide', decision, receipt),
}
