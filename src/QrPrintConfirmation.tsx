import { useState } from 'react'
import { z } from 'zod'
import { NeonRequestError, request } from './neon'
import type { PrintBatch } from './qrPrintBatch'

const resultSchema = z.object({ changed: z.number().int().nonnegative() })

export function QrPrintConfirmation({
  userId,
  batch,
  names,
  onFinish,
  ar,
}: {
  userId: string
  batch: PrintBatch
  names: Map<string, string>
  onFinish: (changed?: number) => void
  ar: boolean
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  async function confirm() {
    setSaving(true)
    setError('')
    try {
      const cards = batch.cards.map(({ studentId, revision }) => ({ studentId, revision }))
      const result = resultSchema.parse(
        await request('/api/admin/qr-cards/printed', userId, { cards }),
      )
      onFinish(result.changed)
    } catch (cause) {
      setError(
        cause instanceof NeonRequestError && cause.status === 409
          ? ar
            ? 'تغيّر سجل طالب أو رمزه. راجع القائمة ونزّل ملفاً جديداً.'
            : 'A student or code changed. Review the list and download a new PDF.'
          : ar
            ? 'تعذر تأكيد الطباعة. حاول مجدداً.'
            : 'Could not confirm printing. Try again.',
      )
      setSaving(false)
    }
  }
  const total = batch.cards.reduce((sum, c) => sum + c.copies, 0)
  return (
    <fieldset
      disabled={saving}
      className="grid min-w-0 gap-2 rounded-lg bg-[var(--table-header-bg)] p-3"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <strong>{ar ? 'هل طبعت هذا الملف؟' : 'Did you print this PDF?'}</strong>
        <time className="text-sm" dateTime={new Date(batch.created).toISOString()}>
          {new Date(batch.created).toLocaleString(ar ? 'ar' : 'en', {
            dateStyle: 'medium',
            timeStyle: 'medium',
          })}
        </time>
      </div>
      <details>
        <summary className="py-2">
          {ar
            ? `البطاقات ${total} · الطلاب ${batch.cards.length} · عرض الأسماء`
            : `${total} ${total === 1 ? 'card' : 'cards'} · ${batch.cards.length} ${batch.cards.length === 1 ? 'student' : 'students'} · Review names`}
        </summary>
        <ul className="max-h-52 overflow-y-auto">
          {batch.cards.map(({ studentId, copies }) => (
            <li key={studentId}>
              <bdi>{names.get(studentId) ?? (ar ? 'طالب غير متاح' : 'Student unavailable')}</bdi>{' '}
              <bdi>×{copies}</bdi>
            </li>
          ))}
        </ul>
      </details>
      <p className="text-sm">
        {ar
          ? 'أكّد بعد طباعة جميع البطاقات لاستبعاد هؤلاء الطلاب من الدفعة التالية.'
          : 'Confirm after printing every card to exclude these students from the next unprinted batch.'}
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="primary" onClick={() => void confirm()}>
          {ar ? 'تأكيد الطباعة' : 'Mark as printed'}
        </button>
        <button type="button" className="secondary" onClick={() => onFinish()}>
          {ar ? 'تجاهل بدون تأكيد' : 'Dismiss without marking'}
        </button>
      </div>
    </fieldset>
  )
}
