import { useState } from 'react'
import { z } from 'zod'
import { request } from './neon'
import { setQuery, useQueryState } from './queryState'
import { createQrCardPdf, qrCardLayout, type QrCardPaper, type QrCardSize } from './qrCardPdf'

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
}: {
  students: Student[]
  courses: { id: string; name: string }[]
  enrollments: { studentId: string; courseId: string; active: boolean }[]
  userId: string
  ar: boolean
}) {
  const { qrScope: scope, qrGroup: group, qrCourse: course } = useQueryState()
  const [size, setSize] = useState<QrCardSize>('economy')
  const [paper, setPaper] = useState<QrCardPaper>('a4')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const selected = students
    .filter(
      (student) =>
        student.active &&
        (scope !== 'group' || (group !== '' && student.groupName === group)) &&
        (scope !== 'course' ||
          (course !== '' &&
            enrollments.some(
              (entry) =>
                entry.active && entry.courseId === course && entry.studentId === student.studentId,
            ))),
    )
    .map((student) => student.studentId)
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
      const timestamp = new Date().toISOString().replace('T', '_').replaceAll(':', '-')
      link.download = `al-bouti-mosque-youth-course-cards-${timestamp}-${part + 1}.pdf`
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
  return (
    <section className="panel role-section grid gap-4">
      <h2>
        {ar
          ? '\u0628\u0637\u0627\u0642\u0627\u062a \u0627\u0644\u062d\u0636\u0648\u0631'
          : 'Attendance cards'}
      </h2>
      <label>
        {ar ? '\u0627\u0644\u0637\u0644\u0627\u0628' : 'Students'}
        <select
          value={scope}
          onChange={(event) => {
            const value = event.target.value
            if (value === 'all' || value === 'group' || value === 'course')
              setQuery({ qrScope: value === 'all' ? '' : value })
          }}
        >
          <option value="all">
            {ar
              ? '\u0643\u0644 \u0627\u0644\u0637\u0644\u0627\u0628 \u0627\u0644\u0646\u0634\u0637\u064a\u0646'
              : 'All active students'}
          </option>
          <option value="course">
            {ar ? '\u0637\u0644\u0627\u0628 \u062f\u0648\u0631\u0629' : 'Students in a course'}
          </option>
          <option value="group">
            {ar
              ? '\u0637\u0644\u0627\u0628 \u0645\u062c\u0645\u0648\u0639\u0629'
              : 'Students in a group'}
          </option>
        </select>
      </label>
      <div className="flex flex-wrap gap-3">
        {scope === 'group' && (
          <label>
            {ar ? '\u0627\u0644\u0645\u062c\u0645\u0648\u0639\u0629' : 'Group'}
            <select value={group} onChange={(event) => setQuery({ qrGroup: event.target.value })}>
              <option value="">
                {ar
                  ? '\u0627\u062e\u062a\u0631 \u0645\u062c\u0645\u0648\u0639\u0629'
                  : 'Choose a group'}
              </option>
              {groups.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
        )}
        {scope === 'course' && (
          <label>
            {ar ? '\u0627\u0644\u062f\u0648\u0631\u0629' : 'Course'}
            <select value={course} onChange={(event) => setQuery({ qrCourse: event.target.value })}>
              <option value="">
                {ar ? '\u0627\u062e\u062a\u0631 \u062f\u0648\u0631\u0629' : 'Choose a course'}
              </option>
              {courses.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <p>
        {selected.length} {ar ? '\u0637\u0627\u0644\u0628' : 'students'}
      </p>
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
            onClick={() => void download(part)}
          >
            {ar ? 'تنزيل PDF' : 'Download PDF'} {parts > 1 ? `${part + 1}/${parts}` : ''}
          </button>
        ))}
      </div>
    </section>
  )
}
