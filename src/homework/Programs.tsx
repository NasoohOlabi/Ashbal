import { type RefObject, useRef, useState } from 'react'
import {
  Archive,
  CalendarDays,
  CircleCheck,
  Clock,
  Eye,
  FileText,
  LayoutTemplate,
  Pause,
  Send,
  Settings2,
  Sparkles,
  Users,
} from 'lucide-react'
import { createPortal } from 'react-dom'
import { z } from 'zod'
import { AssistantDialog } from '../SiteAssistant'
import { useLanguage } from '../useLanguage'
import {
  formatDay,
  homeworkPath,
  homeworkRequest,
  programsSchema,
  useHomework,
  type Form,
} from './api'
import { FormPreview, PublishForm } from './ProgramDialogs'

const proposalSchema = z.object({ proposal: z.uuid() })
const pauseSchema = z.object({ assignment: z.uuid(), paused: z.literal(true) })
const savedSchema = z.object({ program: z.uuid(), saved: z.literal(true) })
type Catalog = z.infer<typeof programsSchema>
type Program = Catalog['programs'][number]

export function Programs({
  creationHost,
  assistantHost,
  userId,
  canWrite,
  course,
}: {
  creationHost: HTMLElement | null
  assistantHost: RefObject<HTMLElement | null>
  userId: string
  canWrite: boolean
  course: string
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const dialog = useRef<HTMLDialogElement>(null)
  const [assistantDraft, setAssistantDraft] = useState<string>()
  const [preview, setPreview] = useState<{
    form: Form
    assignment?: Catalog['assignments'][number]
  }>()
  const [publishing, setPublishing] = useState<Program>()
  const [receipt, setReceipt] = useState<{ date: string; courseName: string }>()
  const [settings, setSettings] = useState<Program>()
  const [pause, setPause] = useState<{ assignment: string; proposal: string }>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(false)
  const data = useHomework(homeworkPath('programs'), userId, programsSchema)
  const courseName = data.data?.courses.find((item) => item.id === course)?.name
  const target = courseName ? (ar ? ` لدورة «${courseName}»` : ` for “${courseName}”`) : ''
  if (settings)
    return (
      <GuidanceSettings
        key={settings.id}
        program={settings}
        userId={userId}
        close={() => {
          setSettings(undefined)
          data.retry()
        }}
      />
    )
  async function pauseAssignment(assignment: string, revision: number) {
    setPending(true)
    setError(false)
    try {
      if (pause?.assignment === assignment) {
        await homeworkRequest(homeworkPath('programs/confirm'), userId, pauseSchema, {
          proposal: pause.proposal,
        })
        setPause(undefined)
        data.retry()
      } else {
        const { proposal } = await homeworkRequest(
          homeworkPath('programs/preview'),
          userId,
          proposalSchema,
          { operation: 'pause', assignment, expectedRevision: revision },
        )
        setPause({ assignment, proposal })
      }
    } catch {
      setError(true)
    } finally {
      setPending(false)
    }
  }
  const catalog = data.data
  const createLabel = ar ? 'إنشاء مع المساعد' : 'Create with assistant'
  const assignments = catalog?.assignments.filter((item) => !item.retired) ?? []
  const archivedAssignments = catalog?.assignments.filter((item) => item.retired) ?? []
  const archivedForms = catalog?.programs.filter((item) => item.retired) ?? []
  const savedForms = catalog?.programs
    .filter((item) => !item.retired)
    .map((program) => {
      const schedules = catalog.assignments.filter((item) => item.program === program.id)
      const draft = JSON.stringify(program.draft)
      const changed =
        schedules.length > 0 &&
        !schedules.some((item) => JSON.stringify(item.versions?.at(-1)?.rubric) === draft)
      return {
        program,
        schedules,
        changed,
        needsPublication: !schedules.length || changed,
      }
    })
    .sort((a, b) => Number(b.needsPublication) - Number(a.needsPublication))
  const draftsFirst = savedForms?.some((item) => item.needsPublication)
  const publishedAssignments = catalog && assignments.length > 0 && (
    <section className="homework-program-section">
      <h2 className="homework-icon-label">
        <CalendarDays size={20} aria-hidden="true" />
        {ar ? 'الواجبات المنشورة' : 'Published assignments'}
      </h2>
      <div className="homework-card-grid">
        {assignments.map((assignment) => {
          const confirming = pause?.assignment === assignment.id
          return (
            <AssignmentCard
              key={assignment.id}
              catalog={catalog}
              assignment={assignment}
              preview={(form, assignment) => setPreview({ form, assignment })}
              controls={
                canWrite
                  ? {
                      confirming,
                      pending,
                      pause: () => void pauseAssignment(assignment.id, assignment.revision),
                      cancel: () => setPause(undefined),
                    }
                  : undefined
              }
            />
          )
        })}
      </div>
    </section>
  )
  return (
    <section className="homework-programs">
      {creationHost &&
        createPortal(
          <button
            aria-label={createLabel}
            title={createLabel}
            className="primary homework-create"
            disabled={!canWrite || !catalog}
            onClick={() =>
              setAssistantDraft(
                ar
                  ? 'ساعدني في إعداد مسودة واجب' + target + '. '
                  : 'Help me draft a homework assignment' + target + '. ',
              )
            }
          >
            <Sparkles size={18} aria-hidden="true" />
          </button>,
          creationHost,
        )}
      {(data.error || error) && (
        <p role="alert">
          {ar ? 'تعذر تحديث الواجبات.' : 'Could not update assignments.'}{' '}
          <button
            className="secondary"
            onClick={() => {
              setError(false)
              setPause(undefined)
              data.retry()
            }}
          >
            {ar ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </p>
      )}
      {!catalog && !data.error && (
        <p role="status">{ar ? 'جارٍ تحميل الواجبات…' : 'Loading assignments…'}</p>
      )}
      {receipt && (
        <p className="panel homework-card homework-icon-label" role="status">
          <CircleCheck size={19} aria-hidden="true" />
          <span>
            {receipt.date > (catalog?.today ?? receipt.date)
              ? ar
                ? 'جُدول الواجب في'
                : 'Assignment scheduled for'
              : ar
                ? 'نُشر الواجب في'
                : 'Assignment published to'}{' '}
            <bdi>{receipt.courseName}</bdi>
            {' · '}
            {ar ? 'يبدأ' : 'Starts'} {formatDay(receipt.date, language)}
          </span>
        </p>
      )}
      {catalog && (
        <>
          {!draftsFirst && publishedAssignments}
          <section className="homework-program-section">
            <h2 className="homework-icon-label">
              <FileText size={20} aria-hidden="true" />
              {ar ? 'النماذج المحفوظة' : 'Saved forms'}
            </h2>
            {!savedForms?.length && (
              <p className="muted">
                {ar
                  ? 'ابدأ مع المساعد أو اختر قالبًا أدناه.'
                  : 'Start with the assistant or choose a template below.'}
              </p>
            )}
            <div className="homework-card-grid">
              {savedForms?.map(({ program, schedules, changed, needsPublication }) => {
                return (
                  <article
                    className="panel homework-card"
                    data-draft={needsPublication}
                    key={program.id}
                  >
                    <header className="homework-card-header">
                      <h4>{program.draft.label[language]}</h4>
                      <span className="homework-status">
                        <FileText size={15} aria-hidden="true" />
                        {schedules.length === 0
                          ? ar
                            ? 'مسودة'
                            : 'Draft'
                          : changed
                            ? ar
                              ? 'تعديلات غير منشورة'
                              : 'Unpublished changes'
                            : ar
                              ? 'له جدول نشر'
                              : 'Has published schedule'}
                      </span>
                    </header>
                    {schedules.length === 0 && (
                      <p className="muted">
                        {ar
                          ? 'يظهر هذا النموذج للطلاب بعد نشره لدورة.'
                          : 'Students can see this form once you publish it to a course.'}
                      </p>
                    )}
                    {canWrite && changed && (
                      <p className="muted">
                        {ar
                          ? 'لتطبيق التعديلات على واجب منشور، حدّد موعد التحديث مع المساعد.'
                          : 'To apply these edits to a published assignment, schedule the update with the assistant.'}
                      </p>
                    )}
                    <div className="homework-controls">
                      {canWrite && (
                        <button
                          className={
                            schedules.length
                              ? 'secondary homework-icon-label'
                              : 'primary homework-icon-label'
                          }
                          disabled={!catalog.courses.length}
                          onClick={() => {
                            setReceipt(undefined)
                            setPublishing(program)
                          }}
                        >
                          <Send size={17} className="icon-directional" aria-hidden="true" />
                          {schedules.length
                            ? ar
                              ? 'نشر لجدول جديد'
                              : 'Publish to a new schedule'
                            : ar
                              ? 'نشر الواجب'
                              : 'Publish assignment'}
                        </button>
                      )}
                      <button
                        className="secondary homework-icon-label"
                        onClick={() => setPreview({ form: program.draft })}
                      >
                        <Eye size={17} aria-hidden="true" />
                        {ar ? 'معاينة' : 'Preview'}
                      </button>
                    </div>
                    {canWrite && (
                      <div className="homework-controls homework-card-tools">
                        <button
                          className="secondary homework-icon-label"
                          onClick={() => setSettings(program)}
                        >
                          <Settings2 size={17} aria-hidden="true" />
                          {ar ? 'إرشادات التقييم' : 'Grading instructions'}
                        </button>
                        <button
                          className="secondary homework-icon-label"
                          onClick={() =>
                            setAssistantDraft(
                              changed
                                ? ar
                                  ? 'جدول تطبيق مسودة برنامج «' +
                                    program.draft.label.ar +
                                    '» على واجب منشور. '
                                  : 'Help me schedule the saved edits to “' +
                                    program.draft.label.en +
                                    '” on a published assignment. '
                                : ar
                                  ? 'حرّر برنامج الواجبات «' + program.draft.label.ar + '». '
                                  : 'Edit the homework program “' + program.draft.label.en + '”. ',
                            )
                          }
                        >
                          <Sparkles size={17} aria-hidden="true" />
                          {changed
                            ? ar
                              ? 'جدولة التحديث مع المساعد'
                              : 'Schedule update with assistant'
                            : ar
                              ? 'تحرير مع المساعد'
                              : 'Edit with assistant'}
                        </button>
                      </div>
                    )}
                  </article>
                )
              })}
            </div>
          </section>
          {draftsFirst && publishedAssignments}
          <section className="homework-program-section">
            <h2 className="homework-icon-label">
              <LayoutTemplate size={20} aria-hidden="true" />
              {ar ? 'القوالب' : 'Templates'}
            </h2>
            <div className="homework-card-grid">
              {catalog.templates.map((template) => (
                <article className="panel homework-card homework-template" key={template.id}>
                  <h4>{template.rubric.label[language]}</h4>
                  <div className="homework-controls">
                    <button
                      className="secondary homework-icon-label"
                      onClick={() => setPreview({ form: template.rubric })}
                    >
                      <Eye size={17} aria-hidden="true" />
                      {ar ? 'معاينة' : 'Preview'}
                    </button>
                    <button
                      className="secondary homework-icon-label"
                      disabled={!canWrite}
                      onClick={() =>
                        setAssistantDraft(
                          ar
                            ? 'استخدم قالب «' +
                                template.rubric.label.ar +
                                '» لإعداد مسودة واجب' +
                                target +
                                '. '
                            : 'Use the ' +
                                template.rubric.label.en +
                                ' template to draft a homework assignment' +
                                target +
                                '. ',
                        )
                      }
                    >
                      <Sparkles size={17} aria-hidden="true" />
                      {ar ? 'استخدام القالب' : 'Use template'}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>
          {(archivedForms.length > 0 || archivedAssignments.length > 0) && (
            <details className="homework-archive">
              <summary>{ar ? 'الواجبات المؤرشفة' : 'Archived homework'}</summary>
              <div className="homework-card-grid">
                {archivedAssignments.map((assignment) => (
                  <AssignmentCard
                    key={assignment.id}
                    catalog={catalog}
                    assignment={assignment}
                    preview={(form, assignment) => setPreview({ form, assignment })}
                  />
                ))}
                {archivedForms.map((program) => (
                  <button
                    className="panel homework-card homework-archived-form"
                    key={program.id}
                    onClick={() => setPreview({ form: program.draft })}
                  >
                    <FileText size={18} aria-hidden="true" />
                    {program.draft.label[language]}
                  </button>
                ))}
              </div>
            </details>
          )}
          {publishing && (
            <PublishForm
              catalog={catalog}
              program={publishing}
              currentCourse={course}
              userId={userId}
              close={() => {
                setPublishing(undefined)
                data.retry()
              }}
              published={(date, courseName) => {
                setReceipt({ date, courseName })
                setPublishing(undefined)
                data.retry()
              }}
            />
          )}
        </>
      )}
      {preview && (
        <FormPreview
          form={preview.form}
          close={() => setPreview(undefined)}
          edit={
            canWrite && preview.assignment && catalog
              ? {
                  assignment: preview.assignment,
                  today: catalog.today,
                  userId,
                  saved: () => {
                    setPreview(undefined)
                    setPause(undefined)
                    data.retry()
                  },
                }
              : undefined
          }
        />
      )}
      {assistantDraft !== undefined &&
        assistantHost.current &&
        createPortal(
          <AssistantDialog
            dialog={dialog}
            userId={userId}
            connected={navigator.onLine}
            canWrite={canWrite}
            role={'administrator'}
            initialDraft={assistantDraft}
            launchMode="new"
            onClose={() => {
              setAssistantDraft(undefined)
              data.retry()
            }}
          />,
          assistantHost.current,
        )}
    </section>
  )
}
function AssignmentCard({
  catalog,
  assignment,
  preview,
  controls,
}: {
  catalog: Catalog
  assignment: Catalog['assignments'][number]
  preview: (form: Form, assignment?: Catalog['assignments'][number]) => void
  controls?: { confirming: boolean; pending: boolean; pause: () => void; cancel: () => void }
}) {
  const confirming = controls?.confirming
  const { language } = useLanguage()
  const ar = language === 'ar'
  const program = catalog.programs.find((item) => item.id === assignment.program)
  const todayVersion = assignment.versions
    ?.filter((version) => version.date <= catalog.today)
    .at(-1)
  const next = assignment.versions?.find((v) => v.date > catalog.today)
  const form = (todayVersion ?? next)?.rubric
  const courseName = catalog.courses.find((item) => item.id === assignment.course)?.name
  const end = assignment.endsOn ?? (assignment.cadence === 'once' ? assignment.startsOn : undefined)
  const ended = !!end && end < catalog.today
  const future = assignment.startsOn > catalog.today
  const status = assignment.retired
    ? ar
      ? 'مؤرشف'
      : 'Archived'
    : assignment.paused
      ? ar
        ? 'متوقف مؤقتًا'
        : 'Paused'
      : ended
        ? ar
          ? 'انتهى'
          : 'Ended'
        : future
          ? ar
            ? 'مجدول'
            : 'Scheduled'
          : ar
            ? 'منشور'
            : 'Published'
  const StatusIcon =
    assignment.retired || ended ? Archive : assignment.paused ? Pause : future ? Clock : CircleCheck
  const audience =
    assignment.audience === 'course'
      ? ar
        ? 'جميع الطلاب المسجّلين حاليًا في الدورة'
        : 'All actively enrolled students in the course'
      : assignment.audience === 'group'
        ? (catalog.groups.find((item) => item.id === assignment.group)?.name ??
          (ar ? 'مجموعة محددة' : 'Selected group'))
        : ar
          ? 'طلاب محددون'
          : 'Selected students'
  const weekday = new Intl.DateTimeFormat(language, { weekday: 'short', timeZone: 'UTC' })
  const frequency =
    assignment.cadence === 'weekdays'
      ? new Intl.ListFormat(language).format(
          assignment.weekdays.map((day) => weekday.format(new Date(Date.UTC(2024, 0, day)))),
        )
      : assignment.cadence === 'once'
        ? ar
          ? 'مرة واحدة'
          : 'Once'
        : ar
          ? 'يوميًا'
          : 'Daily'
  const label =
    form?.label[language] ?? program?.draft.label[language] ?? (ar ? 'واجب' : 'Assignment')
  const pauseLabel = ar ? 'إيقاف مؤقت' : 'Pause'
  return (
    <article className="panel homework-card homework-assignment">
      <header className="homework-card-header">
        <h4>
          {form ? (
            <button
              className="homework-inspect"
              onClick={() => preview(form, controls && !ended ? assignment : undefined)}
            >
              {label}
            </button>
          ) : (
            label
          )}
        </h4>
        <span className="homework-status">
          <StatusIcon size={15} aria-hidden="true" />
          {status}
        </span>
      </header>
      <div className="homework-assignment-body">
        <div className="homework-description">
          <p className="homework-icon-label muted">
            <Users size={16} aria-hidden="true" />
            <span>
              <strong>
                <bdi>{courseName ?? (ar ? 'دورة غير متاحة' : 'Unavailable course')}</bdi>
              </strong>{' '}
              · <bdi>{audience}</bdi>
            </span>
          </p>
          <p className="homework-icon-label muted">
            <Clock size={16} aria-hidden="true" />
            <span>
              {frequency} · {assignment.cadence !== 'once' && (ar ? 'بدءًا من ' : 'Starts ')}
              <bdi>{formatDay(assignment.startsOn, language)}</bdi>
              {assignment.endsOn && assignment.endsOn !== assignment.startsOn && (
                <>
                  {' '}
                  – <bdi>{formatDay(assignment.endsOn, language)}</bdi>
                </>
              )}
            </span>
          </p>
          {next && todayVersion && (
            <p className="muted">
              {ar ? 'تحديث النموذج في' : 'Form update on'} {formatDay(next.date, language)}
              {next.rubric.label[language] !== label && (
                <>
                  {' '}
                  · <bdi>{next.rubric.label[language]}</bdi>
                </>
              )}
            </p>
          )}
        </div>
        {controls && !assignment.retired && !assignment.paused && !ended && !confirming && (
          <button
            className="secondary homework-pause"
            aria-label={pauseLabel}
            title={pauseLabel}
            disabled={controls.pending}
            onClick={controls.pause}
          >
            <Pause size={18} aria-hidden="true" />
          </button>
        )}
      </div>
      {confirming && (
        <p className="muted homework-pause-note">
          {ar
            ? 'يتوقف الواجب للطلاب وتُحفظ التقارير السابقة.'
            : 'Pausing stops the assignment for students and keeps previous reports.'}
        </p>
      )}
      {assignment.paused && !assignment.retired && (
        <p className="muted">
          {ar
            ? 'لا يمكن للطلاب إرسال تقارير جديدة لهذا الواجب.'
            : 'Students cannot submit new reports for this assignment.'}
        </p>
      )}
      {controls && confirming && (
        <div className="homework-controls">
          <button
            className="secondary homework-icon-label"
            disabled={controls.pending}
            onClick={controls.pause}
          >
            <Pause size={17} aria-hidden="true" />
            {ar ? 'تأكيد الإيقاف' : 'Confirm pause'}
          </button>
          <button className="secondary" disabled={controls.pending} onClick={controls.cancel}>
            {ar ? 'إلغاء' : 'Cancel'}
          </button>
        </div>
      )}
    </article>
  )
}

function GuidanceSettings({
  program,
  userId,
  close,
}: {
  program: Program
  userId: string
  close: () => void
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const fields = [
    ...program.draft.sections
      .flatMap((section) => section.items)
      .map((task) => ({
        id: task.id,
        label: task.label,
        guidance: task.guidance,
      })),
    {
      id: '__note',
      label: { ar: 'ملاحظات للمعلّم', en: 'Note to the teacher' },
      guidance: program.draft.noteGuidance,
    },
  ]
  const [draft, setDraft] = useState<Record<string, { ar: string; en: string }>>({})
  const [proposal, setProposal] = useState<string>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(false)
  const changes = Object.entries(draft).map(
    ([id, value]) => [id, value.ar.trim() || value.en.trim() ? value : null] as const,
  )
  const invalid = changes.some(([, value]) => value && (!value.ar.trim() || !value.en.trim()))
  async function save() {
    setPending(true)
    setError(false)
    try {
      if (proposal) {
        await homeworkRequest(homeworkPath('programs/confirm'), userId, savedSchema, { proposal })
        close()
      } else {
        const result = await homeworkRequest(
          homeworkPath('programs/preview'),
          userId,
          proposalSchema,
          {
            operation: 'updateGuidance',
            program: program.id,
            expectedRevision: program.revision,
            changes: Object.fromEntries(changes),
          },
        )
        setProposal(result.proposal)
      }
    } catch {
      setError(true)
    } finally {
      setPending(false)
    }
  }
  return (
    <section className="homework-programs">
      <h2>
        {ar ? 'إرشادات التقييم' : 'Grading instructions'} · {program.draft.label[language]}
      </h2>
      {proposal ? (
        <div className="homework-guidance-preview">
          <h3>{ar ? 'معاينة إرشادات المسودة' : 'Preview draft instructions'}</h3>
          {changes.map(([id, value]) => (
            <section key={id}>
              <strong>{fields.find((field) => field.id === id)?.label[language]}</strong>
              {value ? (
                <>
                  <p dir="rtl">{value.ar}</p>
                  <p dir="ltr">{value.en}</p>
                </>
              ) : (
                <p>{ar ? 'استخدام الإرشاد الافتراضي' : 'Use the default instruction'}</p>
              )}
            </section>
          ))}
        </div>
      ) : (
        fields.map((field) => (
          <fieldset className="panel homework-card homework-guidance-fields" key={field.id}>
            <legend>{field.label[language]}</legend>
            {(['ar', 'en'] as const).map((lang) => (
              <label key={lang} className="homework-field">
                {lang === 'ar' ? 'العربية' : 'English'}
                <textarea
                  rows={2}
                  maxLength={500}
                  dir={lang === 'ar' ? 'rtl' : 'ltr'}
                  disabled={pending}
                  value={draft[field.id]?.[lang] ?? field.guidance?.[lang] ?? ''}
                  onChange={(event) => {
                    const value = event.currentTarget.value
                    setDraft((current) => ({
                      ...current,
                      [field.id]: {
                        ...(current[field.id] ?? field.guidance ?? { ar: '', en: '' }),
                        [lang]: value,
                      },
                    }))
                  }}
                />
              </label>
            ))}
          </fieldset>
        ))
      )}
      {invalid && (
        <p role="status">
          {ar
            ? 'أدخل النص باللغتين أو اترك الحقلين فارغين.'
            : 'Enter both translations or leave both blank.'}
        </p>
      )}
      {error && (
        <p role="alert">
          {ar
            ? 'تعذر حفظ الإرشادات. راجع النص وحاول ثانية.'
            : 'Could not save instructions. Check the text and retry.'}
        </p>
      )}
      <div className="homework-controls">
        <button
          className="primary"
          disabled={pending || invalid || !changes.length}
          onClick={() => void save()}
        >
          {proposal ? (ar ? 'تأكيد حفظ المسودة' : 'Confirm save draft') : ar ? 'معاينة' : 'Preview'}
        </button>
        <button
          className="secondary"
          disabled={pending}
          onClick={() => (proposal ? setProposal(undefined) : close())}
        >
          {proposal ? (ar ? 'تعديل' : 'Revise') : ar ? 'إلغاء' : 'Cancel'}
        </button>
      </div>
      <p>
        {ar
          ? 'تُحفظ الإرشادات في المسودة. لتطبيقها على واجب منشور، حدّد موعد التحديث مع المساعد.'
          : 'Instructions are saved to the draft. To apply them to a published assignment, schedule the update with the assistant.'}
      </p>
    </section>
  )
}
