import { useId, useRef, useState, type CSSProperties } from 'react'
import { ChevronLeft, ChevronRight, ClipboardList, Check, Circle, Minus, Clock } from 'lucide-react'
import { DirectionProvider } from '@base-ui/react/direction-provider'
import { Tabs } from '@base-ui/react/tabs'
import { WorkspaceSectionTabList } from '../WorkspaceSections'
import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@base-ui/react/radio-group'
import { setQuery, useQueryState } from '../queryState'
import { WorkspacePageHeader } from '../WorkspacePageHeader'
import { useLanguage } from '../useLanguage'
import { pointDigits } from '../pointPages'
import {
  daySchema,
  formatDay,
  formatGrade,
  HomeworkError,
  homeworkPath,
  homeworkRequest,
  shiftDay,
  useHomework,
  type Answers,
  type HomeworkDay,
  type HomeworkTask,
  type Mine,
} from './api'
import type { Drafts, Submission } from './drafts'
import { Standings } from './Standings'
import { KindnessRating } from './KindnessRating'
import { TaskGuidance } from './TaskGuidance'
import { estimate } from './estimate'
import './homework.css'

function HomeworkWeek({
  days,
  date,
  today,
  summary,
}: {
  days: NonNullable<Mine['assignments'][number]['calendar']>['days']
  date: string
  today: string
  summary: boolean
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const weekday = new Intl.DateTimeFormat(language, {
    weekday: 'long',
    timeZone: 'UTC',
  })
  return (
    <div className="homework-calendar">
      {days.map((item) => {
        const future = item.date > today
        const Icon = item.saved ? Check : future ? Clock : item.scheduled ? Circle : Minus
        const status = item.saved
          ? ar
            ? 'محفوظ'
            : 'Saved'
          : future
            ? ar
              ? 'قادم'
              : 'Future'
            : item.scheduled
              ? ar
                ? 'لم يُسجّل'
                : 'Unreported'
              : ar
                ? 'بلا واجب'
                : 'Not scheduled'
        const grade = summary && item.saved ? formatGrade(item.grade, language) : ''
        const label = [formatDay(item.date, language, 'long'), status, grade]
          .filter(Boolean)
          .join(' · ')
        return (
          <button
            type="button"
            key={item.date}
            aria-current={item.date === date ? 'date' : undefined}
            className="secondary"
            aria-label={label}
            title={label}
            disabled={future}
            onClick={() => setQuery({ homeworkDate: item.date, homeworkView: 'day' })}
          >
            <small>{weekday.format(new Date(item.date))}</small>
            <strong>{Number(item.date.slice(-2))}</strong>
            {grade ? <small>{grade}</small> : <Icon size={14} aria-hidden="true" />}
          </button>
        )
      })}
    </div>
  )
}

export function StudentHomework({
  userId,
  course,
  mine,
  offline,
  drafts,
  retry,
  refresh,
}: {
  userId: string
  course: string
  mine?: Mine
  offline: boolean
  drafts: Drafts
  retry: () => void
  refresh: () => void
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const query = useQueryState()
  const title = ar ? 'واجباتي' : 'My homework'
  const today = mine?.today
  const date = query.homeworkDate || today
  const assignments = mine?.assignments.filter((item) => !course || item.courseId === course) ?? []
  const assignment =
    assignments.find((item) => item.id === query.homeworkAssignment) ??
    (assignments.length === 1 ? assignments[0] : undefined)
  const view =
    query.homeworkView === 'summary' ||
    (query.homeworkView === 'standings' && assignment?.standings)
      ? query.homeworkView
      : 'day'
  const calendar = assignment?.calendar
  const day = calendar?.days.find((item) => item.date === date)
  const resource = useHomework(
    homeworkPath('day', { assignment: assignment?.id ?? '', date: date ?? '' }),
    userId,
    daySchema,
    !offline && !!assignment && !!date && !!day?.scheduled && date <= (today ?? ''),
  )
  const changeDate = (next: string) => setQuery({ homeworkDate: next })
  return (
    <section className="homework">
      <WorkspacePageHeader
        title={title}
        actions={
          !offline &&
          date &&
          today &&
          assignments.length > 0 && (
            <div className="homework-date">
              <button
                type="button"
                className="icon-button secondary"
                aria-label={ar ? 'اليوم السابق' : 'Previous day'}
                onClick={() => changeDate(shiftDay(date, -1))}
              >
                <ChevronLeft className="icon-directional" aria-hidden="true" />
              </button>

              <input
                aria-label={ar ? 'تاريخ الواجب' : 'Homework date'}
                type="date"
                value={date}
                max={today}
                onChange={(event) => {
                  if (event.currentTarget.value) changeDate(event.currentTarget.value)
                }}
              />

              <button
                type="button"
                className="icon-button secondary"
                aria-label={ar ? 'اليوم التالي' : 'Next day'}
                disabled={date >= today}
                onClick={() => changeDate(shiftDay(date, 1))}
              >
                <ChevronRight className="icon-directional" aria-hidden="true" />
              </button>
            </div>
          )
        }
      />
      {offline ? (
        <p role="status">
          {ar ? 'اتصل بالإنترنت لفتح واجباتك وحفظها.' : 'Connect to open and save your homework.'}
        </p>
      ) : !mine || !date || !today ? (
        <p>
          <button className="secondary" onClick={retry}>
            {ar ? 'تحديث الواجبات' : 'Refresh homework'}
          </button>
        </p>
      ) : assignments.length === 0 ? (
        <p className="panel homework-icon-label">
          <ClipboardList size={20} aria-hidden="true" />
          {course
            ? ar
              ? 'لا واجبات منشورة لك في هذه الدورة.'
              : 'No homework has been published for you in this course.'
            : ar
              ? 'لا واجبات منشورة لك بعد.'
              : 'No homework has been published for you yet.'}
        </p>
      ) : (
        <>
          {assignments.length > 1 && (
            <div className="homework-controls" aria-label={ar ? 'الواجبات' : 'Assignments'}>
              {assignments.map((item) => (
                <button
                  type="button"
                  className="secondary"
                  key={item.id}
                  aria-pressed={item.id === assignment?.id}
                  onClick={() => setQuery({ homeworkAssignment: item.id })}
                >
                  {item.label[language]}
                  {item.calendar?.days.some((day) => day.date === date && day.saved) &&
                    (ar ? ' · محفوظ' : ' · Saved')}
                </button>
              ))}
            </div>
          )}
          {assignment && (
            <DirectionProvider direction={ar ? 'rtl' : 'ltr'}>
              <Tabs.Root
                className="homework-views"
                value={view}
                onValueChange={(value) => {
                  if (value === 'day' || value === 'summary' || value === 'standings')
                    setQuery({ homeworkView: value })
                }}
              >
                <WorkspaceSectionTabList label={title}>
                  <Tabs.Tab value="day">{ar ? 'سجل اليوم' : 'Day'}</Tabs.Tab>
                  <Tabs.Tab value="summary">{ar ? 'آخر ٧ أيام' : 'Last 7 days'}</Tabs.Tab>
                  {assignment.standings && (
                    <Tabs.Tab value="standings">
                      {ar ? 'ترتيب المجموعة' : 'Group standings'}
                    </Tabs.Tab>
                  )}
                </WorkspaceSectionTabList>
                <Tabs.Panel value={view}>
                  {view === 'standings' ? (
                    <Standings userId={userId} course={assignment.courseId} student />
                  ) : (
                    calendar && (
                      <>
                        {view === 'summary' && (
                          <p className="homework-score">
                            <strong>{formatGrade(calendar.grade, language)}</strong>
                            <span>
                              {new Intl.NumberFormat(language).format(calendar.reported)} /{' '}
                              {new Intl.NumberFormat(language).format(calendar.scheduled)}{' '}
                              {ar ? 'أيام مسجلة' : 'days reported'}
                            </span>
                            {calendar.points !== null && (
                              <span>
                                <bdi>{calendar.points}</bdi> {ar ? 'نقطة' : 'points'}
                              </span>
                            )}
                          </p>
                        )}
                        {date !== today && (
                          <button
                            className="secondary homework-today"
                            onClick={() => changeDate('')}
                          >
                            {ar ? 'اليوم' : 'Today'}
                          </button>
                        )}
                        <HomeworkWeek
                          days={calendar.days}
                          date={date}
                          today={today}
                          summary={view === 'summary'}
                        />
                        {view === 'day' &&
                          (!day?.scheduled ? (
                            <p>
                              {ar
                                ? 'لا واجب في هذا التاريخ.'
                                : 'No homework scheduled on this date.'}
                            </p>
                          ) : resource.error ? (
                            <p role="alert">
                              {ar ? 'تعذر فتح اليوم.' : 'Could not open this day.'}{' '}
                              <button className="secondary" onClick={resource.retry}>
                                {ar ? 'إعادة المحاولة' : 'Retry'}
                              </button>
                            </p>
                          ) : resource.data ? (
                            <DayForm
                              key={`${assignment.id}:${date}`}
                              userId={userId}
                              assignment={assignment.id}
                              day={resource.data}
                              today={today}
                              drafts={drafts}
                              refresh={() => {
                                resource.retry()
                                refresh()
                              }}
                            />
                          ) : (
                            <p role="status">{ar ? 'جارٍ فتح اليوم…' : 'Opening day…'}</p>
                          ))}
                      </>
                    )
                  )}
                </Tabs.Panel>
              </Tabs.Root>
            </DirectionProvider>
          )}
        </>
      )}
    </section>
  )
}

function DayForm({
  today,
  userId,
  assignment,
  day,
  drafts,
  refresh,
}: {
  userId: string
  assignment: string
  today: string
  day: HomeworkDay
  drafts: Drafts
  refresh: () => void
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const id = useId()
  const key = `${assignment}:${day.date}`
  const [draft, setDraft] = useState(() => drafts.get(key))
  const [receipt, setReceipt] = useState<{
    from: HomeworkDay
    result: HomeworkDay
  }>()
  const [saving, setSaving] = useState(false)
  const [issue, setIssue] = useState<'missing' | 'retry' | 'changed'>()
  const [shortcut, setShortcut] = useState<Answers>()
  const errorRef = useRef<HTMLParagraphElement>(null)
  const lock = useRef(false)
  const officialDay = receipt?.from === day ? receipt.result : day
  const checkpoint = officialDay.draft
  const base =
    draft?.base ??
    (checkpoint?.form
      ? { ...officialDay, form: checkpoint.form, version: checkpoint.version }
      : officialDay)
  const answers = draft?.answers ?? checkpoint?.answers ?? base.answers
  const familyNote = draft?.familyNote ?? checkpoint?.familyNote ?? base.familyNote
  const tasks = base.form.sections.flatMap((section) => section.items)
  const saved = Object.keys(officialDay.answers).length > 0
  const open = !!draft || !saved
  const prayers = tasks.filter(
    (task) =>
      ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'].includes(task.id) &&
      task.type === 'choice' &&
      task.options.some((option) => option.id === 'mosque'),
  )
  const missing = tasks.filter((task) => answers[task.id] === undefined)
  const prayerGaps = prayers.filter((task) => answers[task.id] === undefined)
  const changed = tasks.filter(
    (task) => answers[task.id] !== undefined && answers[task.id] !== base.answers[task.id],
  )
  const outdated =
    base.revision !== officialDay.revision ||
    base.version !== officialDay.version ||
    base.draft?.revision !== checkpoint?.revision
  const partial =
    !saved && missing.length > 0 && (!!changed.length || !!familyNote.trim() || !!checkpoint)
  const maySubmit = officialDay.editable && !outdated

  function write(updated: Answers, retry?: Submission, note = familyNote) {
    const updatedDraft = { base, answers: updated, familyNote: note, retry }
    drafts.set(key, updatedDraft)
    setDraft(updatedDraft)
  }
  function cancel() {
    drafts.delete(key)
    setDraft(undefined)
    setShortcut(undefined)
    setIssue(undefined)
  }
  function setAnswer(task: HomeworkTask, value: string | number | undefined) {
    const updated = { ...answers }
    if (value === undefined) delete updated[task.id]
    else updated[task.id] = value
    setIssue(undefined)
    setShortcut(undefined)
    write(updated)
  }
  function compare() {
    const compatible = changed.filter((task) => {
      const currentTask = officialDay.form.sections
        .flatMap((section) => section.items)
        .find((item) => item.id === task.id)
      return (
        JSON.stringify(task) === JSON.stringify(currentTask) &&
        (base.draft?.answers[task.id] ?? base.answers[task.id]) ===
          (checkpoint?.answers[task.id] ?? officialDay.answers[task.id])
      )
    })
    const preserved = Object.fromEntries(compatible.map((task) => [task.id, answers[task.id]]))
    const next = {
      base: officialDay,
      answers: {
        ...officialDay.answers,
        ...(checkpoint?.form ? {} : checkpoint?.answers),
        ...preserved,
      },
      familyNote:
        (base.draft?.familyNote ?? base.familyNote) ===
        (checkpoint?.familyNote ?? officialDay.familyNote)
          ? familyNote
          : (checkpoint?.familyNote ?? officialDay.familyNote),
    }
    drafts.set(key, next)
    setDraft(next)
    setIssue(undefined)
  }
  async function save() {
    if (lock.current || !maySubmit) return
    if (!saved && missing.length && !partial) {
      setIssue('missing')
      const field = document.getElementById(`${id}-${missing[0].id}`)
      const section = field?.closest('details')
      if (section) section.open = true
      field?.querySelector<HTMLElement>('button, input')?.focus()
      return
    }
    const request = draft?.retry ?? {
      assignment,
      date: day.date,
      version: base.version,
      expectedRevision: base.revision,
      draftRevision: checkpoint?.revision,
      requestId: crypto.randomUUID(),
      answers: changed.map((task) => ({ key: task.id, answer: answers[task.id] })),
      ...(familyNote.trim() !== base.familyNote ? { familyNote } : {}),
    }
    write(answers, request)
    lock.current = true
    setSaving(true)
    setIssue(undefined)
    try {
      const result = await homeworkRequest(
        homeworkPath(partial ? 'draft' : 'submit'),
        userId,
        daySchema,
        request,
      )
      setReceipt({ from: day, result })
      cancel()
      refresh()
    } catch (error) {
      if (error instanceof HomeworkError && error.status === 409) {
        setIssue('changed')
        refresh()
      } else setIssue('retry')
      requestAnimationFrame(() => errorRef.current?.focus())
    } finally {
      lock.current = false
      setSaving(false)
    }
  }
  const approximation =
    saving && !base.form.hideMarks && (!missing.length || saved)
      ? estimate(base, answers)
      : undefined
  return (
    <div className="homework-form">
      <h2>{base.form.label[language]}</h2>
      {(saved || approximation !== undefined) && (
        <div className="homework-score" role="status">
          {!saving && <strong>{ar ? 'تم الحفظ' : 'Saved'}</strong>}
          <span>
            {ar ? 'درجة اليوم' : 'Today’s grade'}{' '}
            <bdi>{formatGrade(officialDay.grade, language)}</bdi>
          </span>
          {officialDay.points !== null && (
            <span>
              {ar ? 'نقاطك اليوم' : "Today's points"}{' '}
              <bdi>{approximation ?? officialDay.points}</bdi>
            </span>
          )}
          {!saving && officialDay.available > 0 && (
            <span>
              <bdi>
                {Number(officialDay.earned.toFixed(2))} / {officialDay.available}
              </bdi>
            </span>
          )}
        </div>
      )}
      {!officialDay.editable && (
        <p>{ar ? 'انتهى التعديل لهذا اليوم.' : 'Editing has ended for this day.'}</p>
      )}
      {(outdated || issue === 'changed') && (
        <div className="homework-conflict" role="alert">
          <p tabIndex={-1} ref={errorRef}>
            {ar
              ? 'تغير سجل اليوم منذ فتحه. راجع إجاباتك مع النسخة الحالية.'
              : 'This day changed while you were working. Compare your answers with the current form.'}
          </p>
          {outdated && (
            <button className="secondary" onClick={compare}>
              {ar ? 'فتح النسخة الحالية' : 'Use current form'}
            </button>
          )}
        </div>
      )}
      {issue === 'retry' && (
        <p role="alert" tabIndex={-1} ref={errorRef}>
          {ar ? 'تعذر تأكيد الحفظ. أعد المحاولة.' : 'Could not confirm the save. Try again.'}
        </p>
      )}
      {open && maySubmit && prayers.length === 5 && prayerGaps.length > 0 && (
        <button
          className="secondary"
          disabled={saving}
          onClick={() => {
            setShortcut(answers)
            write({
              ...answers,
              ...Object.fromEntries(prayerGaps.map((task) => [task.id, 'mosque'])),
            })
          }}
        >
          {prayerGaps.length === 5
            ? ar
              ? 'الصلوات الخمس في المسجد'
              : 'All five at the mosque'
            : ar
              ? 'تسجيل الصلوات الباقية في المسجد'
              : 'Fill unanswered prayers as at the mosque'}
        </button>
      )}
      {shortcut && open && (
        <button
          className="secondary"
          disabled={saving}
          onClick={() => {
            write(shortcut)
            setShortcut(undefined)
          }}
        >
          {ar ? 'تراجع' : 'Undo'}
        </button>
      )}
      {base.form.sections.map((section) => (
        <details
          key={section.id}
          open={section === base.form.sections[0] || section.items.length <= 3}
          className="homework-section"
        >
          <summary>
            {section.label[language]}{' '}
            <bdi>
              {section.items.filter((task) => answers[task.id] !== undefined).length} /{' '}
              {section.items.length}
            </bdi>
          </summary>
          {section.items.map((task) => (
            <AnswerRow
              key={task.id}
              id={`${id}-${task.id}`}
              task={task}
              value={answers[task.id]}
              editing={open && maySubmit}
              disabled={saving}
              change={(value) => setAnswer(task, value)}
            />
          ))}
        </details>
      ))}
      {open && maySubmit ? (
        <div className="homework-field homework-note">
          <div className="homework-question-heading">
            <label htmlFor={`${id}-note`}>
              {ar ? 'ملاحظات للمعلّم (اختيارية)' : 'Note to the teacher (optional)'}
            </label>
            <TaskGuidance
              task={{
                label: { ar: 'ملاحظات للمعلّم', en: 'Note to the teacher' },
                type: 'choice',
                guidance: base.form.noteGuidance ?? {
                  ar: 'هذه الملاحظة اختيارية ولا تؤثر في الدرجة.',
                  en: 'This optional note does not affect the grade.',
                },
              }}
            />
          </div>
          <textarea
            id={`${id}-note`}
            maxLength={500}
            disabled={saving}
            value={familyNote}
            onChange={(event) => write(answers, undefined, event.currentTarget.value)}
          />
        </div>
      ) : (
        familyNote && (
          <p className="homework-note">
            <strong>{ar ? 'ملاحظة اليوم' : 'Daily note'}</strong>
            <br />
            <span>{familyNote}</span>
          </p>
        )
      )}
      {maySubmit && checkpoint && !draft && day.date === today && (
        <p>
          {ar
            ? 'المسودة خاصة حتى حفظ اليوم. للتذكير الساعة ٩ مساءً بتوقيت دمشق، فعّل الإشعارات من الرسائل.'
            : 'Your draft stays private until you save the day. For a 9 PM Damascus reminder, turn on notifications in Messages.'}
        </p>
      )}
      {maySubmit && (
        <div className="homework-controls">
          {!open ? (
            <button className="primary" onClick={() => write(answers)}>
              {ar ? 'تعديل' : 'Edit'}
            </button>
          ) : (
            <>
              <span aria-live="polite">
                {checkpoint && !draft && (ar ? 'حُفظت المسودة · ' : 'Draft saved · ')}
                {missing.length && !saved
                  ? ar
                    ? `الأسئلة المتبقية ${missing.length}`
                    : `${missing.length} questions left`
                  : ar
                    ? `إجابات اليوم ${tasks.length - missing.length}`
                    : `${tasks.length - missing.length} answers`}
                {issue === 'missing' && (
                  <span className="homework-gap">
                    {' '}
                    · {ar ? 'أكمل الإجابات للحفظ' : 'Complete the answers to save'}
                  </span>
                )}
              </span>
              {(!partial || draft) && (
                <button
                  className="primary homework-save"
                  disabled={
                    saving ||
                    (partial && !changed.length && !familyNote.trim()) ||
                    (saved && !changed.length && familyNote.trim() === base.familyNote)
                  }
                  onClick={() => void save()}
                >
                  {issue === 'retry'
                    ? ar
                      ? 'إعادة المحاولة'
                      : 'Retry'
                    : saving
                      ? ar
                        ? 'جارٍ الحفظ…'
                        : 'Saving…'
                      : partial
                        ? ar
                          ? 'حفظ مسودة'
                          : 'Save draft'
                        : saved
                          ? ar
                            ? 'حفظ التعديلات'
                            : 'Save changes'
                          : ar
                            ? 'حفظ اليوم'
                            : 'Save day'}
                </button>
              )}
              {draft && (
                <button className="secondary" disabled={saving} onClick={cancel}>
                  {ar ? 'إلغاء' : 'Cancel'}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

function AnswerRow({
  id,
  task,
  value,
  editing,
  disabled,
  change,
}: {
  id: string
  task: HomeworkTask
  value?: string | number
  editing: boolean
  disabled: boolean
  change: (value: string | number | undefined) => void
}) {
  const { language } = useLanguage()
  const selected =
    task.type === 'choice' ? task.options.find((item) => item.id === value)?.label[language] : value
  const ar = language === 'ar'
  const label = task.label[language]
  const gesture = useRef<{ id: number; x: number; y: number; moved: boolean } | undefined>(
    undefined,
  )
  const ignoreClick = useRef(false)
  const [hoverIndex, setHoverIndex] = useState<number>()
  if (!editing) {
    return (
      <p className="homework-answer-summary">
        <span className="homework-question-heading">
          {label}
          <TaskGuidance task={task} />
        </span>
        <bdi>
          {task.type === 'rating' && typeof value === 'number'
            ? `${value} / ${task.max}`
            : (selected ?? '—')}
        </bdi>
      </p>
    )
  }
  if (task.type === 'rating') {
    return (
      <div id={id} className="homework-question homework-question-wide">
        <KindnessRating
          task={task}
          value={typeof value === 'number' ? value : undefined}
          disabled={disabled}
          change={change}
        />
      </div>
    )
  }
  if (task.type === 'choice') {
    const segmented =
      task.options.map((option) => option.id).join(' ') === 'mosque alone group qada'
    const active = hoverIndex ?? task.options.findIndex((option) => option.id === value)
    const indexAt = (element: HTMLElement, x: number) => {
      const bounds = element.getBoundingClientRect()
      return Math.max(
        0,
        Math.min(3, Math.floor((4 * (ar ? bounds.right - x : x - bounds.left)) / bounds.width)),
      )
    }
    return (
      <div id={id} className="homework-question">
        <strong className="homework-question-heading">
          {label}
          <TaskGuidance task={task} />
        </strong>
        <RadioGroup
          value={typeof value === 'string' ? value : ''}
          aria-label={label}
          disabled={disabled}
          onValueChange={(next) => {
            if (typeof next === 'string') change(next)
          }}
          className={segmented ? 'homework-prayer' : 'homework-choices'}
          style={
            segmented
              ? ({
                  '--segment-offset': `${Math.max(0, active) * 100 * (ar ? -1 : 1)}%`,
                } as CSSProperties)
              : undefined
          }
          data-selected={active >= 0}
          onPointerDown={(event) => {
            if (!segmented || disabled || !event.isPrimary || event.button !== 0) return
            ignoreClick.current = false
            gesture.current = {
              id: event.pointerId,
              x: event.clientX,
              y: event.clientY,
              moved: false,
            }
          }}
          onPointerMove={(event) => {
            const start = gesture.current
            if (!start || start.id !== event.pointerId) return
            const dx = Math.abs(event.clientX - start.x)
            const dy = Math.abs(event.clientY - start.y)
            if (!start.moved && dy > 6 && dy > dx) {
              gesture.current = undefined
              return
            }
            if (dx < 5 && !start.moved) return
            if (!start.moved) event.currentTarget.setPointerCapture(event.pointerId)
            start.moved = true
            setHoverIndex(indexAt(event.currentTarget, event.clientX))
          }}
          onPointerUp={(event) => {
            const start = gesture.current
            gesture.current = undefined
            if (!start?.moved) return
            ignoreClick.current = true
            const index = indexAt(event.currentTarget, event.clientX)
            setHoverIndex(undefined)
            change(task.options[index].id)
            event.currentTarget
              .querySelectorAll<HTMLElement>('[role=radio]')
              [index]?.focus({ preventScroll: true })
          }}
          onPointerCancel={() => {
            gesture.current = undefined
            setHoverIndex(undefined)
          }}
          onClickCapture={(event) => {
            if (!ignoreClick.current) return
            ignoreClick.current = false
            event.preventDefault()
            event.stopPropagation()
          }}
        >
          {segmented && <span className="homework-prayer-thumb" aria-hidden="true" />}
          {task.options.map((option, index) => (
            <Radio.Root
              key={option.id}
              value={option.id}
              className="homework-choice"
              data-divider={segmented && index > 0 && active !== index && active !== index - 1}
              data-highlight={segmented && active === index}
              title={
                option.id === 'group'
                  ? ar
                    ? 'جماعة خارج المسجد'
                    : 'A congregation outside the mosque'
                  : option.id === 'qada'
                    ? ar
                      ? 'بعد خروج وقت الصلاة، في أي مكان'
                      : 'After the prayer time, regardless of place'
                    : undefined
              }
            >
              {!segmented && (
                <span aria-hidden="true" className="homework-choice-check">
                  ✓
                </span>
              )}
              {segmented && option.id === 'mosque'
                ? ar
                  ? 'المسجد'
                  : 'Mosque'
                : segmented && option.id === 'group'
                  ? ar
                    ? 'جماعة'
                    : 'Group'
                  : option.label[language]}
            </Radio.Root>
          ))}
        </RadioGroup>
      </div>
    )
  }
  return (
    <div className="homework-question" id={id}>
      <div className="homework-quantity">
        <span className="homework-question-heading">
          {label}
          <TaskGuidance task={task} />
        </span>
        <input
          type="text"
          aria-label={label}
          inputMode="numeric"
          value={value ?? ''}
          disabled={disabled}
          autoComplete="off"
          onChange={(event) => {
            const text = pointDigits(event.currentTarget.value)
            if (text === '') change(undefined)
            else if (/^\d{1,3}$/.test(text) && Number(text) <= task.max) change(Number(text))
          }}
        />
        <span>{task.unit[language]}</span>
      </div>
      <div className="homework-controls">
        {[0, 5, 10, 20]
          .filter((value) => value <= task.max)
          .map((count) => (
            <button
              key={count}
              type="button"
              className="secondary"
              disabled={disabled}
              aria-pressed={count === value}
              onClick={() => change(count)}
            >
              {new Intl.NumberFormat(language).format(count)}
            </button>
          ))}
      </div>
    </div>
  )
}
