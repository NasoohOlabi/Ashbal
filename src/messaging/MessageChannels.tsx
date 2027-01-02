import { Button } from '@base-ui/react/button'
import { CheckCircle2, MessageCircle } from 'lucide-react'
import { useState } from 'react'
import { messagesInbox, openChildView, queryHref, setQuery } from '../queryState'
import { useLanguage } from '../useLanguage'
import { WorkspaceSections } from '../WorkspaceSections'
import { contactApi, familyName, type QueueEntry, type Review } from './contactApi'
import { messageLabels } from './messageLabels'
import { useContactFeed } from './useContactFeed'

export function FamilyContext({
  item,
  admin,
  ar,
}: {
  item: Review | QueueEntry
  admin: boolean
  ar: boolean
}) {
  const teacher = item.teacherName
    ? (ar ? 'المعلّم ' : 'Teacher ') + item.teacherName
    : ar
      ? 'بلا معلّم'
      : 'No assigned teacher'
  return (
    <small>
      {[item.groupName, item.courseName, admin ? teacher : null]
        .filter(Boolean)
        .map((text, index) => (
          <span key={index}>
            {index > 0 && ' · '}
            <bdi>{text}</bdi>
          </span>
        ))}
    </small>
  )
}

function ConversationList({ items, admin }: { items: QueueEntry[]; admin: boolean }) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const time = new Intl.DateTimeFormat(language, {
    timeZone: 'Asia/Damascus',
    dateStyle: 'short',
    timeStyle: 'short',
  })
  return (
    <ul className="panel messages-list">
      {items.map((item) => {
        const destination = { ...messagesInbox, messageView: 'review', messagePeer: item.id }
        const name = familyName(item, ar)
        const Icon = item.repliedBy ? CheckCircle2 : MessageCircle
        return (
          <li key={item.id}>
            <a
              href={queryHref(destination)}
              aria-label={name}
              onClick={(event) => {
                if (
                  event.button !== 0 ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.shiftKey ||
                  event.altKey
                )
                  return
                event.preventDefault()
                openChildView(destination)
              }}
            >
              <Icon size={20} aria-hidden="true" />
              <div className="contact-summary">
                <strong>
                  <bdi>{name}</bdi>
                </strong>
                <FamilyContext item={item} admin={admin} ar={ar} />
                <div className="truncate">
                  <bdi>{item.latestMessage}</bdi>
                </div>
                {item.repliedBy && (
                  <small>
                    {ar ? 'ردّ ' : 'Replied by '}
                    <bdi>{item.repliedBy}</bdi>
                  </small>
                )}
              </div>
              <time dateTime={item.updatedAt}>{time.format(new Date(item.updatedAt))}</time>
            </a>
          </li>
        )
      })}
    </ul>
  )
}

export function MessageChannels({
  userId,
  admin,
  canStart,
  review,
  whatsapp,
}: {
  userId: string
  admin: boolean
  canStart: boolean
  review: boolean
  whatsapp: boolean
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const labels = messageLabels(language)
  const [items, setItems] = useState<QueueEntry[]>()
  const [denied, setDenied] = useState(false)
  const { failed, reload } = useContactFeed(
    (signal) => contactApi.queue(userId, signal),
    (result) => setItems(result.reviews),
    () => {
      setDenied(true)
      setItems(undefined)
    },
    15000,
  )
  const waiting = items?.filter((item) => !item.repliedBy) ?? []
  const answered = items?.filter((item) => item.repliedBy) ?? []
  const title = ar ? 'للمراجعة' : 'For review'
  return (
    <>
      <WorkspaceSections className="wa-channels" label={ar ? 'قناة الرسائل' : 'Message channel'}>
        <Button
          aria-current={!whatsapp && !review ? 'page' : undefined}
          onClick={() => setQuery(messagesInbox)}
        >
          {ar ? 'أشبال' : 'Ashbal'}
        </Button>
        <Button
          aria-current={review ? 'page' : undefined}
          aria-label={title}
          onClick={() => setQuery({ ...messagesInbox, messageView: 'review' })}
        >
          {title}
          {!failed && waiting.length > 0 && (
            <span className="contact-count">{waiting.length.toLocaleString(language)}</span>
          )}
        </Button>
        {canStart && (
          <Button
            aria-current={whatsapp ? 'page' : undefined}
            onClick={() => setQuery({ ...messagesInbox, messageView: 'whatsapp' })}
          >
            {ar ? 'واتساب' : 'WhatsApp'}
          </Button>
        )}
      </WorkspaceSections>
      {review && (
        <section className="contact-queue">
          {denied ? (
            <p role="status">{labels.denied}</p>
          ) : failed ? (
            <div className="messages-load-status">
              <p role="alert">{labels.loadError}</p>
              <Button className="secondary" onClick={reload}>
                {labels.retry}
              </Button>
            </div>
          ) : !items ? (
            <p role="status">{labels.loading}</p>
          ) : (
            <>
              <h2>
                {admin
                  ? ar
                    ? 'كل المجموعات'
                    : 'All groups'
                  : ar
                    ? 'رسائل طلابي'
                    : 'My students’ messages'}
              </h2>
              {waiting.length ? (
                <ConversationList items={waiting} admin={admin} />
              ) : (
                <p>{ar ? 'لا توجد رسائل للمراجعة.' : 'No messages to review.'}</p>
              )}
              {!!answered.length && (
                <>
                  <h2>{ar ? 'تم الرد' : 'Recently answered'}</h2>
                  <ConversationList items={answered} admin={admin} />
                </>
              )}
            </>
          )}
        </section>
      )}
    </>
  )
}
