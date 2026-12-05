import { Popover } from '@base-ui/react/popover'
import { FileDown } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { accountFetch } from './accountRequest'

const reportSchema = z.object({
  attendance: z.array(
    z.object({
      rank: z.number().int().positive(),
      name: z.string(),
      presentDays: z.number().int().positive(),
    }),
  ),
})
export type DawnRankRow = z.infer<typeof reportSchema>['attendance'][number]
type Report = { phase: 'loading' | 'error' } | { phase: 'ready'; rows: DawnRankRow[] }

export function DawnReport({ userId, ar }: { userId: string; ar: boolean }) {
  const request = useRef<AbortController | null>(null)
  const [report, setReport] = useState<Report>({ phase: 'loading' })
  const [count, setCount] = useState('')
  const [downloading, setDownloading] = useState(false)
  const [downloadFailed, setDownloadFailed] = useState(false)
  useEffect(() => () => request.current?.abort(), [])
  const normalized = count.trim().replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) % 16))
  const valid =
    normalized === '' || (/^\d+$/.test(normalized) && Number.isSafeInteger(Number(normalized)))
  const matching =
    report.phase === 'ready'
      ? report.rows.filter((row) => normalized === '' || row.presentDays === Number(normalized))
      : []
  const label = ar ? 'تصدير ترتيب الحضور PDF' : 'Export attendance ranking PDF'

  function load() {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setReport({ phase: 'loading' })
    setDownloadFailed(false)
    void accountFetch(
      '/api/dawn-report',
      userId,
      undefined,
      undefined,
      undefined,
      controller.signal,
    )
      .then(async (response) => {
        if (!response.ok) throw new Error('Report unavailable')
        const { attendance } = reportSchema.parse(await response.json())
        if (!controller.signal.aborted) setReport({ phase: 'ready', rows: attendance })
      })
      .catch(() => {
        if (!controller.signal.aborted) setReport({ phase: 'error' })
      })
  }

  return (
    <Popover.Root
      onOpenChange={(open) => {
        if (open) load()
        else request.current?.abort()
      }}
    >
      <Popover.Trigger
        aria-label={label}
        title={label}
        className="secondary table-control-trigger inline-flex h-11 w-11 items-center justify-center p-0"
      >
        <FileDown size={19} aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner sideOffset={8} align="end" className="z-50">
          <Popover.Popup
            className="w-67 max-w-[calc(100vw-2rem)] rounded-xl border border-[var(--dark-border,#d9d5c0)] bg-[var(--dark-raised,#fffdf7)] p-3.5 text-[var(--dark-text,#393d28)] shadow-xl"
            dir={ar ? 'rtl' : 'ltr'}
          >
            <Popover.Title className="font-semibold">
              {ar ? 'تصدير ترتيب الحضور' : 'Export attendance ranking'}
            </Popover.Title>
            <label className="mt-2.5 block text-sm">
              {ar ? 'عدد مرات الحضور' : 'Exact present count'}
              <input
                className="table-filter mt-1 block w-full"
                type="text"
                inputMode="numeric"
                placeholder={ar ? 'جميع الأعداد' : 'Any count'}
                autoComplete="off"
                aria-invalid={!valid}
                value={count}
                onChange={(event) => setCount(event.target.value)}
              />
            </label>
            <button
              type="button"
              className="primary mt-3 min-h-11 w-full"
              disabled={
                report.phase === 'loading' ||
                downloading ||
                (report.phase === 'ready' && (!valid || !matching.length))
              }
              onClick={() => {
                if (report.phase === 'error') {
                  load()
                  return
                }
                if (report.phase !== 'ready') return
                setDownloading(true)
                setDownloadFailed(false)
                void import('./dawnReportPdf')
                  .then(({ downloadDawnReport }) =>
                    downloadDawnReport({ rows: matching, ranking: report.rows, ar }),
                  )
                  .catch(() => setDownloadFailed(true))
                  .finally(() => setDownloading(false))
              }}
            >
              {report.phase === 'error'
                ? ar
                  ? 'إعادة المحاولة'
                  : 'Retry'
                : downloading
                  ? ar
                    ? 'جارٍ التنزيل…'
                    : 'Downloading…'
                  : ar
                    ? 'تنزيل PDF'
                    : 'Download PDF'}
            </button>
            <div className="mt-2 text-sm" aria-live="polite">
              {!valid && <p>{ar ? 'أدخل عدداً صحيحاً.' : 'Enter a whole number.'}</p>}
              {report.phase === 'loading' && <p>{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>}
              {report.phase === 'error' && (
                <p>{ar ? 'تعذر تحميل التقرير.' : 'Could not load report.'}</p>
              )}
              {downloadFailed && <p>{ar ? 'تعذر تنزيل الملف.' : 'Could not download the file.'}</p>}
              {report.phase === 'ready' && valid && !downloadFailed && (
                <p>
                  {matching.length
                    ? ar
                      ? `النتائج: ${new Intl.NumberFormat('ar-SY-u-nu-arab').format(matching.length)}`
                      : `Matching rows: ${matching.length}`
                    : ar
                      ? 'لا توجد نتائج مطابقة.'
                      : 'No matching rows.'}
                </p>
              )}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
