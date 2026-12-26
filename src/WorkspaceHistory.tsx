import { RowActions } from './RowActions'
import { studentDisplayName } from './studentSearch'
import { useLanguage, type TranslationKey } from './useLanguage'
import { useState } from 'react'
import {
  normalizeStatus,
  type projectEvents,
  type LedgerEvent,
  type Payload,
} from '../shared/ledger'
import { setQuery, useQueryState } from './queryState'
import type { NeonRosterStudent } from '../shared/neon'
import { Empty } from './WorkspaceEmpty'

export function History({
  projected,
  students,
  allStudents,
  save,
  showHeading,
  page,
}: {
  projected: Pick<ReturnType<typeof projectEvents>, 'events' | 'duplicates' | 'reversed'> & {
    isConfirmedEvent: (id: string) => boolean
  }
  students: NeonRosterStudent[]
  allStudents: NeonRosterStudent[]
  save: (payloads: Payload[]) => Promise<boolean>
  showHeading: boolean
  page?: { nextBefore: string | null }
}) {
  const { t, language } = useLanguage()
  const [target, setTarget] = useState('')
  const [expandedRecords, setExpandedRecords] = useState<string[]>([])
  const [reason, setReason] = useState('')
  const query = useQueryState()
  const ids = new Set(students.map((student) => student.studentId))
  const visible = projected.events.filter((event) => {
    const payload = event.payload
    if (query.student && !page) {
      if (payload.kind === 'reversal') {
        const target = projected.events.find((item) => item.id === payload.targetId)
        return (
          !!target &&
          target.payload.kind !== 'reversal' &&
          target.payload.studentId === query.student
        )
      }
      return payload.studentId === query.student
    }
    return (
      (!query.q && !query.group) ||
      payload.kind === 'reversal' ||
      !payload.studentId ||
      ids.has(payload.studentId)
    )
  })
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
      <ol className="divide-y divide-slate-100">
        {visible.toReversed().map((event) => (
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
      {page && (query.before || page.nextBefore) && (
        <nav
          className="mt-4 flex flex-wrap gap-2"
          aria-label={language === 'ar' ? 'صفحات السجل' : 'History pages'}
        >
          {query.before && (
            <button className="secondary" onClick={() => setQuery({ before: '' })}>
              {language === 'ar' ? 'أحدث السجلات' : 'Newest records'}
            </button>
          )}
          {page.nextBefore && (
            <button
              className="secondary"
              onClick={() => setQuery({ before: page.nextBefore ?? '' })}
            >
              {language === 'ar' ? 'سجلات أقدم' : 'Older records'}
            </button>
          )}
        </nav>
      )}
    </section>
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
