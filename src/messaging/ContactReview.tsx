import { Button } from '@base-ui/react/button'
import { BookOpen, Check, FilePlus2, MessageCircle, Pencil, Send } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { NeonRequestError } from '../neon'
import { attendanceToday } from '../queryState'
import { localizedDynamic, NumericField } from '../ui'
import { useLanguage } from '../useLanguage'
import { WorkspaceBackButton } from '../WorkspaceBackButton'
import type { WorkspaceBack } from '../WorkspaceNavigation'
import { WorkspacePageHeader } from '../WorkspacePageHeader'
import { ContactTranscript } from './ContactChat'
import {
  contactApi,
  familyName,
  pagePreview,
  type Decision,
  type Preview,
  type Review,
} from './contactApi'
import { maximumMessageLength } from './directMessagesApi'
import { FamilyContext } from './MessageChannels'
import { messageLabels } from './messageLabels'
import { unavailable, useContactFeed } from './useContactFeed'

function EditPage({
  initial,
  onCancel,
  onPreview,
}: {
  initial: Preview | null
  onCancel: () => void
  onPreview: (page: Preview) => void
}) {
  const ar = useLanguage().language === 'ar'
  const [page, setPage] = useState(initial?.page.toString() ?? '')
  const [date, setDate] = useState(initial?.date ?? '')
  const parsed = pagePreview.safeParse({ page: /^\d+$/.test(page) ? Number(page) : null, date })
  return (
    <form
      className="contact-page"
      onSubmit={(event) => {
        event.preventDefault()
        if (parsed.success) onPreview(parsed.data)
      }}
    >
      <NumericField
        label={localizedDynamic(ar ? 'الصفحة' : 'Page')}
        min={1}
        max={604}
        required
        value={page}
        onChange={(event) =>
          setPage(
            event.currentTarget.value.replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) % 16)),
          )
        }
      />
      <label>
        {ar ? 'تاريخ الحفظ' : 'Memorization date'}
        <input
          type="date"
          max={attendanceToday()}
          min="0001-01-01"
          required
          value={date}
          onChange={(event) => setDate(event.currentTarget.value)}
        />
      </label>
      <Button className="secondary" type="submit" disabled={!parsed.success}>
        {ar ? 'معاينة' : 'Preview'}
      </Button>
      <Button className="secondary" type="button" onClick={onCancel}>
        {ar ? 'إلغاء' : 'Cancel'}
      </Button>
    </form>
  )
}

type Props = { userId: string; id: string; back: WorkspaceBack; admin: boolean }

function PageImpact({ review, ar }: { review: Review; ar: boolean }) {
  const action = review.action
  if (!action) return null
  return (
    <div className="contact-impact">
      <strong>
        {ar ? 'الصفحة' : 'Page'} {action.page}
      </strong>
      <strong>
        <bdi>+{action.points}</bdi> {ar ? 'نقطة' : 'points'}
      </strong>
      <small>
        <bdi>{review.courseName}</bdi> · <bdi>{action.date}</bdi>
      </small>
    </div>
  )
}

export function ContactReview({ userId, id, back, admin }: Props) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const labels = messageLabels(language)
  const [review, setReview] = useState<Review>()
  const [preview, setPreview] = useState<Preview | null>(null)
  const [editing, setEditing] = useState(false)
  const [replyOnly, setReplyOnly] = useState(false)
  const [manual, setManual] = useState(false)
  const [edit, setEdit] = useState<string>()
  const [previous, setPrevious] = useState<string>()
  const [changed, setChanged] = useState(false)
  const [denied, setDenied] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [sending, setSending] = useState(false)
  const [retry, setRetry] = useState<Decision>()
  const [confirmation, setConfirmation] = useState<Decision>()
  const submit = useRef<AbortController | null>(null)
  useEffect(() => () => submit.current?.abort(), [])
  function invalidate() {
    setReview(undefined)
    setEdit(undefined)
    setPrevious(undefined)
    setConfirmation(undefined)
    setRetry(undefined)
    setPreview(null)
    setDenied(true)
    submit.current?.abort()
  }
  function refresh(next: Preview | null) {
    setRefreshing(true)
    setPreview(next)
    setEditing(false)
    setConfirmation(undefined)
    reload()
  }
  function resetEditor() {
    setReplyOnly(false)
    setManual(false)
    setEdit(undefined)
    setEditing(false)
    setConfirmation(undefined)
  }
  const { failed, reload } = useContactFeed(
    (signal) => contactApi.review(userId, signal, id, preview),
    (data) => {
      if (review && review.revision !== data.revision) {
        setRetry(undefined)
        const newMessage = review.messages.at(-1)?.id !== data.messages.at(-1)?.id
        if (!data.repliedBy && !review.repliedBy) {
          if (!refreshing || newMessage || !!edit) setChanged(true)
          if (edit) setPrevious(edit)
        } else {
          setChanged(false)
          setPrevious(undefined)
        }
        resetEditor()
        if (newMessage && preview) {
          setRefreshing(true)
          setPreview(null)
          return
        }
      }
      setReview(data)
      setRefreshing(false)
    },
    invalidate,
    10000,
    denied || sending,
    preview,
  )
  const action = review?.action
  const proposed = action && review.canRecord
  const record = proposed && !replyOnly
  const suggestion = action && !record ? review.replyOnlyDraft : (review?.draft ?? '')
  const reply = edit ?? suggestion
  const body = reply.trim()
  const tooLong = [...body].length > maximumMessageLength
  const disabled = !body || tooLong || changed || failed || refreshing || sending || editing
  async function send(decision: Decision) {
    if (
      submit.current ||
      !navigator.onLine ||
      !review ||
      review.repliedBy ||
      decision.revision !== review.revision
    )
      return
    const request = new AbortController()
    submit.current = request
    setSending(true)
    try {
      await contactApi.decide(userId, request.signal, decision)
      setRetry(undefined)
      resetEditor()
      refresh(null)
    } catch (error) {
      if (request.signal.aborted) return
      if (unavailable(error)) invalidate()
      else if (
        error instanceof NeonRequestError &&
        (error.status === 409 || error.status === 400)
      ) {
        setRetry(undefined)
        setChanged(true)
        refresh(null)
      } else setRetry(decision)
    } finally {
      submit.current = null
      setSending(false)
    }
  }
  function approve() {
    if (!review || disabled || submit.current || review.repliedBy) return
    const decision = {
      id,
      operationId: crypto.randomUUID(),
      revision: review.revision,
      body,
      preview,
      action: record ? review.action : null,
    }
    if (record) setConfirmation(decision)
    else void send(decision)
  }
  const approval = retry ?? confirmation
  const Icon = action ? FilePlus2 : BookOpen
  return (
    <div className="contact-review">
      <WorkspacePageHeader
        parent={<WorkspaceBackButton {...back} />}
        title={review ? <bdi>{familyName(review, ar)}</bdi> : labels.messages}
      >
        {review && <FamilyContext item={review} admin={admin} ar={ar} />}
      </WorkspacePageHeader>
      {denied ? (
        <p role="status">{labels.denied}</p>
      ) : failed ? (
        <div className="messages-load-status">
          <p role="alert">{labels.loadError}</p>
          <Button className="secondary" onClick={() => refresh(null)}>
            {labels.retry}
          </Button>
        </div>
      ) : !review || refreshing ? (
        <p role="status">{labels.loading}</p>
      ) : (
        <>
          <ContactTranscript messages={review.messages} />
          {review.repliedBy ? (
            <div className="contact-result" role="status">
              <strong>
                <Check size={18} aria-hidden="true" />
                {ar ? 'ردّ ' : 'Replied by '}
                <bdi>{review.repliedBy}</bdi>
              </strong>
              {action ? (
                <PageImpact review={review} ar={ar} />
              ) : (
                <p>{ar ? 'أُرسل الرد فقط. لم يتغيّر السجلّ.' : 'Reply sent. No record changed.'}</p>
              )}
            </div>
          ) : approval ? (
            <div className="panel contact-confirm">
              {approval.action && (
                <>
                  <h2>{ar ? 'هل تحقّقت من الحفظ؟' : 'Have you verified the recitation?'}</h2>
                  <PageImpact review={review} ar={ar} />
                </>
              )}
              <strong>{ar ? 'الرسالة التي ستصل إلى الأسرة' : 'Message to the family'}</strong>
              <p>
                <bdi>{approval.body}</bdi>
              </p>
              {retry && <p role="alert">{labels.sendError}</p>}
              <Button className="primary" disabled={sending} onClick={() => void send(approval)}>
                <Check size={18} aria-hidden="true" />
                {retry ? labels.retrySend : ar ? 'نعم، سجّل وأرسل' : 'Yes, record & send'}
              </Button>
              {!retry && (
                <Button
                  className="secondary"
                  disabled={sending}
                  onClick={() => setConfirmation(undefined)}
                >
                  {ar ? 'رجوع للتعديل' : 'Back to editing'}
                </Button>
              )}
            </div>
          ) : (
            <div className="contact-decision">
              {changed && (
                <div className="contact-changed" role="alert">
                  <p>
                    {ar
                      ? 'تغيّرت المحادثة أو السجلات. راجع آخر التفاصيل والرد.'
                      : 'Messages or records changed. Check the latest details and your reply.'}
                  </p>
                  {previous && (
                    <details>
                      <summary>{ar ? 'تعديلاتك السابقة' : 'Your previous edits'}</summary>
                      <p>
                        <bdi>{previous}</bdi>
                      </p>
                    </details>
                  )}
                  <Button
                    className="secondary"
                    onClick={() => {
                      setChanged(false)
                      setPrevious(undefined)
                    }}
                  >
                    {ar ? 'راجعت التغييرات' : 'I reviewed the changes'}
                  </Button>
                </div>
              )}
              {action && !record ? (
                <div className="contact-evidence">
                  {!review.canRecord && (
                    <>
                      <h2>
                        <FilePlus2 size={18} aria-hidden="true" />
                        {ar ? 'إجراء مقترح' : 'Proposed action'}
                      </h2>
                      <PageImpact review={review} ar={ar} />
                      {review.evidence.map((line, i) => (
                        <p key={i}>
                          <bdi>{line}</bdi>
                        </p>
                      ))}
                    </>
                  )}
                  <h2>
                    <MessageCircle size={18} aria-hidden="true" />
                    {ar ? 'رد فقط' : 'Reply only'}
                  </h2>
                  <p>
                    {ar
                      ? 'لن تُسجّل الصفحة ولن تُضاف أي نقاط.'
                      : 'The page and points will stay unchanged.'}
                  </p>
                </div>
              ) : (
                (!!review.evidence.length || action || review.canRecord) && (
                  <div className="contact-evidence">
                    {(!!review.evidence.length || action) && (
                      <h2>
                        <Icon size={18} aria-hidden="true" />
                        {action
                          ? ar
                            ? 'إجراء مقترح'
                            : 'Proposed action'
                          : ar
                            ? 'سجل الحفظ'
                            : 'Memorization records'}
                      </h2>
                    )}
                    <PageImpact review={review} ar={ar} />
                    {review.evidence.map((line, i) => (
                      <p key={i}>
                        <bdi>{line}</bdi>
                      </p>
                    ))}
                    {review.canRecord &&
                      (editing ? (
                        <EditPage
                          initial={action ?? preview}
                          onCancel={() => setEditing(false)}
                          onPreview={refresh}
                        />
                      ) : (
                        <div className="contact-actions">
                          <Button disabled={changed || sending} onClick={() => setEditing(true)}>
                            {action
                              ? ar
                                ? 'تعديل الصفحة أو التاريخ'
                                : 'Edit page or date'
                              : ar
                                ? 'معاينة تسجيل صفحة'
                                : 'Preview a page record'}
                          </Button>
                          {preview && (
                            <Button disabled={sending} onClick={() => refresh(null)}>
                              {ar ? 'إلغاء التعديل' : 'Discard changes'}
                            </Button>
                          )}
                        </div>
                      ))}
                  </div>
                )
              )}
              {!editing && (
                <>
                  <div className="contact-caption">
                    <label htmlFor="contact-reply">
                      {manual || !suggestion
                        ? ar
                          ? 'ردّك'
                          : 'Your reply'
                        : ar
                          ? 'مسودة الرد'
                          : 'Draft reply'}
                    </label>
                    <small>
                      {!manual && review.aiDraft && !!suggestion && (!action || record)
                        ? ar
                          ? 'بالذكاء الاصطناعي · خاصة'
                          : 'AI suggestion · Private'
                        : ar
                          ? 'خاص'
                          : 'Private'}
                    </small>
                  </div>
                  <textarea
                    id="contact-reply"
                    rows={3}
                    value={reply}
                    readOnly={sending}
                    autoComplete="off"
                    dir={reply ? 'auto' : undefined}
                    onChange={(event) => setEdit(event.currentTarget.value)}
                  />
                  {tooLong && <p role="status">{labels.tooLong}</p>}
                  <Button className="primary" disabled={disabled} onClick={approve}>
                    {record ? (
                      <FilePlus2 size={18} aria-hidden="true" />
                    ) : (
                      <Send size={18} aria-hidden="true" className="icon-directional" />
                    )}
                    {record
                      ? ar
                        ? 'تسجيل الصفحة وإرسال الرد'
                        : 'Record page & send'
                      : ar
                        ? 'اعتماد وإرسال'
                        : 'Approve & send'}
                  </Button>
                  {proposed && (
                    <Button
                      className="secondary"
                      disabled={sending}
                      onClick={() => {
                        setReplyOnly(!replyOnly)
                        setManual(false)
                        setEdit(undefined)
                      }}
                    >
                      {replyOnly
                        ? ar
                          ? 'العودة إلى اقتراح التسجيل'
                          : 'Restore page proposal'
                        : ar
                          ? 'الرد دون تسجيل الصفحة'
                          : 'Reply without recording'}
                    </Button>
                  )}
                  {(!!suggestion || manual) && (
                    <Button
                      disabled={sending}
                      onClick={() => {
                        if (action) setReplyOnly(true)
                        setManual(!manual)
                        setEdit(manual ? undefined : '')
                        if (!manual) document.getElementById('contact-reply')?.focus()
                      }}
                    >
                      <Pencil size={16} aria-hidden="true" />
                      {manual
                        ? ar
                          ? 'استعادة المسودة'
                          : 'Restore draft'
                        : ar
                          ? 'كتابة رد جديد'
                          : 'Write my own reply'}
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}
