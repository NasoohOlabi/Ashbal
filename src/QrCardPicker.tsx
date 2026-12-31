import { Minus, Plus, Search, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { z } from 'zod'
import type { statusResponseSchema } from './qrPrintBatch'
import { setQuery, useQueryState } from './queryState'
import { createStudentSearch } from './rankedStudentSearch'

export function QrCardPicker({
  students,
  groups,
  pendingIds,
  copies,
  onChange,
  perPage,
  ar,
}: z.infer<typeof statusResponseSchema> & {
  groups: Map<string, string | undefined>
  pendingIds: Set<string>
  copies: Map<string, number>
  onChange: (selection: Map<string, number>) => void
  perPage: number
  ar: boolean
}) {
  const { qrCardFilter, qrAttended, qrIncludeInactive } = useQueryState()
  const [query, setSearch] = useState('')
  const [review, setReview] = useState(false)
  const [limit, setLimit] = useState('')
  const search = useMemo(
    () => createStudentSearch(students.map((s) => ({ ...s, name: s.displayName }))),
    [students],
  )
  const matches = search(query).filter(
    (s) => (!qrAttended || s.presentDays > 0) && (qrIncludeInactive || s.active),
  )
  const printed = matches.filter((s) => s.cardPrinted).length
  const rows = review
    ? students.filter((s) => copies.has(s.studentId))
    : matches.filter(
        (s) => qrCardFilter === 'all' || s.cardPrinted === (qrCardFilter === 'printed'),
      )
  const available = rows.filter((s) => s.active && !copies.has(s.studentId))
  const amount = limit.trim().replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) % 16))
  const count = /^\d+$/.test(amount) ? Math.min(Number(amount), available.length) : 0
  function select(n: number) {
    const next = new Map(copies)
    for (const student of available.slice(0, n)) next.set(student.studentId, 1)
    onChange(next)
  }
  function change(id: string, value: number) {
    const next = new Map(copies)
    if (value) next.set(id, value)
    else next.delete(id)
    onChange(next)
    if (!next.size) setReview(false)
  }
  const filters = [
    { id: 'unprinted', label: ar ? 'غير مطبوعة' : 'Unprinted', count: matches.length - printed },
    { id: 'printed', label: ar ? 'مطبوعة' : 'Printed', count: printed },
    { id: 'all', label: ar ? 'الكل' : 'All', count: matches.length },
  ]
  return (
    <div className="grid min-w-0 gap-2">
      {!review && (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <label className="relative min-w-0 basis-full">
              <Search className="absolute start-3 top-3.5" size={18} aria-hidden />
              <input
                type="search"
                className="w-full ps-10"
                value={query}
                aria-label={ar ? 'بحث بالاسم' : 'Search by name'}
                placeholder={ar ? 'بحث بالاسم' : 'Search by name'}
                onChange={(event) => {
                  setSearch(event.target.value)
                  setReview(false)
                }}
              />
            </label>
            <label className="min-h-11 flex-row items-center">
              <input
                type="checkbox"
                checked={qrAttended}
                onChange={(event) => {
                  setReview(false)
                  setQuery({ qrAttended: event.target.checked ? '' : '0' })
                }}
              />
              {ar ? 'حضروا مرة على الأقل' : 'Attended at least once'}
            </label>
            <label className="min-h-11 flex-row items-center">
              <input
                type="checkbox"
                checked={!qrIncludeInactive}
                onChange={(event) => {
                  setReview(false)
                  setQuery({ qrIncludeInactive: event.target.checked ? '' : '1' })
                }}
              />
              {ar ? 'الطلاب النشطون فقط' : 'Active students only'}
            </label>
          </div>
          <div className="grid grid-cols-3 rounded-lg bg-[var(--table-header-bg)] p-1 text-center">
            {filters.map((filter) => (
              <button
                key={filter.id}
                type="button"
                aria-pressed={qrCardFilter === filter.id}
                className="flex flex-wrap items-center justify-center gap-x-2 rounded-md px-1 text-sm font-medium aria-pressed:bg-[var(--dark-primary,#625d30)] aria-pressed:text-white"
                onClick={() => {
                  setReview(false)
                  setQuery({ qrCardFilter: filter.id, qrMissingCard: '' })
                }}
              >
                {filter.label} <span className="font-semibold tabular-nums">{filter.count}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              className="secondary px-3 text-sm"
              disabled={!available.length}
              onClick={() => select(available.length)}
            >
              {ar ? 'تحديد كل النتائج' : 'Select all filtered'}
            </button>
            <div className="flex items-center gap-2">
              <label className="flex-row items-center">
                {ar ? 'عدد الطلاب' : 'Batch size'}
                <input
                  className="w-16 px-1 text-center"
                  inputMode="numeric"
                  value={limit}
                  placeholder={String(perPage)}
                  aria-label={ar ? 'عدد الطلاب للإضافة' : 'Students to add'}
                  onChange={(event) => setLimit(event.target.value)}
                />
              </label>
              <button
                type="button"
                className="secondary px-3 text-sm"
                disabled={!available.length || (!!limit && !count)}
                onClick={() => select(limit ? count : perPage)}
              >
                {ar ? 'إضافة' : 'Add'} {limit ? count : Math.min(perPage, available.length)}
              </button>
            </div>
          </div>
        </>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-2 border-b border-[var(--table-border)]">
        <button
          type="button"
          className="text-sm font-semibold underline underline-offset-4"
          disabled={!copies.size && !review}
          aria-pressed={review}
          onClick={() => setReview(!review)}
        >
          {review
            ? ar
              ? 'العودة إلى النتائج'
              : 'Back to results'
            : ar
              ? 'عرض المحددين'
              : 'Review selected'}{' '}
          ({copies.size})
        </button>
        {!!copies.size && (
          <button
            type="button"
            className="flex items-center gap-1 text-sm"
            onClick={() => {
              onChange(new Map())
              setReview(false)
            }}
          >
            <X size={16} aria-hidden />
            {ar ? 'مسح التحديد' : 'Clear selection'}
          </button>
        )}
      </div>
      {rows.length ? (
        <ul
          key={JSON.stringify([review, qrCardFilter, query, qrAttended, qrIncludeInactive])}
          className="max-h-[min(60svh,25rem)] min-w-0 divide-y divide-[var(--table-border)] overflow-y-auto"
        >
          {rows.map((student) => {
            const { studentId: id, displayName: name } = student
            const n = copies.get(id) ?? 0
            const group = groups.get(id)
            return (
              <li
                key={id}
                className="flex flex-wrap items-center gap-x-2 px-1.5 py-1 has-checked:bg-[var(--table-row-hover)]"
              >
                <label className="min-h-11 flex-[1_1_10rem] flex-row items-center gap-3 py-1">
                  <input
                    type="checkbox"
                    aria-label={name}
                    aria-describedby={`qr-status-${id}`}
                    disabled={!student.active}
                    checked={!!n}
                    onChange={(event) => change(id, event.target.checked ? 1 : 0)}
                  />
                  <span className="grid min-w-0 gap-0.5">
                    <span className="text-base font-semibold">
                      <bdi>{name}</bdi>
                    </span>
                    <span className="flex flex-wrap items-baseline gap-x-2 text-sm font-normal text-[var(--table-muted)]">
                      {group && <bdi>{group}</bdi>}
                      <span>
                        {ar
                          ? `أيام الحضور ${student.presentDays}`
                          : `Attended ${student.presentDays} ${student.presentDays === 1 ? 'day' : 'days'}`}
                      </span>
                      <span id={`qr-status-${id}`}>
                        {!student.active && (ar ? 'طالب غير نشط · ' : 'Inactive student · ')}
                        {student.cardPrinted
                          ? ar
                            ? 'مطبوعة'
                            : 'Printed'
                          : ar
                            ? 'غير مطبوعة'
                            : 'Unprinted'}
                        {pendingIds.has(id) && (
                          <strong className="block">
                            {ar
                              ? 'ضمن ملف بانتظار تأكيد الطباعة'
                              : 'In a PDF awaiting confirmation'}
                          </strong>
                        )}
                        {student.inactiveTwinHasCard && (
                          <strong className="block">
                            {ar
                              ? 'توجد بطاقة مطبوعة لسجل غير نشط بالاسم نفسه.'
                              : 'An inactive record with the same name has a printed card.'}
                          </strong>
                        )}
                      </span>
                    </span>
                  </span>
                </label>
                {n > 0 && (
                  <div className="ms-auto flex items-center gap-1 rounded-lg border border-[var(--table-border)]">
                    {[-1, 1].map((delta) => {
                      const action =
                        delta < 0
                          ? ar
                            ? 'إنقاص النسخ'
                            : 'Fewer copies'
                          : ar
                            ? 'زيادة النسخ'
                            : 'More copies'
                      const Icon = delta < 0 ? Minus : Plus
                      return (
                        <button
                          type="button"
                          key={delta}
                          title={action}
                          aria-label={`${action} — ${name}`}
                          className={`icon-button ${delta > 0 ? 'order-last' : ''}`}
                          disabled={delta < 0 ? n === 1 : n >= 99}
                          onClick={() => change(id, n + delta)}
                        >
                          <Icon size={18} aria-hidden />
                        </button>
                      )
                    })}
                    <span className="min-w-7 text-center font-semibold tabular-nums" dir="ltr">
                      ×{n}
                    </span>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="muted py-4">
          {ar ? 'لا يوجد طلاب مطابقون.' : 'No students match these filters.'}
        </p>
      )}
    </div>
  )
}
