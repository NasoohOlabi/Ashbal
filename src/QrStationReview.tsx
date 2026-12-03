import { Button } from '@base-ui/react/button'
import { ClipboardCheck, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import {
  StationDialog,
  stationIconButton,
  stationSessionsPath,
  type StationDialogProps,
} from './QrStationDialog'
import { accountFetch } from './accountRequest'
import { stationActivityTime } from './qrStationTime'

const reviewPageSchema = z.object({
  entries: z.array(
    z.object({
      id: z.string().min(1),
      at: z.iso.datetime({ offset: true }),
      date: z.iso.date(),
      studentName: z.string().nullable(),
    }),
  ),
  nextBefore: z.string().min(1).nullable(),
  through: z.string().min(1).nullable(),
  pendingCount: z.number().int().nonnegative(),
})
const reviewResultSchema = z.object({
  approved: z.number().int().nonnegative(),
  rejected: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
})

type ReviewPage = z.infer<typeof reviewPageSchema>
type ReviewResult = z.infer<typeof reviewResultSchema>
type Decision = 'approve' | 'reject'
type ReviewTarget = { kind: 'record'; id: string } | { kind: 'all'; through: string }
type ReviewRequest =
  { kind: 'load'; before?: string } | { kind: 'review'; decision: Decision; target: ReviewTarget }
type Confirmation = { decision: Decision; through: string; count: number }
type Feedback = { kind: 'result'; result: ReviewResult } | { kind: 'uncertain' }
const pendingCounts = { ar: new Intl.NumberFormat('ar'), en: new Intl.NumberFormat('en') }
const decisionButton = 'secondary min-h-11 min-w-11'

export function StationReview(props: StationDialogProps) {
  return (
    <StationDialog
      ar={props.ar}
      name={props.name}
      label={props.ar ? 'مراجعة الحضور' : 'Review attendance'}
      icon={ClipboardCheck}
    >
      <ReviewContent {...props} />
    </StationDialog>
  )
}

function ReviewContent({ stationId, userId, ar }: StationDialogProps) {
  const [page, setPage] = useState<ReviewPage | null>(null)
  const [busy, setBusy] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [confirm, setConfirm] = useState<Confirmation | null>(null)
  const request = useRef<AbortController | null>(null)
  const confirmButton = useRef<HTMLButtonElement>(null)
  const path = `${stationSessionsPath}/${encodeURIComponent(stationId)}/review`
  const run = useCallback(
    async (operation: ReviewRequest) => {
      if (request.current) return
      const current = new AbortController()
      request.current = current
      setBusy(true)
      setLoadError(false)
      setConfirm(null)
      if (operation.kind === 'review') {
        setFeedback(null)
        const { decision, target } = operation
        try {
          const response = await accountFetch(
            path,
            userId,
            { decision, target },
            undefined,
            undefined,
            current.signal,
          )
          if (!response.ok) throw new Error('Review request failed')
          const result = reviewResultSchema.parse(await response.json())
          if (!current.signal.aborted) setFeedback({ kind: 'result', result })
        } catch {
          if (!current.signal.aborted) setFeedback({ kind: 'uncertain' })
        }
      }

      const before = operation.kind === 'load' ? operation.before : undefined
      try {
        if (current.signal.aborted) return
        const query = before ? `?${new URLSearchParams({ before })}` : ''
        const response = await accountFetch(
          path + query,
          userId,
          undefined,
          undefined,
          undefined,
          current.signal,
        )
        if (!response.ok) throw new Error('Review queue unavailable')
        const next = reviewPageSchema.parse(await response.json())
        if (!current.signal.aborted) {
          setPage((previous) =>
            before && previous
              ? {
                  ...previous,
                  entries: [...previous.entries, ...next.entries],
                  nextBefore: next.nextBefore,
                }
              : next,
          )
        }
      } catch {
        if (!current.signal.aborted) {
          setPage(null)
          setLoadError(true)
        }
      } finally {
        if (request.current === current) request.current = null
        if (!current.signal.aborted) setBusy(false)
      }
    },
    [path, userId],
  )

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- Load the private queue when its dialog opens.
    void run({ kind: 'load' })
    return () => {
      request.current?.abort()
      request.current = null
    }
  }, [run])
  useEffect(() => {
    if (confirm) confirmButton.current?.focus()
  }, [confirm])

  const refreshLabel = ar ? 'تحديث الحضور قيد المراجعة' : 'Refresh pending attendance'
  const approveLabel = ar ? 'موافقة' : 'Approve'
  const rejectLabel = ar ? 'رفض' : 'Reject'
  const language = ar ? 'ar' : 'en'
  const count = pendingCounts[language]
  function confirmAll(decision: Decision) {
    if (page?.through) setConfirm({ decision, through: page.through, count: page.pendingCount })
  }
  const prompt = confirm
    ? ar
      ? `${confirm.decision === 'approve' ? 'الموافقة على' : 'رفض'} سجلات الحضور المعلقة (${count.format(confirm.count)})؟`
      : `${confirm.decision === 'approve' ? 'Approve' : 'Reject'} ${count.format(confirm.count)} pending ${confirm.count === 1 ? 'record' : 'records'}?`
    : ''

  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm" role="status">
          {busy
            ? ar
              ? 'جارٍ التحديث…'
              : 'Updating…'
            : page && page.pendingCount > 0
              ? ar
                ? `قيد المراجعة (${count.format(page.pendingCount)})`
                : `${count.format(page.pendingCount)} pending`
              : ''}
        </p>
        <Button
          className={stationIconButton}
          aria-label={refreshLabel}
          title={refreshLabel}
          disabled={busy}
          onClick={() => void run({ kind: 'load' })}
        >
          <RefreshCw size={18} aria-hidden="true" />
        </Button>
      </div>
      {loadError && (
        <p role="alert">
          {ar ? 'تعذر تحميل الحضور قيد المراجعة.' : 'Could not load pending attendance.'}
        </p>
      )}
      {feedback?.kind === 'uncertain' && (
        <p role="alert">{ar ? 'تعذر تأكيد نتيجة المراجعة.' : 'Could not confirm the decision.'}</p>
      )}
      {feedback?.kind === 'result' && (
        <p role="status">
          {ar
            ? `المقبولة ${count.format(feedback.result.approved)} · المرفوضة ${count.format(feedback.result.rejected)} · المتخطاة ${count.format(feedback.result.skipped)}`
            : `${count.format(feedback.result.approved)} approved · ${count.format(feedback.result.rejected)} rejected · ${count.format(feedback.result.skipped)} skipped`}
        </p>
      )}
      {page?.pendingCount === 0 && (
        <p>{ar ? 'لا توجد سجلات حضور قيد المراجعة.' : 'No pending attendance.'}</p>
      )}
      {page?.through && page.pendingCount > 0 && (
        <div className="flex flex-wrap gap-2">
          <Button className={decisionButton} disabled={busy} onClick={() => confirmAll('approve')}>
            {ar ? 'الموافقة على الكل' : 'Approve all'}
          </Button>
          <Button className={decisionButton} disabled={busy} onClick={() => confirmAll('reject')}>
            {ar ? 'رفض الكل' : 'Reject all'}
          </Button>
        </div>
      )}
      {confirm && (
        <div className="grid min-w-0 gap-2 rounded-lg border p-3" role="group" aria-label={prompt}>
          <p>{prompt}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              ref={confirmButton}
              className="primary min-h-11 min-w-11"
              onClick={() =>
                void run({
                  kind: 'review',
                  decision: confirm.decision,
                  target: { kind: 'all', through: confirm.through },
                })
              }
            >
              {confirm.decision === 'approve'
                ? ar
                  ? 'تأكيد الموافقة'
                  : 'Confirm approval'
                : ar
                  ? 'تأكيد الرفض'
                  : 'Confirm rejection'}
            </Button>
            <Button className={decisionButton} onClick={() => setConfirm(null)}>
              {ar ? 'إلغاء' : 'Cancel'}
            </Button>
          </div>
        </div>
      )}
      {!!page?.entries.length && (
        <ol className="grid min-w-0 divide-y divide-[var(--dark-border,#d8d1b8)]">
          {page.entries.map((entry) => {
            const studentName = entry.studentName ?? (ar ? 'طالب غير معروف' : 'Unknown student')
            const nameId = `station-review-${entry.id}`
            return (
              <li
                key={entry.id}
                aria-label={studentName}
                className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2"
              >
                <div className="min-w-0 break-words">
                  <strong id={nameId} className="block">
                    <bdi>{studentName}</bdi>
                  </strong>
                  <p className="text-sm">
                    {ar ? 'يوم الجلسة' : 'Session day'} <bdi>{entry.date}</bdi>
                  </p>
                  <time className="text-sm" dateTime={entry.at}>
                    {stationActivityTime[language].format(new Date(entry.at))}
                  </time>
                </div>
                <div className="flex flex-wrap gap-2">
                  {(['approve', 'reject'] as const).map((decision) => (
                    <Button
                      key={decision}
                      className={decisionButton}
                      aria-describedby={nameId}
                      disabled={busy || confirm !== null}
                      onClick={() =>
                        void run({
                          kind: 'review',
                          decision,
                          target: { kind: 'record', id: entry.id },
                        })
                      }
                    >
                      {decision === 'approve' ? approveLabel : rejectLabel}
                    </Button>
                  ))}
                </div>
              </li>
            )
          })}
        </ol>
      )}
      {page?.nextBefore && (
        <Button
          className={`${decisionButton} justify-self-start`}
          disabled={busy}
          onClick={() => void run({ kind: 'load', before: page.nextBefore ?? undefined })}
        >
          {ar ? 'سجلات معلقة أقدم' : 'Older pending records'}
        </Button>
      )}
    </div>
  )
}
