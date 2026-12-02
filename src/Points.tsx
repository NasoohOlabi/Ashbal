import { Plus, Save } from 'lucide-react'
import { Button } from '@base-ui/react/button'
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { z } from 'zod'
import { DirectionProvider } from '@base-ui/react/direction-provider'
import { Input } from '@base-ui/react/input'
import { Tabs } from '@base-ui/react/tabs'
import { accountFetch } from './accountRequest'
import { pointDigits, resolvePointPage } from './pointPages'
import { openChildView, setQuery, today, useQueryState } from './queryState'
import { PointsRecords } from './PointsRecords'
import { WorkspaceBackButton } from './WorkspaceBackButton'
import type { WorkspaceBack } from './WorkspaceNavigation'
import { rankStudents, studentDisplayName } from './studentSearch'
import { createStudentSearch } from './rankedStudentSearch'
import { useStudentSearchLearning } from './useStudentSearchLearning'
import { useLanguage } from './useLanguage'
import { useWorkspaceToast } from './useWorkspaceToast'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import { WorkspaceSectionTabList } from './WorkspaceSections'
import { TeacherStudentScope } from './TeacherStudentScope'
import './points.css'

const optionsSchema = z.object({
  students: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      nameQualifier: z.string().nullable().optional(),
      teacherId: z.uuid().nullable(),
    }),
  ),
  teachers: z.array(z.object({ id: z.uuid(), name: z.string() })),
  enrollments: z
    .array(
      z.object({ id: z.uuid(), studentId: z.uuid(), courseId: z.uuid(), courseName: z.string() }),
    )
    .default([]),
})
type Options = z.infer<typeof optionsSchema>
type Person = { id: string; name: string; nameQualifier?: string | null }
const emptyPeople: Person[] = []
const entryId = { id: z.uuid(), studentId: z.uuid() }
const positivePoints = z.number().int().min(1).max(2147483647)
const pageNumber = z.number().int().min(1).max(604)
const formErrors = {
  validation: [
    'Check the required fields and page range.',
    'تحقق من الحقول المطلوبة ونطاق الصفحات.',
  ],
  duplicate: ['The range includes pages already recorded.', 'يتضمن النطاق صفحات مسجلة من قبل.'],
  load: ['Could not load students and teachers.', 'تعذر تحميل الطلاب والمعلمين.'],
  storage: [
    'Could not store the pending request. Nothing was sent.',
    'تعذر حفظ الطلب المعلق. لم يتم إرسال شيء.',
  ],
  offline: ['Connect to the internet to save.', 'اتصل بالإنترنت للحفظ.'],
  rejected: [
    'The request was rejected. Check the values and access.',
    'رُفض الطلب. تحقق من القيم والصلاحية.',
  ],
  save: [
    'The save may have reached the server. Retry the same request.',
    'قد يكون الحفظ وصل إلى الخادم. أعد المحاولة بالطلب نفسه.',
  ],
} satisfies Record<string, [string, string]>
const pendingSchema = z.discriminatedUnion('path', [
  z.object({
    path: z.literal('/api/memorization/record'),
    body: z.strictObject({
      ...entryId,
      teacherId: z.uuid(),
      fromPage: pageNumber,
      toPage: pageNumber,
      memorizedOn: z.iso.date(),
      enrollmentId: z.uuid().nullable(),
    }),
  }),
  z.object({
    path: z.literal('/api/points/manual'),
    body: z.strictObject({
      ...entryId,
      teacherId: z.uuid(),
      date: z.iso.date(),
      points: positivePoints,
      reason: z.string().min(1).max(1000),
      enrollmentId: z.uuid().optional(),
    }),
  }),
  z.object({
    path: z.literal('/api/points/cst'),
    body: z.strictObject({
      ...entryId,
      date: z.iso.date(),
      sabr: z.string().min(1).max(1000),
      mark: z.string().max(1000),
      enrollmentId: z.uuid().optional(),
    }),
  }),
])
type Pending = z.infer<typeof pendingSchema>

function Choice({
  id,
  label,
  people,
  value,
  onChoose,
  inputRef,
  next,
  studentSearchScope,
}: {
  id: string
  label: string
  people: Person[]
  value: string
  onChoose: (id: string) => void
  inputRef: RefObject<HTMLInputElement | null>
  next: () => void
  studentSearchScope?: string
}) {
  const selected = people.find((person) => person.id === value)
  const [text, setText] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [cursor, setCursor] = useState<number | null>(null)
  const searchStudents = useMemo(
    () => (studentSearchScope ? createStudentSearch(people) : undefined),
    [people, studentSearchScope],
  )
  const query = text ?? ''
  const learning = useStudentSearchLearning(
    studentSearchScope ?? '',
    studentSearchScope && open ? query : '',
  )
  const matches = (
    searchStudents
      ? searchStudents(query, { preference: learning.preference })
      : rankStudents(people, query)
  ).slice(0, 30)
  if (selected && text === null && !matches.some((person) => person.id === value))
    matches.unshift(selected)
  useLayoutEffect(() => {
    if (studentSearchScope && open && query.trim()) learning.observe(matches.map(({ id }) => id))
  })
  const active =
    cursor ??
    Math.max(
      0,
      matches.findIndex((person) => person.id === value),
    )
  function choose(person: Person) {
    if (studentSearchScope && query.trim()) learning.select(person.id)
    onChoose(person.id)
    setText(null)
    setCursor(null)
    setOpen(false)
  }
  function key(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setOpen(true)
      setCursor(
        Math.max(0, Math.min(matches.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1))),
      )
    } else if (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey)) {
      const highlighted = open ? matches[active] : undefined
      if (event.key === 'Enter' || highlighted || selected) event.preventDefault()
      if (highlighted) choose(highlighted)
      if (highlighted || selected) next()
    } else if (event.key === 'Escape') setOpen(false)
  }
  return (
    <div className="points-choice">
      <label htmlFor={id}>{label}</label>
      <input
        ref={inputRef}
        id={id}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open && matches.length > 0}
        aria-controls={open && matches.length > 0 ? `${id}-list` : undefined}
        aria-activedescendant={open && matches[active] ? `${id}-${matches[active].id}` : undefined}
        autoComplete="off"
        value={text ?? (selected ? studentDisplayName(selected) : '')}
        onFocus={(event) => {
          setCursor(null)
          setOpen(true)
          event.currentTarget.select()
        }}
        onChange={(event) => {
          setText(event.target.value)
          onChoose('')
          setCursor(0)
          setOpen(true)
        }}
        onKeyDown={key}
        onBlur={() => setOpen(false)}
      />
      {open && matches.length > 0 && (
        <ul id={`${id}-list`} role="listbox">
          {matches.map((person, index) => (
            <li
              id={`${id}-${person.id}`}
              role="option"
              aria-selected={index === active}
              key={person.id}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                choose(person)
                next()
              }}
            >
              {studentDisplayName(person)}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function Points({
  userId,
  canWrite,
  course,
  back,
  teacherId,
}: {
  userId: string
  canWrite: boolean
  course: string
  back?: WorkspaceBack
  teacherId?: string
}) {
  const { language } = useLanguage()
  const tr = (en: string, ar: string) => (language === 'ar' ? ar : en)
  const notify = useWorkspaceToast()
  const { pointsView, pointsAction, studentScope } = useQueryState()
  const mine = Boolean(teacherId && studentScope !== 'all')
  const [options, setOptions] = useState<Options | null>(null)
  const [student, setStudent] = useState('')
  const [teacher, setTeacher] = useState('')
  const [courseCredit, setCourseCredit] = useState<string | null>(null)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [points, setPoints] = useState('')
  const [reason, setReason] = useState('')
  const [sabr, setSabr] = useState('')
  const [mark, setMark] = useState('')
  const [date, setDate] = useState(today)
  const [busy, setBusy] = useState(false)
  const students = options?.students
  const availableStudents = useMemo(
    () => (mine ? students?.filter((item) => item.teacherId === teacherId) : students),
    [mine, students, teacherId],
  )
  const selectedStudent = availableStudents?.find((item) => item.id === student)
  const key = `ashbal-points-pending:${userId}`
  const [pending, setPending] = useState<Pending | null>(() => {
    try {
      const value = sessionStorage.getItem(key)
      return value ? pendingSchema.parse(JSON.parse(value)) : null
    } catch {
      return null
    }
  })
  const studentRef = useRef<HTMLInputElement>(null)
  const teacherRef = useRef<HTMLInputElement>(null)
  const firstRef = useRef<HTMLInputElement>(null)
  const secondRef = useRef<HTMLInputElement>(null)
  const dateRef = useRef<HTMLInputElement>(null)
  const submitRef = useRef<HTMLButtonElement>(null)
  const eligibleEnrollments = options?.enrollments.filter((entry) => entry.studentId === student)
  const enrollmentId = eligibleEnrollments?.find((entry) =>
    courseCredit === null ? entry.courseId === course : entry.id === courseCredit,
  )?.id
  useEffect(() => {
    if (pointsAction !== 'add' || !canWrite) return
    const abort = new AbortController()
    void accountFetch('/api/points/options', userId, undefined, undefined, undefined, abort.signal)
      .then(async (response) => {
        if (!response.ok) throw new Error('Options request failed')
        const result = optionsSchema.parse(await response.json())
        if (!abort.signal.aborted) setOptions(result)
      })
      .catch(() => {
        if (!abort.signal.aborted) {
          notify({
            id: 'points-load-options',
            kind: 'error',
            message: formErrors.load[language === 'ar' ? 1 : 0],
          })
        }
      })
    return () => abort.abort()
  }, [userId, canWrite, pointsAction, notify, language])
  function showError(error: keyof typeof formErrors) {
    notify({
      id: `points-${error}`,
      kind: ['validation', 'offline', 'duplicate'].includes(error) ? 'warning' : 'error',
      message: tr(...formErrors[error]),
    })
  }
  function advance(event: KeyboardEvent<HTMLInputElement>, next: () => void) {
    if (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey)) {
      event.preventDefault()
      next()
    }
  }
  function nextFrom() {
    const range = resolvePointPage(from)
    if (!range) {
      showError('validation')
      return
    }
    setTo(String(range.lastPage))
    secondRef.current?.focus()
    requestAnimationFrame(() => secondRef.current?.select())
  }
  async function send(item: Pending, retry = false) {
    if (busy || !canWrite || !navigator.onLine) {
      showError('offline')
      return
    }
    if (!retry) {
      try {
        sessionStorage.setItem(key, JSON.stringify(item))
        setPending(item)
      } catch {
        showError('storage')
        return
      }
    }
    setBusy(true)
    try {
      const response = await accountFetch(item.path, userId, item.body)
      if (!response.ok) {
        if ([400, 401, 403, 404, 409, 422].includes(response.status)) {
          sessionStorage.removeItem(key)
          setPending(null)
          showError(
            response.status === 409 && item.path === '/api/memorization/record'
              ? 'duplicate'
              : 'rejected',
          )
          return
        }
        throw new Error('Save failed')
      }
      sessionStorage.removeItem(key)
      setPending(null)
      setStudent('')
      setTeacher('')
      setCourseCredit(null)
      setFrom('')
      setTo('')
      setPoints('')
      setReason('')
      setSabr('')
      setMark('')
      notify({ kind: 'success', message: tr('Saved.', 'تم الحفظ.') })
      requestAnimationFrame(() => studentRef.current?.focus())
    } catch {
      showError('save')
    } finally {
      setBusy(false)
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    if (pending) {
      void send(pending, true)
      return
    }
    const id = crypto.randomUUID()
    const digits = pointDigits(points.trim())
    const rangeFrom = resolvePointPage(from),
      rangeTo = to.trim() ? resolvePointPage(to) : rangeFrom
    if (
      !selectedStudent ||
      !z.iso.date().safeParse(date).success ||
      (pointsView !== 'cst' && !teacher) ||
      (pointsView === 'pages' &&
        (!rangeFrom || !rangeTo || rangeFrom.firstPage > rangeTo.lastPage)) ||
      (pointsView === 'manual' &&
        (!/^[1-9]\d*$/.test(digits) ||
          !positivePoints.safeParse(Number(digits)).success ||
          !reason.trim())) ||
      (pointsView === 'cst' && !sabr.trim())
    ) {
      showError('validation')
      return
    }
    if (pointsView === 'pages' && rangeFrom && rangeTo)
      void send({
        path: '/api/memorization/record',
        body: {
          id,
          studentId: student,
          teacherId: teacher,
          fromPage: rangeFrom.firstPage,
          toPage: rangeTo.lastPage,
          memorizedOn: date,
          enrollmentId: enrollmentId ?? null,
        },
      })
    else if (pointsView === 'manual')
      void send({
        path: '/api/points/manual',
        body: {
          id,
          studentId: student,
          teacherId: teacher,
          points: Number(digits),
          reason: reason.trim(),
          date,
          ...(enrollmentId ? { enrollmentId } : {}),
        },
      })
    else if (pointsView === 'cst')
      void send({
        path: '/api/points/cst',
        body: {
          id,
          studentId: student,
          sabr: sabr.trim(),
          mark: mark.trim(),
          date,
          ...(enrollmentId ? { enrollmentId } : {}),
        },
      })
  }
  const tabs = [
    { value: 'pages', en: 'Pages', ar: 'الصفحات' },
    { value: 'manual', en: 'Manual points', ar: 'نقاط يدوية' },
    { value: 'cst', en: 'Awqaf assessment', ar: 'سبر أوقاف' },
  ]
  const addLabel =
    pointsView === 'pages'
      ? tr('Add pages', 'إضافة صفحات')
      : pointsView === 'manual'
        ? tr('Add manual points', 'إضافة نقاط يدوية')
        : tr('Add CST', 'إضافة سبر أوقاف')
  return (
    <DirectionProvider direction={language === 'ar' ? 'rtl' : 'ltr'}>
      <Tabs.Root
        className="points"
        value={pointsView}
        onValueChange={(value) => {
          const tab = tabs.find((item) => item.value === value)
          if (tab && tab.value !== pointsView)
            setQuery({ pointsView: tab.value, pointsAction: '' }, true)
        }}
      >
        <WorkspacePageHeader
          title={pointsAction === 'add' ? addLabel : tr('Points', 'نقاط')}
          parent={back ? <WorkspaceBackButton {...back} /> : undefined}
          actions={
            pointsAction !== 'add' && canWrite ? (
              <Button
                type="button"
                className="primary icon-button"
                aria-label={addLabel}
                title={addLabel}
                onClick={() => openChildView({ pointsAction: 'add' })}
              >
                <Plus aria-hidden="true" />
              </Button>
            ) : undefined
          }
        >
          <WorkspaceSectionTabList label={tr('Points forms', 'نماذج النقاط')}>
            {tabs.map((tab) => (
              <Tabs.Tab key={tab.value} value={tab.value}>
                {tr(tab.en, tab.ar)}
              </Tabs.Tab>
            ))}
          </WorkspaceSectionTabList>
        </WorkspacePageHeader>
        {teacherId && (
          <div className="mb-4">
            <TeacherStudentScope
              value={studentScope}
              onChange={(scope) => setQuery({ studentScope: scope }, true)}
            />
          </div>
        )}
        <Tabs.Panel value={pointsView}>
          {pointsAction !== 'add' ? (
            <PointsRecords
              key={`${pointsView}:${course}:${mine}`}
              kind={pointsView}
              course={course}
              userId={userId}
              ar={language === 'ar'}
              scope={teacherId ? (mine ? 'mine' : 'active') : undefined}
            />
          ) : (
            <>
              {!canWrite && <p>{tr('Read-only access.', 'صلاحية للعرض فقط.')}</p>}
              <form className="panel points-form" onSubmit={submit}>
                <fieldset disabled={!canWrite || busy || !options || !!pending}>
                  <Choice
                    id="points-student"
                    label={tr('Student', 'الطالب')}
                    people={availableStudents ?? emptyPeople}
                    studentSearchScope={JSON.stringify([
                      userId,
                      teacherId ?? 'administrator',
                      'points-student',
                      course,
                    ])}
                    value={selectedStudent?.id ?? ''}
                    onChoose={(id) => {
                      setStudent(id)
                      setCourseCredit(null)
                      const assigned = options?.students.find((item) => item.id === id)?.teacherId
                      setTeacher(
                        teacherId && !options?.teachers.some((item) => item.id === assigned)
                          ? teacherId
                          : (assigned ?? ''),
                      )
                    }}
                    inputRef={studentRef}
                    next={() => (pointsView === 'cst' ? firstRef : teacherRef).current?.focus()}
                  />
                  {pointsView !== 'cst' && (
                    <Choice
                      id="points-teacher"
                      label={tr('Teacher', 'المعلم')}
                      people={options?.teachers ?? emptyPeople}
                      value={teacher}
                      onChoose={setTeacher}
                      inputRef={teacherRef}
                      next={() => firstRef.current?.focus()}
                    />
                  )}
                  <label>
                    {pointsView === 'pages'
                      ? tr('From page or surah', 'من صفحة أو سورة')
                      : pointsView === 'manual'
                        ? tr('Points', 'النقاط')
                        : tr('Assessment', 'السبر')}
                    <Input
                      ref={firstRef}
                      value={
                        pointsView === 'pages' ? from : pointsView === 'manual' ? points : sabr
                      }
                      inputMode={pointsView === 'manual' ? 'numeric' : 'text'}
                      maxLength={pointsView === 'cst' ? 1000 : 100}
                      onChange={(event) =>
                        pointsView === 'pages'
                          ? setFrom(event.target.value)
                          : pointsView === 'manual'
                            ? setPoints(event.target.value)
                            : setSabr(event.target.value)
                      }
                      onKeyDown={(event) =>
                        advance(
                          event,
                          pointsView === 'pages' ? nextFrom : () => secondRef.current?.focus(),
                        )
                      }
                    />
                  </label>
                  <label>
                    {pointsView === 'pages'
                      ? tr('To page or surah', 'إلى صفحة أو سورة')
                      : pointsView === 'manual'
                        ? tr('Reason', 'السبب')
                        : tr('Mark (optional)', 'العلامة (اختياري)')}
                    <Input
                      ref={secondRef}
                      value={pointsView === 'pages' ? to : pointsView === 'manual' ? reason : mark}
                      maxLength={pointsView === 'pages' ? 100 : 1000}
                      onChange={(event) =>
                        pointsView === 'pages'
                          ? setTo(event.target.value)
                          : pointsView === 'manual'
                            ? setReason(event.target.value)
                            : setMark(event.target.value)
                      }
                      onKeyDown={(event) => advance(event, () => dateRef.current?.focus())}
                    />
                  </label>
                  <label>
                    {tr('Date', 'التاريخ')}
                    <input
                      ref={dateRef}
                      type="date"
                      value={date}
                      onChange={(event) => setDate(event.target.value)}
                      onKeyDown={(event) => advance(event, () => submitRef.current?.focus())}
                    />
                  </label>
                  {!!eligibleEnrollments?.length && (
                    <label>
                      {tr('Course credit', 'احتساب الدورة')}
                      <select
                        value={enrollmentId ?? ''}
                        onChange={(event) => setCourseCredit(event.target.value)}
                      >
                        <option value="">{tr('Without a course', 'بلا دورة')}</option>
                        {eligibleEnrollments.map((entry) => (
                          <option key={entry.id} value={entry.id}>
                            {entry.courseName}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </fieldset>
                <button
                  ref={submitRef}
                  className="primary icon-button"
                  type="submit"
                  disabled={!canWrite || busy || !options}
                  aria-label={pending ? tr('Retry save', 'إعادة الحفظ') : tr('Save', 'حفظ')}
                  title={pending ? tr('Retry save', 'إعادة الحفظ') : tr('Save', 'حفظ')}
                >
                  <Save aria-hidden="true" />
                </button>
              </form>
            </>
          )}
        </Tabs.Panel>
      </Tabs.Root>
    </DirectionProvider>
  )
}
