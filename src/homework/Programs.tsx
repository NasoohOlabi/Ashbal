import { type RefObject, useRef, useState } from 'react'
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

const proposalSchema = z.object({ proposal: z.uuid() })
const pauseSchema = z.object({ assignment: z.uuid(), paused: z.literal(true) })
const savedSchema = z.object({ program: z.uuid(), saved: z.literal(true) })
type Program = z.infer<typeof programsSchema>['programs'][number]

export function Programs({
  assistantHost,
  userId,
  canWrite,
  course,
}: {
  assistantHost: RefObject<HTMLElement | null>
  userId: string
  canWrite: boolean
  course: string
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const dialog = useRef<HTMLDialogElement>(null)
  const [assistantDraft, setAssistantDraft] = useState<string>()
  const [preview, setPreview] = useState<Form>()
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
  return (
    <section className="homework-programs">
      <h2>{ar ? 'البرامج' : 'Programs'}</h2>
      <button
        className="primary"
        disabled={!canWrite || (!!course && !data.data && !data.error)}
        onClick={() =>
          setAssistantDraft(
            ar
              ? `ساعدني في إنشاء واجب${target}. `
              : `Help me create a homework assignment${target}. `,
          )
        }
      >
        {ar ? 'إنشاء مع المساعد' : 'Create with assistant'}
      </button>
      {(data.error || error) && (
        <p role="alert">
          {ar ? 'تعذر تحديث البرامج.' : 'Could not update programs.'}{' '}
          <button className="secondary" onClick={data.retry}>
            {ar ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </p>
      )}
      <h3>{ar ? 'القوالب' : 'Templates'}</h3>
      {data.data?.templates.map((template) => (
        <article className="homework-program-row" key={template.id}>
          <strong>{template.rubric.label[language]}</strong>
          <div className="homework-controls">
            <button type="button" className="secondary" onClick={() => setPreview(template.rubric)}>
              {ar ? 'معاينة' : 'Preview'}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={!canWrite}
              onClick={() =>
                setAssistantDraft(
                  ar
                    ? `استخدم قالب «${template.rubric.label.ar}» لإنشاء واجب${target}. `
                    : `Use the ${template.rubric.label.en} template to create a homework assignment${target}. `,
                )
              }
            >
              {ar ? 'استخدام القالب' : 'Use template'}
            </button>
          </div>
        </article>
      ))}
      {preview && (
        <section className="homework-detail">
          <div className="homework-controls">
            <h3>{preview.label[language]}</h3>
            <button type="button" className="secondary" onClick={() => setPreview(undefined)}>
              {ar ? 'إغلاق المعاينة' : 'Close preview'}
            </button>
          </div>
          <p>
            {ar ? 'نقاط اليوم' : 'Points per report'} <bdi>{preview.cap}</bdi>
          </p>
          {preview.sections.map((section) => (
            <div key={section.id}>
              <h4>{section.label[language]}</h4>
              {section.items.map((item) => (
                <p key={item.id} className="homework-program-row">
                  <strong>{item.label[language]}</strong>
                  <span>
                    {item.type === 'choice'
                      ? item.options.map((option) => option.label[language]).join(' · ')
                      : item.type === 'rating'
                        ? `${item.min}–${item.max} · ${item.lowLabel[language]} / ${item.highLabel[language]}`
                        : `${item.target} ${item.unit[language]}`}
                  </span>
                </p>
              ))}
            </div>
          ))}
        </section>
      )}
      <h3>{ar ? 'البرامج المحفوظة' : 'Saved programs'}</h3>
      {data.data?.programs.length === 0 && (
        <p>{ar ? 'لا برامج محفوظة بعد.' : 'No saved programs yet.'}</p>
      )}
      {data.data?.programs.map((program) => (
        <article className="homework-program-row" key={program.id}>
          <strong>{program.draft.label[language]}</strong>
          <div className="homework-controls">
            <button className="secondary" onClick={() => setPreview(program.draft)}>
              {ar ? 'معاينة' : 'Preview'}
            </button>
            {!program.retired && canWrite && (
              <button className="secondary" onClick={() => setSettings(program)}>
                {ar ? 'إرشادات التقييم' : 'Grading instructions'}
              </button>
            )}
            {!program.retired && (
              <button
                className="secondary"
                disabled={!canWrite}
                onClick={() =>
                  setAssistantDraft(
                    ar
                      ? `حرّر برنامج الواجبات «${program.draft.label.ar}». `
                      : `Edit the homework program ${program.draft.label.en}. `,
                  )
                }
              >
                {ar ? 'تحرير مع المساعد' : 'Edit with assistant'}
              </button>
            )}
          </div>
        </article>
      ))}
      <h3>{ar ? 'الجداول' : 'Schedules'}</h3>
      {data.data?.assignments.length === 0 && <p>{ar ? 'لا جداول بعد.' : 'No schedules yet.'}</p>}
      {data.data?.assignments.map((assignment) => {
        const program = data.data?.programs.find((item) => item.id === assignment.program)
        return (
          <article className="homework-program-row" key={assignment.id}>
            <div>
              <strong>{program?.draft.label[language]}</strong>
              <p>
                {data.data?.courses.find((item) => item.id === assignment.course)?.name} ·{' '}
                {formatDay(assignment.startsOn, language)}
                {assignment.endsOn && ` · ${formatDay(assignment.endsOn, language)}`}
              </p>
              {program && !assignment.retired && canWrite && (
                <button className="secondary" onClick={() => setSettings(program)}>
                  {ar ? 'إعدادات الواجب' : 'Assignment settings'}
                </button>
              )}
            </div>
            {assignment.paused ? (
              <span>{ar ? 'متوقف مؤقتًا' : 'Paused'}</span>
            ) : (
              !assignment.retired && (
                <div className="homework-controls">
                  <button
                    className="secondary"
                    disabled={pending || !canWrite}
                    onClick={() => void pauseAssignment(assignment.id, assignment.revision)}
                  >
                    {pause?.assignment === assignment.id
                      ? ar
                        ? 'تأكيد الإيقاف'
                        : 'Confirm pause'
                      : ar
                        ? 'إيقاف مؤقت'
                        : 'Pause'}
                  </button>
                  {pause?.assignment === assignment.id && (
                    <button
                      className="secondary"
                      disabled={pending}
                      onClick={() => setPause(undefined)}
                    >
                      {ar ? 'إلغاء' : 'Cancel'}
                    </button>
                  )}
                </div>
              )
            )}
          </article>
        )
      })}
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
          <fieldset className="homework-guidance-fields" key={field.id}>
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
          ? 'انشر نسخة المسودة مع مساعد الموقع لتطبيق الإرشادات.'
          : 'Publish the draft version with the site assistant to apply the instructions.'}
      </p>
    </section>
  )
}
