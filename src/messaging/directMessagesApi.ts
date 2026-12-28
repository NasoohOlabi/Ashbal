import { z } from 'zod'
import { AccessDeniedEvent, NeonRequestError } from '../neon'

export const maximumMessageLength = 2000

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
const historySchema = z.object({ messages: z.array(messageSchema).max(50), hasMore: z.boolean() })
const roomsSchema = z.object({ rooms: z.array(directRoomSchema) })
const contactsSchema = z.object({ rooms: z.array(directContactSchema) })
const roomSchema = z.object({ room: directRoomSchema })
const sentSchema = z.object({ message: messageSchema })
const pushConfigSchema = z.object({ publicKey: z.base64url().nullable() })
const pushStatusSchema = z.object({ enabled: z.boolean() })

export type DirectMessage = z.infer<typeof messageSchema>
export type DirectRoom = z.infer<typeof directRoomSchema>
export type DirectContact = z.infer<typeof directContactSchema>
export type MessageDraft = { id: string; body: string }

type Session = { userId: string; signal: AbortSignal }

async function request<Schema extends z.ZodType>(
  { userId, signal }: Session,
  path: string,
  schema: Schema,
  body?: object,
): Promise<z.output<Schema>> {
  const headers = new Headers({ 'X-User-Id': userId })
  if (body) headers.set('Content-Type', 'application/json')
  const response = await fetch(`/api/messages/direct/${path}`, {
    method: body ? 'POST' : 'GET',
    headers,
    body: body && JSON.stringify(body),
    cache: 'no-store',
    credentials: 'same-origin',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  })
  signal.throwIfAborted()
  if (response.status === 401) window.dispatchEvent(new AccessDeniedEvent(userId, 401))
  if (!response.ok) throw new NeonRequestError(response.status)
  const result = schema.parse(await response.json())
  signal.throwIfAborted()
  return result
}

export async function readDirectRooms(session: Session) {
  return (await request(session, 'rooms', roomsSchema)).rooms
}

export async function readDirectContacts(session: Session) {
  return (await request(session, 'contacts', contactsSchema)).rooms
}

export async function readDirectRoom(session: Session, peerId: string) {
  const query = new URLSearchParams({ peerId })
  const { room } = await request(session, `room?${query}`, roomSchema)
  if (room.peerId !== peerId) throw new Error('Unexpected direct conversation')
  return room
}

type HistoryPage = { before: number } | { after: number }

export function readDirectHistory(session: Session, peerId: string, page?: HistoryPage) {
  const query = new URLSearchParams({ peerId })
  if (page && 'before' in page) query.set('before', String(page.before))
  if (page && 'after' in page) {
    query.set('after', String(page.after))
    query.set('wait', '1')
  }
  return request(session, `history?${query}`, historySchema)
}

export async function sendDirectMessage(session: Session, peerId: string, draft: MessageDraft) {
  const { message } = await request(session, 'send', sentSchema, { peerId, ...draft })
  if (message.id !== draft.id || !message.mine) throw new Error('Unexpected direct message')
  return message
}

export async function readPushKey(session: Session) {
  return (await request(session, 'push', pushConfigSchema)).publicKey
}

export async function setPushSubscription(
  session: Session,
  action:
    | { action: 'status' | 'disable'; endpoint: string }
    | { action: 'enable'; subscription: PushSubscriptionJSON; language: 'en' | 'ar' },
) {
  return (await request(session, 'push', pushStatusSchema, action)).enabled
}

export function accessDenied(cause: unknown) {
  return cause instanceof NeonRequestError && (cause.status === 401 || cause.status === 403)
}
