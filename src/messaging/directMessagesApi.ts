import {
  maximumMessageLength,
  messagePageSize,
  MessagingRequestError,
  readDirectContacts as contacts,
  readDirectHistory as history,
  readDirectRoom as room,
  readDirectRooms as rooms,
  sendDirectMessage as send,
  type MessageDraft,
} from '@nasooholabi/sanad-core/messaging'
import { z } from 'zod'
import { AccessDeniedEvent, NeonRequestError } from '../neon'

export { maximumMessageLength }

const directRoomSchema = z.object({
  peerId: z.uuid(),
  peerName: z.string().min(1),
  canPost: z.boolean(),
})
const directContactSchema = directRoomSchema.extend({
  canPost: z.literal(true),
  peerRole: z.enum(['teacher', 'student']),
})
const messageSchema = z.object({
  id: z.uuid(),
  sequence: z.int().positive(),
  body: z.string(),
  senderName: z.string().min(1),
  mine: z.boolean(),
  createdAt: z.iso.datetime(),
})
const historySchema = z.object({
  messages: z.array(messageSchema).max(messagePageSize),
  hasMore: z.boolean(),
})
const roomsSchema = z.array(directRoomSchema)
const contactsSchema = z.array(directContactSchema)
const pushConfigSchema = z.object({ publicKey: z.base64url().nullable() })
const pushStatusSchema = z.object({ enabled: z.boolean() })

export type DirectMessage = z.infer<typeof messageSchema>
export type DirectRoom = z.infer<typeof directRoomSchema>
export type DirectContact = z.infer<typeof directContactSchema>
export type { MessageDraft }

type Session = { userId: string; signal: AbortSignal }

// Losing one conversation (403) is local to the inbox. Only a missing
// session (401) should retire the entire workspace.
function unauthorized(userId: string) {
  window.dispatchEvent(new AccessDeniedEvent(userId, 401))
}

async function project<T>({ signal }: Session, response: Promise<unknown>, schema: z.ZodType<T>) {
  const raw = await response.catch((cause: unknown) => {
    if (cause instanceof MessagingRequestError) throw new NeonRequestError(cause.status)
    throw cause
  })
  signal.throwIfAborted()
  return schema.parse(raw)
}

export function readDirectRooms(session: Session) {
  return project(session, rooms({ ...session, onUnauthorized: unauthorized }), roomsSchema)
}

export function readDirectContacts(session: Session) {
  return project(session, contacts({ ...session, onUnauthorized: unauthorized }), contactsSchema)
}

export function readDirectRoom(session: Session, peerId: string) {
  return project(
    session,
    room({ ...session, onUnauthorized: unauthorized }, peerId),
    directRoomSchema,
  )
}

type HistoryPage = { before: number } | { after: number }

export function readDirectHistory(session: Session, peerId: string, page?: HistoryPage) {
  return project(
    session,
    history({ ...session, onUnauthorized: unauthorized }, peerId, page),
    historySchema,
  )
}

export function sendDirectMessage(session: Session, peerId: string, draft: MessageDraft) {
  return project(
    session,
    send({ ...session, onUnauthorized: unauthorized }, peerId, draft),
    messageSchema,
  )
}

// Keep the full browser subscription, including its expiration, and the
// existing opt-in/status/disable contract for this installation.
async function pushRequest({ userId, signal }: Session, body?: object): Promise<unknown> {
  const headers = new Headers({ 'X-User-Id': userId })
  if (body) headers.set('Content-Type', 'application/json')
  const response = await fetch('/api/messages/direct/push', {
    method: body ? 'POST' : 'GET',
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
    cache: 'no-store',
    credentials: 'same-origin',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  })
  signal.throwIfAborted()
  if (response.status === 401) unauthorized(userId)
  if (!response.ok) throw new NeonRequestError(response.status)
  const raw: unknown = await response.json()
  signal.throwIfAborted()
  return raw
}

export async function readPushKey(session: Session) {
  return pushConfigSchema.parse(await pushRequest(session)).publicKey
}

export async function setPushSubscription(
  session: Session,
  action:
    | { action: 'status' | 'disable'; endpoint: string }
    | { action: 'enable'; subscription: PushSubscriptionJSON; language: 'en' | 'ar' },
) {
  return pushStatusSchema.parse(await pushRequest(session, action)).enabled
}

export function accessDenied(cause: unknown) {
  return cause instanceof NeonRequestError && (cause.status === 401 || cause.status === 403)
}
