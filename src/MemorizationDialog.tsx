import { Dialog } from '@base-ui/react/dialog'
import { Check, Plus, Trash2, X } from 'lucide-react'
import { useState } from 'react'
import { today } from './queryState'
import { useLanguage } from './useLanguage'
import {
  chapters,
  searchMushaf,
  type HistoryData,
  type Projection,
  type Selection,
} from './memorizationModel'
import type { Pending } from './Memorization'

export type Sheet =
  { mode: 'choose'; kind: Selection['kind'] } | ({ mode: 'save' | 'details' } & Selection)
export type Writer = (item: Pending) => void
export function MemorizationDialog({
  sheet,
  change,
  model,
  data,
  initial,
  studentId,
  studentName,
  administrator,
  write,
  onRange,
}: {
  sheet: Sheet
  change: (sheet: Sheet | null) => void
  model: Projection
  data: HistoryData
  initial: string
  studentId: string
  studentName: string
  administrator: boolean
  write?: Writer
  onRange: () => void
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const tr = (en: string, arabic: string) => (ar ? arabic : en)
  const [date, setDate] = useState(today)
  const [credit, setCredit] = useState(initial)
  const [query, setSearch] = useState('')
  const isSurah = sheet.kind === 'surah'
  const name = (n: number) => (ar ? chapters[n - 1].name : chapters[n - 1].english)
  const result = searchMushaf(model, query)
  const choices = isSurah
    ? result.surahs.map((s) => ({ number: s.number, label: name(s.number), parts: s.parts }))
    : result.pages.map((p) => ({
        number: p.page,
        label: p.parts.map((x) => name(x.surah)).join('، '),
        parts: p.parts,
      }))
  const number = sheet.mode === 'choose' ? 0 : sheet.number
  const target = isSurah ? model.surahs[number - 1] : model.pages[number - 1]
  const parts = target?.parts ?? []
  const missing = parts.filter((p) => !p.record)
  const other = isSurah
    ? missing.flatMap((p) =>
        model.pages[p.page - 1].parts.filter((x) => x.surah !== number && !x.record),
      )
    : []
  const label = isSurah
    ? tr('Surah ', 'سورة ') + (number ? name(number) : '')
    : tr('Page ', 'الصفحة ') + number
  const options = (id: string) => (
    <>
      <option value="" disabled={!administrator}>
        {tr('Without a course', 'بلا دورة')}
      </option>
      {data.enrollments
        .filter((x) => (x.active && x.open) || x.id === id)
        .map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
          </option>
        ))}
    </>
  )
  const close = tr('Close', 'إغلاق')
  function send(item: Pending) {
    change(null)
    write?.(item)
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) change(null)
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Popup className="memo-dialog" dir={ar ? 'rtl' : 'ltr'}>
          <div className="memo-between">
            <Dialog.Title>
              {sheet.mode === 'choose' ? tr('Quick record', 'تسجيل سريع') : label}
            </Dialog.Title>
            <Dialog.Close className="secondary icon-button" title={close} aria-label={close}>
              <X size={18} />
            </Dialog.Close>
          </div>
          <Dialog.Description>{studentName}</Dialog.Description>
          {sheet.mode === 'choose' ? (
            <>
              <div className="memo-tabs">
                {(['surah', 'page'] as const).map((kind) => (
                  <button
                    key={kind}
                    aria-pressed={kind === sheet.kind}
                    onClick={() => {
                      setSearch('')
                      change({ mode: 'choose', kind })
                    }}
                  >
                    {kind === 'surah' ? tr('Surahs', 'السور') : tr('Pages', 'الصفحات')}
                  </button>
                ))}
              </div>
              <input
                type="search"
                value={query}
                placeholder={tr('Surah or page number', 'سورة أو رقم صفحة')}
                aria-label={tr('Search', 'بحث')}
                onChange={(event) => setSearch(event.target.value)}
              />
              <div className="memo-options">
                {choices.length === 0 && <p>{tr('No matches', 'لا توجد نتائج')}</p>}
                {choices.map((c) => {
                  const saved = c.parts.every((p) => p.record)
                  return (
                    <button
                      key={c.number}
                      className="memo-row"
                      disabled={saved}
                      onClick={() => change({ mode: 'save', number: c.number, kind: sheet.kind })}
                    >
                      <b className="memo-number">{c.number}</b>
                      <span>{c.label}</span>
                      {saved ? <Check size={18} /> : <Plus size={18} />}
                    </button>
                  )
                })}
              </div>
              <button
                className="secondary"
                onClick={() => {
                  change(null)
                  onRange()
                }}
              >
                {tr('Record a page range', 'تسجيل نطاق صفحات')}
              </button>
            </>
          ) : sheet.mode === 'save' ? (
            <form
              className="memorization-form"
              onSubmit={(event) => {
                event.preventDefault()
                if (!missing.length) return
                send({
                  type: 'record',
                  body: {
                    id: crypto.randomUUID(),
                    studentId,
                    fromPage: parts[0].page,
                    toPage: parts[parts.length - 1].page,
                    ...(isSurah ? { surah: number } : {}),
                    memorizedOn: date,
                    enrollmentId: credit || null,
                  },
                })
              }}
            >
              <div className="memo-options">
                {missing.map((x) => (
                  <div key={x.page + '-' + x.surah} className="memo-between">
                    <b>
                      {name(x.surah)}{' '}
                      <bdi dir="ltr">
                        {x.from}–{x.to}
                      </bdi>
                    </b>
                    <small>
                      {tr('Page', 'صفحة')} {x.page}
                    </small>
                  </div>
                ))}
              </div>
              {other.length > 0 && (
                <p className="memo-note">
                  {tr('Not included', 'لن يُسجَّل')} ·{' '}
                  {other.map((x) => name(x.surah)).join(ar ? '، ' : ', ')}
                </p>
              )}
              {parts.length > missing.length && (
                <small>
                  {tr('Only missing verses will be added.', 'سيُضاف الجزء المتبقي فقط.')}
                </small>
              )}
              <label>
                {tr('Memorized on', 'تاريخ الحفظ')}
                <input
                  type="date"
                  required
                  max={today()}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </label>
              <label>
                {tr('Course credit', 'احتساب الدورة')}
                <select
                  disabled={!administrator}
                  value={credit}
                  onChange={(e) => setCredit(e.target.value)}
                >
                  {options(credit)}
                </select>
              </label>
              <button className="primary" disabled={!write || !missing.length}>
                <Check size={18} />
                {tr('Save', 'حفظ')} {label}
              </button>
            </form>
          ) : (
            <>
              {missing.length > 0 && write && (
                <button className="primary" onClick={() => change({ ...sheet, mode: 'save' })}>
                  <Plus size={18} />
                  {tr('Complete', 'إكمال')} {label}
                </button>
              )}
              {parts.map((x) => {
                const record = x.record
                const id = x.page + '-' + x.surah
                const desc = name(x.surah) + ' · ' + tr('Page ', 'صفحة ') + x.page
                const remove = tr('Remove ', 'إزالة ') + desc
                return (
                  <div key={id} className="memo-detail">
                    <div className="memo-between">
                      <strong>{desc}</strong>
                      <bdi dir="ltr">
                        {x.from}–{x.to}
                      </bdi>
                    </div>
                    {record ? (
                      <>
                        <small>{record.memorizedOn}</small>
                        <div className="flex items-center gap-2">
                          <select
                            aria-label={tr('Course credit for ', 'احتساب ') + desc}
                            disabled={
                              !administrator ||
                              !write ||
                              record.id.startsWith('pending:') ||
                              !navigator.onLine
                            }
                            value={record.enrollmentId ?? ''}
                            onChange={(event) =>
                              send({
                                type: 'correct',
                                body: {
                                  id: crypto.randomUUID(),
                                  studentId,
                                  eventId: record.id,
                                  kind: 'credit',
                                  surah: x.surah,
                                  enrollmentId: event.target.value || null,
                                },
                              })
                            }
                          >
                            {options(record.enrollmentId ?? '')}
                          </select>
                          {write && !record.id.startsWith('pending:') && navigator.onLine && (
                            <button
                              className="secondary icon-button"
                              aria-label={remove}
                              title={remove}
                              onClick={() => {
                                if (window.confirm(remove + '?'))
                                  send({
                                    type: 'correct',
                                    body: {
                                      id: crypto.randomUUID(),
                                      studentId,
                                      eventId: record.id,
                                      kind: 'remove',
                                      surah: x.surah,
                                    },
                                  })
                              }}
                            >
                              <Trash2 size={17} />
                            </button>
                          )}
                        </div>
                      </>
                    ) : (
                      <small>{tr('Not recorded', 'غير محفوظة')}</small>
                    )}
                  </div>
                )
              })}
            </>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
