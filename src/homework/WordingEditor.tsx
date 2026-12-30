import { Dialog } from '@base-ui/react/dialog'
import { useState } from 'react'
import { z } from 'zod'
import { useLanguage } from '../useLanguage'
import { formatDay, homeworkPath, homeworkRequest, type Form, type programsSchema } from './api'

export type EditTarget = {
  assignment: z.infer<typeof programsSchema>['assignments'][number]
  today: string
  userId: string
  saved: () => void
}
const proposalSchema = z.object({ proposal: z.uuid() })
const savedSchema = z.object({ assignment: z.uuid(), effectiveOn: z.iso.date() })

function fields(form: Form, ar: boolean) {
  const rows: {
    key: string
    name: string
    text: Form['label']
    hint?: boolean
    heading?: boolean
  }[] = [{ key: 'title', name: ar ? 'اسم الواجب' : 'Homework title', text: form.label }]
  for (const section of form.sections) {
    rows.push({
      key: 'section-' + section.id,
      name: ar ? 'اسم القسم' : 'Section title',
      text: section.label,
      heading: true,
    })
    for (const item of section.items) {
      const key = 'task-' + item.id
      rows.push({ key, name: ar ? 'السؤال' : 'Question', text: item.label, heading: true })
      if (item.type === 'choice') {
        item.options.forEach((option, index) =>
          rows.push({
            key: key + ':option:' + option.id,
            name: (ar ? 'الخيار ' : 'Option ') + (index + 1),
            text: option.label,
          }),
        )
      } else if (item.type === 'rating') {
        rows.push(
          { key: key + ':low', name: String(item.min), text: item.lowLabel },
          { key: key + ':high', name: String(item.max), text: item.highLabel },
        )
      } else rows.push({ key: key + ':unit', name: ar ? 'الوحدة' : 'Unit', text: item.unit })
      item.guidance ??= { ar: '', en: '' }
      rows.push({
        key: key + ':hint',
        name: ar ? 'تلميح' : 'Hint',
        text: item.guidance,
        hint: true,
      })
    }
  }
  form.noteGuidance ??= { ar: '', en: '' }
  rows.push({
    key: 'note',
    name: ar ? 'تلميح الملاحظات' : 'Note hint',
    text: form.noteGuidance,
    hint: true,
  })
  return rows
}

export function WordingEditor({
  form,
  target,
  pending,
  setPending,
  cancel,
}: {
  form: Form
  target: EditTarget
  pending: boolean
  setPending: (value: boolean) => void
  cancel: () => void
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const { assignment, today, userId, saved } = target
  const effectiveOn = assignment.startsOn > today ? assignment.startsOn : today
  const next = assignment.versions?.find((v) => v.date > effectiveOn)
  const [error, setError] = useState(false)
  const [changes, setChanges] = useState<Record<string, string>>({})
  const rubric = structuredClone(form)
  const rows = fields(rubric, ar)
  const languages = ar ? (['ar', 'en'] as const) : (['en', 'ar'] as const)
  let valid = true
  let dirty = false
  for (const row of rows) {
    for (const lang of languages) {
      const value = changes[row.key + lang]
      if (value !== undefined && value.trim() !== row.text[lang]) {
        dirty = true
        row.text[lang] = value.trim()
      }
    }
    if (!row.text.ar || !row.text.en) {
      if (!row.hint || row.text.ar || row.text.en) valid = false
    }
  }
  for (const section of rubric.sections)
    for (const item of section.items) if (!item.guidance?.ar) delete item.guidance
  if (!rubric.noteGuidance?.ar) delete rubric.noteGuidance
  async function save() {
    if (!valid || !dirty || pending) return
    setPending(true)
    setError(false)
    try {
      const { proposal } = await homeworkRequest(
        homeworkPath('programs/preview'),
        userId,
        proposalSchema,
        {
          operation: 'schedule',
          assignment: assignment.id,
          expectedRevision: assignment.revision,
          effectiveOn,
          rubric,
        },
      )
      await homeworkRequest(homeworkPath('programs/confirm'), userId, savedSchema, { proposal })
      saved()
    } catch {
      setError(true)
    } finally {
      setPending(false)
    }
  }
  return (
    <form
      className="homework-wording"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <Dialog.Description className="muted">
        {ar ? 'تسري النصوص على الواجبات غير المسلّمة من ' : 'Applies to unsubmitted work from '}
        {formatDay(effectiveOn, language)}
        {next && (ar ? ' حتى التحديث في ' : ' until the update on ')}
        {next && formatDay(next.date, language)}.{' '}
        {ar
          ? 'لن تتغيّر الدرجات أو التسليمات السابقة.'
          : 'Scores and submitted work stay unchanged.'}
      </Dialog.Description>
      <div className="homework-wording-actions">
        <div className="homework-controls">
          <button type="submit" className="primary" disabled={pending || !valid || !dirty}>
            {ar ? 'حفظ التعديلات' : 'Save changes'}
          </button>
          <button type="button" className="secondary" disabled={pending} onClick={cancel}>
            {ar ? 'إلغاء' : 'Cancel'}
          </button>
        </div>
        {!valid && (
          <p role="alert">
            {ar
              ? 'أكمل اللغتين أو اترك التلميح فارغًا باللغتين.'
              : 'Complete both languages or clear both hint fields.'}
          </p>
        )}
        {error && (
          <p role="alert">
            {ar
              ? 'تعذّر الحفظ. تحقق من النصوص وأعد فتح الواجب.'
              : 'Could not save. Check the wording and reopen the assignment.'}
          </p>
        )}
      </div>
      {rows.map((row) => (
        <fieldset
          key={row.key}
          className={row.heading ? 'homework-wording-group' : ''}
          disabled={pending}
        >
          <legend>{row.name}</legend>
          {languages.map((lang) => {
            const key = row.key + lang
            const Field = row.hint ? 'textarea' : 'input'
            return (
              <label key={lang} className="homework-field">
                <span className="sr-only">{row.name} </span>
                {lang === 'ar' ? 'العربية' : 'English'}
                <Field
                  dir={lang === 'ar' ? 'rtl' : 'ltr'}
                  lang={lang}
                  maxLength={row.hint ? 500 : 160}
                  value={changes[key] ?? row.text[lang]}
                  onChange={(event) => setChanges({ ...changes, [key]: event.target.value })}
                />
              </label>
            )
          })}
        </fieldset>
      ))}
    </form>
  )
}
