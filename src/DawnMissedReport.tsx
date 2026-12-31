import { studentDisplayName } from '../shared/studentNames'
import { Button } from '@base-ui/react/button'
import { Dialog } from '@base-ui/react/dialog'
import { ClipboardList, Download, RefreshCw, X } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { z } from 'zod'
import { accountFetch } from './accountRequest'
import type { Language } from './useLanguage'

const reportSchema = z.strictObject({
  students: z.array(z.strictObject({ name: z.string(), group: z.string().nullable() })).nullable(),
})
type Students = NonNullable<z.infer<typeof reportSchema>['students']>
type ReportState =
  { kind: 'loading' | 'unavailable' | 'failed' } | { kind: 'ready'; students: Students }

const copy = {
  en: {
    title: 'Missed report',
    course: 'Men of Dawn',
    date: 'Attendance date',
    description: 'Students who attended an earlier stop and had no presence recorded on this date.',
    name: 'Student',
    group: 'Roster group',
    close: 'Close',
    download: 'Download missed report',
    downloadFailed: 'Could not create the image. Try again.',
    retry: 'Retry',
    loading: 'Loading missed report…',
    unavailable:
      'This date is no longer in the attendance journey. Refresh the page for the latest dates.',
    failed: 'Could not load the missed report.',
    empty: 'No students missed this date.',
    count: (count: string) => `Missed ${count}`,
  },
  ar: {
    title: 'تقرير الغياب',
    course: 'رجال الفجر',
    date: 'تاريخ الحضور',
    description: 'الطلاب الذين حضروا في محطة سابقة ولم يُسجَّل حضورهم في هذا التاريخ.',
    name: 'الطالب',
    group: 'المجموعة',
    close: 'إغلاق',
    download: 'تنزيل تقرير الغياب',
    downloadFailed: 'تعذّر إنشاء الصورة. حاول مرة أخرى.',
    retry: 'إعادة المحاولة',
    loading: 'جارٍ تحميل تقرير الغياب…',
    unavailable: 'لم يعد هذا التاريخ ضمن مسار الحضور. حدِّث الصفحة لعرض أحدث التواريخ.',
    failed: 'تعذّر تحميل تقرير الغياب.',
    empty: 'لم نفتقد أي طالب في هذا التاريخ.',
    count: (count: string) => `فقدنا ${count}`,
  },
}

function reportDate(date: string, language: Language) {
  return new Intl.DateTimeFormat(language === 'ar' ? 'ar-SY-u-nu-arab' : 'en-GB', {
    dateStyle: 'long',
    timeZone: 'UTC',
  }).format(new Date(date))
}

function downloadReport({
  students,
  date,
  language,
  count,
}: {
  students: Students
  date: string
  language: Language
  count: string
}) {
  const c = copy[language]
  const ar = language === 'ar'
  const canvas = document.createElement('canvas')
  const columnWidth = 840
  const rowsPerColumn = 50
  const rowHeight = 48
  const headerHeight = 182
  canvas.width = columnWidth * Math.ceil(students.length / rowsPerColumn)
  canvas.height = headerHeight + rowHeight * Math.min(students.length, rowsPerColumn) + 32
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')

  ctx.direction = ar ? 'rtl' : 'ltr'
  ctx.textAlign = 'start'
  ctx.textBaseline = 'middle'
  const fontFamily = '"Ashbal Plex Arabic", "Ashbal Plex", sans-serif'
  const fromStart = (offset: number) => (ar ? canvas.width - offset : offset)
  ctx.fillStyle = '#f3f6ed'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#193f34'
  ctx.fillRect(0, 0, canvas.width, 128)
  ctx.fillStyle = '#ffda8f'
  ctx.font = `600 22px ${fontFamily}`
  ctx.fillText(c.course, fromStart(32), 30)
  ctx.fillStyle = '#f0f2d9'
  ctx.font = `700 38px ${fontFamily}`
  ctx.fillText(c.title, fromStart(32), 69)
  ctx.font = `400 23px ${fontFamily}`
  ctx.fillText(`${reportDate(date, language)}  ·  ${count}`, fromStart(32), 106)

  for (const [index, student] of students.entries()) {
    const column = Math.floor(index / rowsPerColumn)
    const row = index % rowsPerColumn
    const offset = column * columnWidth + 32
    const nameX = fromStart(offset + 12)
    const groupX = fromStart(offset + 500)
    const boxX = ar ? fromStart(offset + columnWidth - 64) : offset
    const y = headerHeight + row * rowHeight
    if (row === 0) {
      ctx.fillStyle = '#37564a'
      ctx.font = `600 20px ${fontFamily}`
      ctx.fillText(c.name, nameX, 158)
      ctx.fillText(c.group, groupX, 158)
    }
    if (row % 2 === 0) {
      ctx.fillStyle = '#e4ede1'
      ctx.fillRect(boxX, y, columnWidth - 64, rowHeight)
    }
    ctx.fillStyle = '#193f34'
    ctx.font = `600 24px ${fontFamily}`
    ctx.fillText(studentDisplayName(student), nameX, y + rowHeight / 2, 460)
    ctx.font = `400 22px ${fontFamily}`
    ctx.fillText(student.group ?? '—', groupX, y + rowHeight / 2, 260)
  }

  const link = document.createElement('a')
  link.href = canvas.toDataURL('image/png')
  if (link.href === 'data:,') throw new Error('Could not create PNG')
  link.download = `missed-report-${date}.png`
  document.body.append(link)
  link.click()
  link.remove()
}

function ReportBody({
  initialDate,
  dates,
  userId,
  language,
}: {
  initialDate: string
  dates: string[]
  userId: string
  language: Language
}) {
  const c = copy[language]
  const fieldId = useId()
  const [selection, setSelection] = useState({ date: initialDate })
  const [result, setResult] = useState<{ selection: typeof selection; report: ReportState }>()
  const [downloadFailed, setDownloadFailed] = useState(false)
  const { date } = selection
  const report: ReportState = result?.selection === selection ? result.report : { kind: 'loading' }
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const query = new URLSearchParams({ missedDate: selection.date })
    void accountFetch(
      `/api/admin/dawn-attendance-journey?${query}`,
      userId,
      undefined,
      undefined,
      undefined,
      signal,
    )
      .then(async (response) => {
        if (!response.ok) throw new Error('Dawn missed report unavailable')
        const { students } = reportSchema.parse(await response.json())
        if (!signal.aborted) {
          setResult({
            selection,
            report: students ? { kind: 'ready', students } : { kind: 'unavailable' },
          })
        }
      })
      .catch(() => {
        if (!signal.aborted) setResult({ selection, report: { kind: 'failed' } })
      })
    return () => controller.abort()
  }, [selection, userId])

  const students = report.kind === 'ready' ? report.students : []
  const number = new Intl.NumberFormat(language === 'ar' ? 'ar-SY-u-nu-arab' : 'en-GB')
  const count = c.count(number.format(students.length))

  return (
    <>
      <div className="mb-3 flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <label htmlFor={fieldId} className="block text-sm font-semibold text-[#f0f2d9]">
            {c.date}
          </label>
          <select
            id={fieldId}
            className="mt-1 min-h-11 w-full rounded-lg border border-[#aac3a4] bg-[#102720] px-3 text-inherit focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ffda8f]"
            value={date}
            onChange={(event) => {
              setSelection({ date: event.target.value })
              setDownloadFailed(false)
            }}
          >
            {dates.toReversed().map((option) => (
              <option key={option} value={option}>
                {reportDate(option, language)}
              </option>
            ))}
          </select>
        </div>
        <Button
          type="button"
          className="dawn-journey-close disabled:opacity-50"
          aria-label={c.download}
          title={c.download}
          disabled={students.length === 0}
          onClick={() => {
            setDownloadFailed(false)
            try {
              downloadReport({ students, date, language, count })
            } catch {
              setDownloadFailed(true)
            }
          }}
        >
          <Download size={19} aria-hidden="true" />
        </Button>
      </div>
      {downloadFailed && <p role="alert">{c.downloadFailed}</p>}
      <p role="status" className="text-sm font-semibold text-[#ffda8f]">
        {report.kind === 'ready' ? (students.length ? count : c.empty) : c[report.kind]}
      </p>
      {report.kind === 'failed' && (
        <Button
          type="button"
          className="dawn-journey-close mt-2"
          aria-label={c.retry}
          title={c.retry}
          onClick={() => setSelection({ date })}
        >
          <RefreshCw size={19} aria-hidden="true" />
        </Button>
      )}
      {students.length > 0 && (
        <table className="mt-2 w-full table-fixed text-start text-sm max-sm:block">
          <thead className="max-sm:sr-only">
            <tr>
              <th className="w-3/5 py-2 pe-2 text-start font-semibold" scope="col">
                {studentDisplayName(c)}
              </th>
              <th className="py-2 text-start font-semibold" scope="col">
                {c.group}
              </th>
            </tr>
          </thead>
          <tbody className="max-sm:block">
            {students.map(({ name, group }, index) => (
              <tr className="border-t border-[#aac3a44d] max-sm:block max-sm:py-2" key={index}>
                <td className="font-semibold max-sm:block sm:py-2 sm:pe-2">
                  <bdi>{name}</bdi>
                </td>
                <td className="max-sm:block sm:py-2">
                  <span className="me-2 text-[#ccd5bc] sm:hidden">{c.group}</span>
                  <bdi>{group ?? '—'}</bdi>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}

export function DawnMissedReport({
  dates,
  userId,
  language,
}: {
  dates: string[]
  userId: string
  language: Language
}) {
  const c = copy[language]
  const [open, setOpen] = useState(false)
  const latest = dates.at(-1)
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger className="dawn-journey-play" aria-label={c.title} title={c.title}>
        <ClipboardList size={19} aria-hidden="true" />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Popup className="dawn-journey-details" dir={language === 'ar' ? 'rtl' : 'ltr'}>
          <div className="dawn-journey-details-header">
            <Dialog.Title>{c.title}</Dialog.Title>
            <Dialog.Close className="dawn-journey-close" aria-label={c.close} title={c.close}>
              <X size={20} aria-hidden="true" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="mb-3 text-sm">{c.description}</Dialog.Description>
          {open && latest && (
            <ReportBody initialDate={latest} dates={dates} userId={userId} language={language} />
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
