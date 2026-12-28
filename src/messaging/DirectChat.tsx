import { Button } from '@base-ui/react/button'
import { MessageCircle } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLanguage } from '../useLanguage'
import { WorkspaceBackButton } from '../WorkspaceBackButton'
import type { WorkspaceBack } from '../WorkspaceNavigation'
import { WorkspacePageHeader } from '../WorkspacePageHeader'
import {
  accessDenied,
  maximumMessageLength,
  readDirectHistory,
  readDirectRoom,
  sendDirectMessage,
  type DirectMessage,
  type DirectRoom,
  type MessageDraft,
} from './directMessagesApi'
import { ChatComposer } from './ChatComposer'
import { useChatViewport } from './useChatViewport'
import { messageLabels } from './messageLabels'

type Chat = { room: DirectRoom; messages: DirectMessage[]; hasOlder: boolean }
type ChatState = { kind: 'loading' | 'error' | 'denied' } | { kind: 'ready'; chat: Chat }
type SendState = { kind: 'sending' | 'uncertain'; draft: MessageDraft }

function mergeMessages(existing: DirectMessage[], received: DirectMessage[]) {
  const byId = new Map(existing.map((message) => [message.id, message]))
  for (const message of received) byId.set(message.id, message)
  return [...byId.values()].sort((a, b) => a.sequence - b.sequence)
}

export function DirectChat({
  userId,
  peerId,
  back,
}: {
  userId: string
  peerId: string
  back: WorkspaceBack
}) {
  const { language } = useLanguage()
  const labels = messageLabels(language)
  const [state, setState] = useState<ChatState>({ kind: 'loading' })
  const [requestVersion, setRequestVersion] = useState(0)
  const [streamVersion, setStreamVersion] = useState(0)
  const [streamError, setStreamError] = useState(false)
  const [paging, setPaging] = useState(false)
  const [pageError, setPageError] = useState(false)
  const [input, setInput] = useState('')
  const [delivery, setDelivery] = useState<SendState | null>(null)
  const [timestampMessageId, setTimestampMessageId] = useState<string | null>(null)
  const lifecycle = useRef<AbortController | null>(null)
  const pollCursor = useRef(0)
  const sendInProgress = useRef(false)
  const container = useRef<HTMLDivElement>(null)
  useChatViewport(container)
  const transcript = useRef<HTMLDivElement>(null)
  const pinToEnd = useRef(true)
  const prependTop = useRef<number | null>(null)
  const date = new Intl.DateTimeFormat(language, {
    timeZone: 'Asia/Damascus',
    dateStyle: 'medium',
    timeStyle: 'short',
  })

  function invalidate() {
    setState({ kind: 'denied' })
    setInput('')
    setDelivery(null)
    lifecycle.current?.abort()
  }

  useEffect(() => {
    const request = new AbortController()
    lifecycle.current = request
    const session = { userId, signal: request.signal }
    void readDirectRoom(session, peerId)
      .then(async (room) => {
        const history = await readDirectHistory(session, peerId)
        const messages = mergeMessages([], history.messages)
        pollCursor.current = messages.at(-1)?.sequence ?? 0
        setState({ kind: 'ready', chat: { room, messages, hasOlder: history.hasMore } })
      })
      .catch((error: unknown) => {
        if (!request.signal.aborted) setState({ kind: accessDenied(error) ? 'denied' : 'error' })
      })
    return () => request.abort()
  }, [userId, peerId, requestVersion])

  const ready = state.kind === 'ready'
  useEffect(() => {
    if (!ready) return
    const request = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    async function readNewer() {
      try {
        const history = await readDirectHistory({ userId, signal: request.signal }, peerId, {
          after: pollCursor.current,
        })
        if (history.messages.length) {
          pollCursor.current = Math.max(
            pollCursor.current,
            ...history.messages.map(({ sequence }) => sequence),
          )
          setState((current) =>
            current.kind === 'ready'
              ? {
                  kind: 'ready',
                  chat: {
                    ...current.chat,
                    messages: mergeMessages(current.chat.messages, history.messages),
                  },
                }
              : current,
          )
        }
        timer = setTimeout(() => void readNewer(), history.hasMore ? 0 : 1000)
      } catch (error) {
        if (request.signal.aborted) return
        if (accessDenied(error)) invalidate()
        else setStreamError(true)
      }
    }
    timer = setTimeout(() => void readNewer(), 1000)
    return () => {
      request.abort()
      clearTimeout(timer)
    }
  }, [ready, userId, peerId, streamVersion])

  const messages = state.kind === 'ready' ? state.chat.messages : undefined
  useLayoutEffect(() => {
    const log = transcript.current
    if (!log) return
    if (prependTop.current !== null) {
      log.scrollTop = log.scrollHeight - prependTop.current
      prependTop.current = null
    } else if (pinToEnd.current) log.scrollTop = log.scrollHeight
  }, [messages, timestampMessageId])

  // Opening the keyboard or growing a draft resizes the log without adding messages.
  useLayoutEffect(() => {
    const log = transcript.current
    if (!ready || !log) return
    const resize = new ResizeObserver(() => {
      if (pinToEnd.current) log.scrollTop = log.scrollHeight
    })
    resize.observe(log)
    return () => resize.disconnect()
  }, [ready])

  async function loadEarlier(chat: Chat) {
    const log = transcript.current
    const request = lifecycle.current
    const before = chat.messages[0]?.sequence
    if (!request || before === undefined || paging) return
    setPaging(true)
    setPageError(false)
    try {
      const history = await readDirectHistory({ userId, signal: request.signal }, peerId, {
        before,
      })
      if (log) prependTop.current = log.scrollHeight - log.scrollTop
      setState((current) =>
        current.kind === 'ready'
          ? {
              kind: 'ready',
              chat: {
                ...current.chat,
                messages: mergeMessages(current.chat.messages, history.messages),
                hasOlder: history.hasMore,
              },
            }
          : current,
      )
    } catch (error) {
      if (request.signal.aborted) return
      if (accessDenied(error)) invalidate()
      else setPageError(true)
    } finally {
      if (!request.signal.aborted) setPaging(false)
    }
  }

  const body = input.trim()
  const tooLong = [...body].length > maximumMessageLength
  const canSend = body.length > 0 && !tooLong
  const sendDisabled = !canSend || delivery?.kind === 'sending'
  async function send() {
    const request = lifecycle.current
    if (state.kind !== 'ready' || !state.chat.room.canPost || !request || sendInProgress.current)
      return
    const draft = delivery?.draft ?? (canSend ? { id: crypto.randomUUID(), body } : null)
    if (!draft) return
    sendInProgress.current = true
    setDelivery({ kind: 'sending', draft })
    try {
      const message = await sendDirectMessage({ userId, signal: request.signal }, peerId, draft)
      pinToEnd.current = true
      setState((current) =>
        current.kind === 'ready'
          ? {
              kind: 'ready',
              chat: {
                ...current.chat,
                messages: mergeMessages(current.chat.messages, [message]),
              },
            }
          : current,
      )
      setInput('')
      setDelivery(null)
    } catch (error) {
      if (request.signal.aborted) return
      if (accessDenied(error)) invalidate()
      else setDelivery({ kind: 'uncertain', draft })
    } finally {
      sendInProgress.current = false
    }
  }

  return (
    <div ref={container} className="direct-chat">
      <WorkspacePageHeader
        parent={<WorkspaceBackButton {...back} />}
        title={state.kind === 'ready' ? <bdi>{state.chat.room.peerName}</bdi> : labels.messages}
      />
      {state.kind === 'error' ? (
        <div className="messages-load-status">
          <p role="alert">{labels.loadError}</p>
          <Button
            className="secondary"
            onClick={() => {
              setState({ kind: 'loading' })
              setRequestVersion((previous) => previous + 1)
            }}
          >
            {labels.retry}
          </Button>
        </div>
      ) : state.kind === 'denied' ? (
        <p role="status">{labels.denied}</p>
      ) : state.kind === 'loading' ? (
        <p role="status">{labels.loading}</p>
      ) : state.kind === 'ready' ? (
        <>
          <div
            className="direct-chat-log"
            role="log"
            aria-label={labels.messages}
            tabIndex={0}
            ref={transcript}
            onScroll={(event) => {
              const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
              pinToEnd.current = scrollHeight - scrollTop - clientHeight < 48
            }}
          >
            {state.chat.hasOlder && (
              <Button
                className="secondary"
                disabled={paging}
                onClick={() => void loadEarlier(state.chat)}
              >
                {labels.earlier}
              </Button>
            )}
            {pageError && <p role="alert">{labels.loadError}</p>}
            {!state.chat.messages.length && (
              <p className="direct-chat-empty">
                <MessageCircle size={25} aria-hidden="true" />
                {labels.emptyChat}
              </p>
            )}
            {state.chat.messages.map((message) => {
              const expanded = timestampMessageId === message.id
              const timestampId = expanded ? `direct-chat-time-${message.id}` : undefined
              return (
                <article className="direct-chat-message" key={message.id}>
                  <Button
                    type="button"
                    className="chat-bubble"
                    data-outgoing={message.mine}
                    aria-description={message.senderName}
                    aria-expanded={expanded}
                    aria-controls={timestampId}
                    onClick={() => setTimestampMessageId(expanded ? null : message.id)}
                  >
                    <span dir="auto">{message.body}</span>
                  </Button>
                  {expanded && (
                    <time id={timestampId} dateTime={message.createdAt}>
                      {date.format(new Date(message.createdAt))}
                    </time>
                  )}
                </article>
              )
            })}
          </div>
          {streamError && (
            <Button
              className="secondary"
              onClick={() => {
                setStreamError(false)
                setStreamVersion((previous) => previous + 1)
              }}
            >
              {labels.latest}
            </Button>
          )}
          {state.chat.room.canPost ? (
            <form
              className="direct-chat-compose"
              aria-busy={delivery?.kind === 'sending'}
              onSubmit={(event) => {
                event.preventDefault()
                void send()
              }}
            >
              {delivery?.kind === 'uncertain' && <p role="alert">{labels.sendError}</p>}
              {tooLong && <p role="status">{labels.tooLong}</p>}
              <ChatComposer
                tab={
                  delivery?.kind === 'sending'
                    ? labels.sending
                    : delivery?.kind === 'uncertain'
                      ? labels.retrySend
                      : labels.privateMessage
                }
                label={labels.compose}
                value={input}
                aria-invalid={tooLong || undefined}
                enterKeyHint="send"
                readOnly={delivery !== null}
                onChange={setInput}
                onKeyDown={(event) => {
                  if (
                    event.key !== 'Enter' ||
                    event.shiftKey ||
                    event.ctrlKey ||
                    event.altKey ||
                    event.metaKey ||
                    event.nativeEvent.isComposing ||
                    event.nativeEvent.keyCode === 229
                  )
                    return
                  event.preventDefault()
                  if (!sendDisabled && !event.repeat) event.currentTarget.form?.requestSubmit()
                }}
                sendLabel={delivery?.kind === 'uncertain' ? labels.retrySend : labels.send}
                disabled={sendDisabled}
              />
            </form>
          ) : (
            <p role="status">{labels.readOnly}</p>
          )}
        </>
      ) : null}
    </div>
  )
}
