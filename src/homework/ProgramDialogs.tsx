import { Dialog } from '@base-ui/react/dialog'
import { Eye, Pencil, Send, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { z } from 'zod'
import { WordingEditor, type EditTarget } from './WordingEditor'
import { useLanguage } from '../useLanguage'
import {
  formatDay,
  HomeworkError,
  homeworkPath,
  homeworkRequest,
  type Form,
  type programsSchema,
} from './api'

type Catalog = z.infer<typeof programsSchema>
type Program = Catalog['programs'][number]
const previewSchema = z.object({
  proposal: z.uuid(),
  context: z.object({ courseName: z.string(), count: z.number().int().nonnegative() }),
})
type Preview = z.infer<typeof previewSchema>
const publishedSchema = z.object({ assignment: z.uuid(), effectiveOn: z.iso.date() })

function FormDialog({
  title,
  children,
  close,
  pending = false,
  action,
}: {
  title: string
  children: ReactNode
  close: () => void
  pending?: boolean
  action?: ReactNode
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const closeLabel = ar ? 'إغلاق' : 'Close'
  return (
    <Dialog.Root open onOpenChange={(open) => !open && !pending && close()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Popup className="grade-dialog homework-form-dialog" dir={ar ? 'rtl' : 'ltr'}>
          <header className="homework-card-header">
            <Dialog.Title className="text-lg font-semibold">{title}</Dialog.Title>
            {action}
            <Dialog.Close
              className="icon-button"
              aria-label={closeLabel}
              title={closeLabel}
              disabled={pending}
            >
              <X size={20} aria-hidden="true" />
            </Dialog.Close>
          </header>
          {children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function FormPreview({
  form,
  close,
  edit,
}: {
  form: Form
  close: () => void
  edit?: EditTarget
}) {
  const [editing, setEditing] = useState(false)
  const [pending, setPending] = useState(false)
  const { language } = useLanguage()
  const ar = language === 'ar'
  const editLabel = ar ? 'تعديل النصوص' : 'Edit wording'
  if (editing && edit)
    return (
      <FormDialog title={editLabel} close={close} pending={pending}>
        <WordingEditor
          form={form}
          target={edit}
          pending={pending}
          setPending={setPending}
          cancel={() => setEditing(false)}
        />
      </FormDialog>
    )
  return (
    <FormDialog
      title={form.label[language]}
      close={close}
      action={
        edit && (
          <button
            className="icon-button ms-auto"
            aria-label={editLabel}
            title={editLabel}
            onClick={() => setEditing(true)}
          >
            <Pencil size={19} aria-hidden="true" />
          </button>
        )
      }
    >
      <Dialog.Description className="muted homework-icon-label">
        <Eye size={16} aria-hidden="true" />
        {ar ? 'معاينة النموذج' : 'Form preview'}
      </Dialog.Description>
      <p>
        {ar ? 'الحد الأقصى لنقاط الواجب' : 'Maximum points per report'} <bdi>{form.cap}</bdi>
      </p>
      {form.sections.map((section) => (
        <section key={section.id} className="homework-preview-section">
          <h3>{section.label[language]}</h3>
          <ul>
            {section.items.map((item) => (
              <li key={item.id}>
                <strong>{item.label[language]}</strong>
                <span className="muted">
                  {item.type === 'choice'
                    ? item.options.map((option) => option.label[language]).join(' / ')
                    : item.type === 'rating'
                      ? `${item.min}–${item.max} · ${item.lowLabel[language]} / ${item.highLabel[language]}`
                      : `${item.target} ${item.unit[language]}`}
                </span>
                {item.guidance && <span>{item.guidance[language]}</span>}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {form.noteGuidance && <p>{form.noteGuidance[language]}</p>}
    </FormDialog>
  )
}

export function PublishForm({
  catalog,
  program,
  currentCourse,
  userId,
  close,
  published,
}: {
  catalog: Catalog
  program: Program
  currentCourse: string
  userId: string
  close: () => void
  published: (date: string, courseName: string) => void
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const [course, setCourse] = useState(
    catalog.courses.some(({ id }) => id === currentCourse) ? currentCourse : '',
  )
  const [group, setGroup] = useState('')
  const [cadence, setCadence] = useState<'daily' | 'once'>('daily')
  const [startsOn, setStartsOn] = useState(catalog.today)
  const [endsOn, setEndsOn] = useState('')
  const [preview, setPreview] = useState<Preview>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<'conflict' | 'failed'>()

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    setPending(true)
    setError(undefined)
    try {
      if (preview) {
        const receipt = await homeworkRequest(
          homeworkPath('programs/confirm'),
          userId,
          publishedSchema,
          {
            proposal: preview.proposal,
          },
        )
        published(receipt.effectiveOn, preview.context.courseName)
      } else {
        const proposal = await homeworkRequest(
          homeworkPath('programs/preview'),
          userId,
          previewSchema,
          {
            operation: 'publish',
            program: program.id,
            expectedRevision: program.revision,
            rubric: program.draft,
            schedule: {
              course,
              audience: group ? { kind: 'group', id: group } : { kind: 'course' },
              cadence: { kind: cadence },
              startsOn,
              endsOn: cadence === 'daily' && endsOn ? endsOn : null,
            },
          },
        )
        setPreview(proposal)
      }
    } catch (failure) {
      if (failure instanceof HomeworkError && failure.status === 409) {
        setError('conflict')
        setPreview(undefined)
      } else {
        setError('failed')
      }
    } finally {
      setPending(false)
    }
  }

  const audience = group
    ? (catalog.groups.find(({ id }) => id === group)?.name ??
      (ar ? 'مجموعة محددة' : 'Selected group'))
    : ar
      ? 'جميع الطلاب المسجّلين حاليًا في الدورة'
      : 'All actively enrolled students in the course'
  const frequency = cadence === 'daily' ? (ar ? 'يوميًا' : 'Daily') : ar ? 'مرة واحدة' : 'Once'
  return (
    <FormDialog title={ar ? 'نشر الواجب' : 'Publish assignment'} close={close} pending={pending}>
      <Dialog.Description>{program.draft.label[language]}</Dialog.Description>
      <form className="homework-publish-fields" onSubmit={(event) => void submit(event)}>
        {preview ? (
          <section className="homework-preview-section" aria-live="polite">
            <h3>{ar ? 'راجع تفاصيل النشر' : 'Review publication'}</h3>
            <p>
              <bdi>{preview.context.courseName}</bdi> · <bdi>{audience}</bdi>
            </p>
            <p>
              {frequency} · <bdi>{formatDay(startsOn, language)}</bdi>
              {cadence === 'daily' && endsOn && (
                <>
                  {' '}
                  – <bdi>{formatDay(endsOn, language)}</bdi>
                </>
              )}
            </p>
            <p>
              {ar ? 'الطلاب المسجلون حاليًا' : 'Currently enrolled'}{' '}
              <bdi>{new Intl.NumberFormat(language).format(preview.context.count)}</bdi>
            </p>
            <p className="muted">
              {preview.context.count === 0
                ? ar
                  ? 'لا يوجد طلاب مسجلون ضمن هذا النطاق حاليًا.'
                  : 'This audience has no enrolled students yet.'
                : ar
                  ? 'سيظهر الواجب في «واجباتي» وفق الجدول.'
                  : 'Students can complete it in My homework on the scheduled days.'}
            </p>
          </section>
        ) : (
          <fieldset className="homework-publish-fields" disabled={pending}>
            <label className="homework-field">
              {ar ? 'الدورة' : 'Course'}
              <select
                required
                value={course}
                onChange={(event) => {
                  setCourse(event.currentTarget.value)
                  setGroup('')
                }}
              >
                <option value="">{ar ? 'اختر دورة' : 'Choose a course'}</option>
                {catalog.courses.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label className="homework-field">
              {ar ? 'الطلاب' : 'Audience'}
              <select value={group} onChange={(event) => setGroup(event.currentTarget.value)}>
                <option value="">
                  {ar
                    ? 'جميع الطلاب المسجّلين حاليًا في الدورة'
                    : 'All actively enrolled students in the course'}
                </option>
                {catalog.groups
                  .filter((item) => item.course === course)
                  .map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
              </select>
            </label>
            <div className="homework-publish-dates">
              <label className="homework-field">
                {ar ? 'التكرار' : 'Frequency'}
                <select
                  value={cadence}
                  onChange={(event) =>
                    setCadence(event.currentTarget.value === 'once' ? 'once' : 'daily')
                  }
                >
                  <option value="daily">{ar ? 'يوميًا' : 'Daily'}</option>
                  <option value="once">{ar ? 'مرة واحدة' : 'Once'}</option>
                </select>
              </label>
              <label className="homework-field">
                {ar ? 'تاريخ البدء' : 'Start date'}
                <input
                  type="date"
                  required
                  min={catalog.today}
                  value={startsOn}
                  onChange={(event) => setStartsOn(event.currentTarget.value)}
                />
              </label>
              {cadence === 'daily' && (
                <label className="homework-field">
                  {ar ? 'تاريخ الانتهاء (اختياري)' : 'End date (optional)'}
                  <input
                    type="date"
                    min={startsOn}
                    value={endsOn}
                    onChange={(event) => setEndsOn(event.currentTarget.value)}
                  />
                </label>
              )}
            </div>
          </fieldset>
        )}
        {error && (
          <p role="alert">
            {error === 'conflict'
              ? ar
                ? 'تغيّرت المسودة أو الدورة، أو يتداخل الموعد مع واجب آخر. راجع الجدول أو أعد فتح المسودة.'
                : 'The draft or course changed, or this schedule overlaps another assignment. Check the schedule or reopen the draft.'
              : ar
                ? 'تعذر إكمال النشر. حاول مرة أخرى.'
                : 'Could not complete publication. Try again.'}
          </p>
        )}
        <div className="homework-controls">
          <button type="submit" className="primary homework-icon-label" disabled={pending}>
            {preview ? (
              <Send size={17} className="icon-directional" aria-hidden="true" />
            ) : (
              <Eye size={17} aria-hidden="true" />
            )}
            {preview
              ? ar
                ? 'انشر للطلاب'
                : 'Publish to students'
              : ar
                ? 'راجع النشر'
                : 'Review publication'}
          </button>
          {preview && (
            <button
              type="button"
              className="secondary"
              disabled={pending}
              onClick={() => setPreview(undefined)}
            >
              {ar ? 'تعديل الجدول' : 'Edit schedule'}
            </button>
          )}
        </div>
      </form>
    </FormDialog>
  )
}
