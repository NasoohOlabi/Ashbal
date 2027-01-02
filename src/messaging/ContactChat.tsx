import { composerKey } from '@nasooholabi/sanad-core/messaging'
import { Button } from '@base-ui/react/button'
import { MessageCircle } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AshbalLogo } from '../brand/components'
import { courseName, courseNameArCompact, courseNameEn } from '../brand/names'
import type { CachedAccess } from '../offlineAccess'
import { messagesInbox, openChildView, queryHref } from '../queryState'
import { useLanguage } from '../useLanguage'
import { WorkspaceBackButton } from '../WorkspaceBackButton'
import type { WorkspaceBack } from '../WorkspaceNavigation'
import { WorkspacePageHeader } from '../WorkspacePageHeader'
import { ChatComposer } from './ChatComposer'
import { contactApi, type ContactMessage } from './contactApi'
import { maximumMessageLength, type MessageDraft } from './directMessagesApi'
import { messageLabels } from './messageLabels'
import { useChatViewport } from './useChatViewport'
import { unavailable, useContactFeed, useMessagesOnline } from './useContactFeed'
import './messages.css'
import './contact.css'

function contactLabel(ar: boolean) {
  return ar ? 'تواصل مع الإدارة' : 'Contact admin'
}

export function ContactEntry({ studentId = '' }: { studentId?: string }) {
  const ar = useLanguage().language === 'ar'
  const destination = { ...messagesInbox, messageView: 'contact', student: studentId }
  return (
    <a
      className="panel contact-entry"
      aria-label={contactLabel(ar)}
      href={queryHref(destination)}
      onClick={(event) => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
          return
        event.preventDefault()
        openChildView(destination)
      }}
    >
      <span aria-hidden="true">
        <AshbalLogo markOnly />
      </span>
      <span>
        <strong>{contactLabel(ar)}</strong>
        <small>{courseName(ar)}</small>
      </span>
    </a>
  )
}

export function ContactTranscript({ messages }: { messages: ContactMessage[] }) {
  const { language } = useLanguage()
  const labels = messageLabels(language)
  const log = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const date = new Intl.DateTimeFormat(language, {
    timeZone: 'Asia/Damascus',
    dateStyle: 'medium',
    timeStyle: 'short',
  })
  const lastId = messages.at(-1)?.id
  useLayoutEffect(() => {
    const element = log.current
    if (!element) return
    function scroll() {
      if (element && pinned.current) element.scrollTop = element.scrollHeight
    }
    scroll()
    const observer = new ResizeObserver(scroll)
    observer.observe(element)
    return () => observer.disconnect()
  }, [lastId])
  return (
    <div
      ref={log}
      className="direct-chat-log"
      role="log"
      tabIndex={0}
      aria-label={labels.messages}
      onScroll={({ currentTarget: element }) => {
        pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48
      }}
    >
      {!messages.length && (
        <p className="direct-chat-empty">
          <MessageCircle size={25} aria-hidden="true" />
          {labels.emptyChat}
        </p>
      )}
      {messages.map((message) => (
        <article className="direct-chat-message" key={message.id}>
          <div className="chat-bubble" data-outgoing={message.mine}>
            <span>
              <bdi>{message.body}</bdi>
            </span>
          </div>
          <time dateTime={message.createdAt}>{date.format(new Date(message.createdAt))}</time>
        </article>
      ))}
    </div>
  )
}

export function ContactChat({
  userId,
  child,
  back,
  cached,
}: {
  userId: string
  child?: { studentId: string; name: string }
  back: WorkspaceBack
  cached?: CachedAccess
}) {
  const { language } = useLanguage()
  const labels = messageLabels(language)
  const online = useMessagesOnline() && !cached
  const [messages, setMessages] = useState<ContactMessage[]>()
  const [reconnecting, setReconnecting] = useState(false)
  const [input, setInput] = useState('')
  const [denied, setDenied] = useState(false)
  const [sending, setSending] = useState(false)
  const [retry, setRetry] = useState<MessageDraft>()
  const submit = useRef<AbortController | null>(null)
  const container = useRef<HTMLDivElement>(null)
  useChatViewport(container)
  useEffect(() => () => submit.current?.abort(), [])
  useEffect(() => {
    const disconnected = () => setReconnecting(true)
    window.addEventListener('offline', disconnected)
    return () => window.removeEventListener('offline', disconnected)
  }, [])
  function invalidate() {
    setMessages(undefined)
    setInput('')
    setRetry(undefined)
    setDenied(true)
    submit.current?.abort()
  }
  const { failed, reload } = useContactFeed(
    (signal) => contactApi.history(userId, signal, child?.studentId),
    (data) => {
      setReconnecting(false)
      setMessages(data.messages)
      // Check for a committed send whose response was lost before retrying.
      if (retry && data.messages.some((message) => message.mine && message.id === retry.id)) {
        setInput('')
        setRetry(undefined)
      }
    },
    invalidate,
    3000,
    !online || sending || denied,
  )
  const body = input.trim()
  const tooLong = [...body].length > maximumMessageLength
  const disabled = !online || reconnecting || sending || tooLong || !body
  async function send() {
    if (disabled || submit.current) return
    const request = new AbortController()
    submit.current = request
    setSending(true)
    const draft = retry ?? { id: crypto.randomUUID(), body }
    try {
      const result = await contactApi.send(userId, request.signal, draft, child?.studentId)
      setMessages(result.messages)
      setInput('')
      setRetry(undefined)
    } catch (error) {
      if (request.signal.aborted) return
      if (unavailable(error)) invalidate()
      else setRetry(draft)
    } finally {
      submit.current = null
      setSending(false)
    }
  }
  return (
    <div className="direct-chat" ref={container}>
      <WorkspacePageHeader
        parent={<WorkspaceBackButton {...back} />}
        title={
          <span className="contact-heading">
            <span aria-hidden="true">
              <AshbalLogo markOnly />
            </span>
            {language === 'ar' ? 'إدارة ' + courseNameArCompact : courseNameEn + ' team'}
          </span>
        }
      >
        {child && online && !denied && !reconnecting && (
          <bdi className="contact-child">{child.name}</bdi>
        )}
      </WorkspacePageHeader>
      {denied ? (
        <p role="status">{labels.denied}</p>
      ) : (
        <>
          {failed && online && (
            <div className="messages-load-status">
              <p role="alert">{labels.loadError}</p>
              <Button className="secondary" onClick={reload}>
                {labels.retry}
              </Button>
            </div>
          )}
          {!online && (
            <div className="messages-load-status">
              <p role="status">{labels.offline}</p>
              {cached?.offline && (
                <Button className="secondary" onClick={cached.reconnect}>
                  {labels.retry}
                </Button>
              )}
            </div>
          )}
          {messages && online && !reconnecting ? (
            <ContactTranscript messages={messages} />
          ) : (
            online && !failed && <p role="status">{labels.loading}</p>
          )}
          {messages && (
            <form
              className="direct-chat-compose"
              aria-busy={sending}
              onSubmit={(event) => {
                event.preventDefault()
                void send()
              }}
            >
              {retry && <p role="alert">{labels.sendError}</p>}
              {tooLong && <p role="status">{labels.tooLong}</p>}
              <ChatComposer
                tab={labels.privateMessage}
                label={labels.compose}
                value={input}
                aria-invalid={tooLong || undefined}
                enterKeyHint="send"
                readOnly={sending || !!retry}
                onChange={setInput}
                onKeyDown={(event) => {
                  const action = composerKey(event.nativeEvent, disabled)
                  if (action === 'native') return
                  event.preventDefault()
                  if (action === 'send') event.currentTarget.form?.requestSubmit()
                }}
                sendLabel={retry ? labels.retrySend : labels.send}
                disabled={disabled}
              />
            </form>
          )}
        </>
      )}
    </div>
  )
}
