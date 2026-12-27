import { RowActions } from './RowActions'
import { studentDisplayName } from './studentSearch'
import { useLanguage, type TranslationKey } from './useLanguage'
import { useRef, useState } from 'react'
import {
  normalizeStatus,
  type projectEvents,
  type LedgerEvent,
  type Payload,
} from '../shared/ledger'
import { setQuery, type useQueryState } from './queryState'
import type { NeonRosterStudent } from '../shared/neon'
import { Empty } from './WorkspaceEmpty'

// Match the focused page size in rust-sync/src/notebook_history.rs.
const historyPageSize = 100

type HistoryProps = {
  query: Pick<ReturnType<typeof useQueryState>, 'student' | 'group' | 'q' | 'before' | 'historyEnd'>
  projected: Pick<ReturnType<typeof projectEvents>, 'events' | 'duplicates' | 'reversed'> & {
    isConfirmedEvent: (id: string) => boolean
  }
  students: NeonRosterStudent[]
  allStudents: NeonRosterStudent[]
  save: (payloads: Payload[]) => Promise<boolean>
  showHeading: boolean
  page?: { nextBefore: string | null }
}

export function History({
  query,
  projected,
  students,
  allStudents,
  save,
  showHeading,
  page,
}: HistoryProps) {
  const { t, language } = useLanguage()
  const [target, setTarget] = useState('')
  const [reason, setReason] = useState('')
  const [expandedRecords, setExpandedRecords] = useState<string[]>([])
  const list = useRef<HTMLOListElement>(null)
  const visible = historyMatches(projected.events, students, query, page)
  // Full snapshots omit DB sequences. Keep an exclusive end in the filtered,
  // oldest-first ledger so appending a correction won't shift an older page.
  const end = page ? visible.length : Math.min(query.historyEnd ?? visible.length, visible.length)
  const start = page ? 0 : Math.max(0, end - historyPageSize)
  const rows = visible.slice(start, end).reverse()
  const hasNewer = page ? !!query.before : end < visible.length
  const hasOlder = page ? !!page.nextBefore : start > 0
  const newest = language === 'ar' ? 'أحدث السجلات' : 'Newest records'
  const older = language === 'ar' ? 'سجلات أقدم' : 'Older records'
  function turnPage(toOlder: boolean) {
    setQuery({
      before: toOlder ? (page?.nextBefore ?? '') : '',
      historyEnd: toOlder && !page ? String(start) : '',
    })
    list.current?.focus()
    list.current?.scrollIntoView({ block: 'start' })
  }
  return (
    <section className="panel">
      {showHeading && <h2 className="title">{t('History & corrections')}</h2>}
      {page && (query.q || query.group || query.student) && (
        <label className="block max-w-md mt-3">
          {language === 'ar' ? 'ابحث في السجل الكامل باسم الطالب' : 'Search all history by student'}
          <select
            value={query.student}
            onChange={(event) => {
              const student = event.target.value
              setQuery(student ? { student } : { student: '', q: '', group: '' })
            }}
          >
            <option value="">{language === 'ar' ? 'اختر طالبًا' : 'Choose a student'}</option>
            {students.map((student) => (
              <option key={student.studentId} value={student.studentId}>
                {studentDisplayName(student)}
              </option>
            ))}
          </select>
        </label>
      )}
      <p className="muted mt-2 mb-6">
        {t(
          'Undo appends a correction. The original stays in the record. Undoing the latest attendance restores the previous status.',
        )}{' '}
        {projected.duplicates > 0
          ? language === 'ar'
            ? `تم احتساب ${projected.duplicates} عمليات إرسال مكررة مرة واحدة.`
            : `${projected.duplicates} duplicate deliveries were counted once.`
          : ''}
      </p>
      {target && (
        <form
          className="mb-6 space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-4"
          onSubmit={async (event) => {
            event.preventDefault()
            if (await save([{ kind: 'reversal', targetId: target, reason }])) {
              setTarget('')
              setReason('')
            }
          }}
        >
          <p>
            {t('Undo record')} <code className="break-all">{target}</code>
          </p>
          <label>
            {t('Reason')}
            <input
              placeholder={
                language === 'ar' ? 'لماذا تتراجع عن هذا السجل؟' : 'Why undo this record?'
              }
              required
              maxLength={1000}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <div className="flex gap-3">
            <button className="primary">{t('Append correction')}</button>
            <button type="button" className="secondary" onClick={() => setTarget('')}>
              {t('Cancel')}
            </button>
          </div>
        </form>
      )}
      {!visible.length && (
        <Empty text={t('New attendance, notes and student changes will appear here.')} />
      )}
      <ol ref={list} tabIndex={-1} className="divide-y divide-slate-100">
        {rows.map((event) => (
          <li key={event.id} className="flex flex-wrap items-start justify-between gap-3 py-4">
            <div className="min-w-0 flex-1">
              {event.payload.kind === 'student' ? (
                <dl className="grid grid-cols-3 gap-2 break-words">
                  <div>
                    <dt>{t('Student')}</dt>
                    <dd dir="auto">{event.payload.name}</dd>
                  </div>
                  <div>
                    <dt>{language === 'ar' ? 'الحالة' : 'Status'}</dt>
                    <dd>{t(event.payload.active ? 'active' : 'inactive')}</dd>
                  </div>
                </dl>
              ) : (
                <p dir="auto" className="font-medium">
                  {describeEvent(event, allStudents, t)}
                </p>
              )}
              <p className="muted mt-1">
                <bdi>{event.actor}</bdi> ·{' '}
                {event.receivedAt
                  ? `${event.receivedAt} (server)`
                  : `${event.clientTime} (${t('device')})`}
                {projected.reversed.has(event.id) ? ` · ${t('Undone')}` : ''}
              </p>
              {expandedRecords.includes(event.id) && (
                <pre
                  dir="ltr"
                  className="mt-2 text-start text-xs text-slate-500 whitespace-pre-wrap break-all"
                >
                  {JSON.stringify(event, null, 2)}
                </pre>
              )}
            </div>
            <RowActions
              name={language === 'ar' ? 'السجل' : 'record'}
              ar={language === 'ar'}
              actions={[
                {
                  label: t('Record details'),
                  onClick: () =>
                    setExpandedRecords((items) =>
                      items.includes(event.id)
                        ? items.filter((id) => id !== event.id)
                        : [...items, event.id],
                    ),
                },
                ...(event.payload.kind !== 'reversal' &&
                !projected.reversed.has(event.id) &&
                projected.isConfirmedEvent(event.id)
                  ? [{ label: t('Undo'), onClick: () => setTarget(event.id) }]
                  : []),
              ]}
            />
          </li>
        ))}
      </ol>
      {(hasNewer || hasOlder) && (
        <nav
          className="mt-4 flex flex-wrap gap-2"
          aria-label={language === 'ar' ? 'صفحات السجل' : 'History pages'}
        >
          {hasNewer && (
            <button className="secondary" title={newest} onClick={() => turnPage(false)}>
              {newest}
            </button>
          )}
          {hasOlder && (
            <button className="secondary" title={older} onClick={() => turnPage(true)}>
              {older}
            </button>
          )}
        </nav>
      )}
    </section>
  )
}

function historyMatches(
  events: LedgerEvent[],
  students: NeonRosterStudent[],
  query: HistoryProps['query'],
  page: HistoryProps['page'],
) {
  if (query.student && !page) {
    const targets = new Set<string>()
    return events.filter(({ id, payload }) => {
      if (payload.kind === 'reversal') return targets.has(payload.targetId)
      if (payload.studentId !== query.student) return false
      targets.add(id)
      return true
    })
  }
  if (!query.q && !query.group) return events
  const ids = new Set(students.map((student) => student.studentId))
  return events.filter(
    ({ payload }) =>
      payload.kind === 'reversal' || !payload.studentId || ids.has(payload.studentId),
  )
}

function describeEvent(
  event: LedgerEvent,
  students: NeonRosterStudent[],
  t: (text: TranslationKey) => string,
) {
  const value = event.payload
  if (value.kind === 'reversal') return `${t('Correction')}: ${value.reason}`
  const student = students.find((student) => student.studentId === value.studentId)
  const name = student ? studentDisplayName(student) : t('General / unknown student')
  if (value.kind === 'student')
    return `${t('Student')}: ${value.name} · ${t(value.active ? 'active' : 'inactive')}`
  if (value.kind === 'attendance')
    return `${name} · ${value.date} · ${t(value.status === null ? 'Not marked' : normalizeStatus(value.status))}`
  return `${name} · ${value.date} · #${value.tags.join(' #')} · ${value.text}`
}
