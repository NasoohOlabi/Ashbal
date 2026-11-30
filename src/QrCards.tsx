import QRCode from 'qrcode'
import { useState } from 'react'
import { z } from 'zod'
import { matchesText } from './studentSearch'
import { request } from './neon'
import { setQuery, useQueryState } from './queryState'
import { createQrCardPdf, qrCardLayout, type QrCardPaper, type QrCardSize } from './qrCardPdf'

const previewMatrix = QRCode.create('ABQ1.AAAAAAAAAAAAAAAAAAAAAA', {
  errorCorrectionLevel: 'M',
}).modules

const cardSchema = z.object({
  studentId: z.string(),
  name: z.string(),
  qr: z.string().regex(/^ABQ1\.[A-Za-z0-9_-]{22}$/),
  revision: z.string(),
})
const responseSchema = z.object({ cards: z.array(cardSchema) })
type Student = { studentId: string; name: string; active: boolean; groupName?: string }

export function QrCards({
  students,
  courses,
  enrollments,
  userId,
  ar,
  close,
}: {
  students: Student[]
  courses: { id: string; name: string }[]
  enrollments: { studentId: string; courseId: string; active: boolean }[]
  userId: string
  ar: boolean
  close: () => void
}) {
  const { qrSearch: search, qrGroup: group, qrCourse: course } = useQueryState()
  const [rotation, setRotation] = useState<{
    studentId: string
    revision: string
    operationId: string
  } | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [size, setSize] = useState<QrCardSize>('economy')
  const [paper, setPaper] = useState<QrCardPaper>('a4')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const matching = students.filter(
    (student) =>
      student.active &&
      matchesText(student.name, search) &&
      (!group || student.groupName === group) &&
      (!course ||
        enrollments.some(
          (entry) =>
            entry.active && entry.courseId === course && entry.studentId === student.studentId,
        )),
  )
  const groups = [
    ...new Set(
      students
        .map((student) => student.groupName)
        .filter((value): value is string => Boolean(value)),
    ),
  ].sort()
  const parts = Math.ceil(selected.length / 250)
  async function download(part: number) {
    setBusy(true)
    setError('')
    try {
      const studentIds = selected.slice(part * 250, (part + 1) * 250)
      const data = responseSchema.parse(
        await request('/api/admin/qr-cards/export', userId, { studentIds }),
      )
      if (
        data.cards.length !== studentIds.length ||
        data.cards.some((card) => !studentIds.includes(card.studentId))
      )
        throw new Error('Selection changed')
      const blob = await createQrCardPdf({ cards: data.cards, size, paper, ar })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `ashbal-cards-${part + 1}.pdf`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch {
      setError(
        ar
          ? 'تعذر تصدير البطاقات. تحقق من اختيار الطلاب وحاول مجدداً.'
          : 'Could not export cards. Check the selected students and try again.',
      )
    } finally {
      setBusy(false)
    }
  }
  async function rotate(studentId: string) {
    setBusy(true)
    setError('')
    try {
      let operation = rotation?.studentId === studentId ? rotation : null
      if (!operation) {
        const response = responseSchema.parse(
          await request('/api/admin/qr-cards/export', userId, { studentIds: [studentId] }),
        )
        const card = response.cards.find((item) => item.studentId === studentId)
        if (!card) throw new Error('Student unavailable')
        operation = { studentId, revision: card.revision, operationId: crypto.randomUUID() }
        setRotation(operation)
      }
      const card = cardSchema.parse(await request('/api/admin/qr-cards/rotate', userId, operation))
      const blob = await createQrCardPdf({ cards: [card], size, paper, ar })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = 'ashbal-replacement-card.pdf'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      setRotation(null)
    } catch {
      setError(
        ar
          ? '\u062a\u0639\u0630\u0631 \u062a\u0623\u0643\u064a\u062f \u0627\u0644\u0627\u0633\u062a\u0628\u062f\u0627\u0644. \u0623\u0639\u062f \u0627\u0644\u0645\u062d\u0627\u0648\u0644\u0629.'
          : 'Could not confirm replacement. Retry or download the current card.',
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel role-section grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="secondary" onClick={close}>
          {ar ? 'العودة إلى الطلاب' : 'Back to students'}
        </button>
        <h2>{ar ? 'بطاقات الحضور' : 'Attendance cards'}</h2>
      </div>
      <label>
        {ar ? 'البحث عن طالب' : 'Find a student'}
        <input value={search} onChange={(event) => setQuery({ qrSearch: event.target.value })} />
      </label>
      <div className="flex flex-wrap gap-3">
        <label>
          {ar ? '\u0627\u0644\u0645\u062c\u0645\u0648\u0639\u0629' : 'Group'}
          <select value={group} onChange={(event) => setQuery({ qrGroup: event.target.value })}>
            <option value="">
              {ar
                ? '\u0643\u0644 \u0627\u0644\u0645\u062c\u0645\u0648\u0639\u0627\u062a'
                : 'All groups'}
            </option>
            {groups.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
        <label>
          {ar ? '\u0627\u0644\u062f\u0648\u0631\u0629' : 'Course'}
          <select value={course} onChange={(event) => setQuery({ qrCourse: event.target.value })}>
            <option value="">
              {ar ? '\u0643\u0644 \u0627\u0644\u062f\u0648\u0631\u0627\u062a' : 'All courses'}
            </option>
            {courses.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="secondary"
          onClick={() =>
            setSelected((current) => [
              ...new Set([...current, ...matching.map((student) => student.studentId)]),
            ])
          }
        >
          {ar ? 'اختيار المطابقين' : 'Select matching'}
        </button>
        <button type="button" className="secondary" onClick={() => setSelected([])}>
          {ar ? 'مسح الاختيار' : 'Clear selection'}
        </button>
        <span>
          {selected.length} {ar ? 'مختار' : 'selected'}
        </span>
      </div>
      <div className="grid gap-2">
        {matching.map((student) => (
          <div key={student.studentId} className="flex flex-wrap items-center gap-2">
            <label className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                checked={selected.includes(student.studentId)}
                onChange={(event) =>
                  setSelected((current) =>
                    event.target.checked
                      ? [...current, student.studentId]
                      : current.filter((id) => id !== student.studentId),
                  )
                }
              />
              <span dir="auto">{student.name}</span>
              {student.groupName && <span dir="auto"> · {student.groupName}</span>}
            </label>
            <button
              type="button"
              className="secondary"
              disabled={busy || (rotation !== null && rotation.studentId !== student.studentId)}
              onClick={() => {
                if (
                  rotation?.studentId === student.studentId ||
                  window.confirm(
                    ar
                      ? '\u0625\u0628\u0637\u0627\u0644 \u0627\u0644\u0628\u0637\u0627\u0642\u0629 \u0627\u0644\u0642\u062f\u064a\u0645\u0629 \u0648\u0625\u0635\u062f\u0627\u0631 \u0628\u062f\u064a\u0644\u061f'
                      : 'Invalidate the old card and issue a replacement?',
                  )
                )
                  void rotate(student.studentId)
              }}
            >
              {rotation?.studentId === student.studentId
                ? ar
                  ? '\u0625\u0639\u0627\u062f\u0629 \u0627\u0644\u0645\u062d\u0627\u0648\u0644\u0629'
                  : 'Retry replacement'
                : ar
                  ? '\u0627\u0633\u062a\u0628\u062f\u0627\u0644 \u0627\u0644\u0628\u0637\u0627\u0642\u0629'
                  : 'Replace card'}
            </button>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-3">
        <label>
          {ar ? 'مقاس البطاقة' : 'Card size'}
          <select
            value={size}
            onChange={(event) => {
              const value = event.target.value
              if (
                value === 'economy' ||
                value === 'wallet' ||
                value === 'compact' ||
                value === 'large'
              )
                setSize(value)
            }}
          >
            <option value="economy">{ar ? 'اقتصادية' : 'Economy'} · 60 × 40 mm</option>
            <option value="wallet">Wallet · 85.6 × 54 mm</option>
            <option value="compact">Compact · 76 × 48 mm</option>
            <option value="large">Large · 100 × 65 mm</option>
          </select>
        </label>
        <label>
          {ar ? 'تخطيط PDF' : 'PDF layout'}
          <select
            value={paper}
            onChange={(event) => {
              const value = event.target.value
              if (value === 'a4' || value === 'letter' || value === 'card') setPaper(value)
            }}
          >
            <option value="a4">A4</option>
            <option value="letter">Letter</option>
            <option value="card">{ar ? 'بطاقة في كل صفحة' : 'One card per page'}</option>
          </select>
        </label>
      </div>
      <div
        aria-label={
          ar
            ? '\u0645\u0639\u0627\u064a\u0646\u0629 \u0627\u0644\u0628\u0637\u0627\u0642\u0629'
            : 'Card preview'
        }
        className={`max-w-sm rounded-lg border p-5 ${size === 'economy' ? 'aspect-[60/40] bg-white' : size === 'wallet' ? 'aspect-[85.6/54] bg-[#fbf7e7]' : size === 'compact' ? 'aspect-[76/48] bg-[#fbf7e7]' : 'aspect-[100/65] bg-[#fbf7e7]'}`}
      >
        <div className="flex h-full items-center justify-between gap-4">
          <div>
            <strong>{ar ? '\u0623\u0634\u0628\u0627\u0644' : 'Ashbal'}</strong>
            <p dir="auto">
              {students.find((student) => selected.includes(student.studentId))?.name ??
                (ar ? '\u0627\u0633\u0645 \u0627\u0644\u0637\u0627\u0644\u0628' : 'Student name')}
            </p>
          </div>
          <svg
            aria-hidden="true"
            className="h-20 w-20 bg-white"
            viewBox={`0 0 ${previewMatrix.size + 8} ${previewMatrix.size + 8}`}
          >
            <rect width="100%" height="100%" fill="white" />
            {Array.from({ length: previewMatrix.size * previewMatrix.size }, (_, index) => {
              const row = Math.floor(index / previewMatrix.size)
              const col = index % previewMatrix.size
              return previewMatrix.get(row, col) ? (
                <rect key={index} x={col + 4} y={row + 4} width="1" height="1" />
              ) : null
            })}
          </svg>
        </div>
      </div>
      <p>
        {qrCardLayout(size, paper, selected.length).pages}{' '}
        {ar ? 'صفحات. اطبع بالحجم الفعلي 100٪.' : 'pages. Print at actual size / 100%.'}
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        {Array.from({ length: parts }, (_, part) => (
          <button
            key={part}
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  ar
                    ? `تصدير ${Math.min(250, selected.length - part * 250)} بطاقة؟`
                    : `Export ${Math.min(250, selected.length - part * 250)} cards?`,
                )
              )
                void download(part)
            }}
          >
            {ar ? 'تنزيل PDF' : 'Download PDF'} {parts > 1 ? `${part + 1}/${parts}` : ''}
          </button>
        ))}
      </div>
    </section>
  )
}
