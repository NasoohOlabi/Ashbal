import { usePageUsage } from './pageUsage'
import { BookOpen, Plus, Save, Search, TriangleAlert } from 'lucide-react'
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
import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@base-ui/react/radio-group'
import { Tabs } from '@base-ui/react/tabs'
import { accountFetch } from './accountRequest'
import { instructorLabels } from './instructorLabels'
import { PageSuggestion } from './PageSuggestion'
import { pointDigits, resolvePointPage, surahChoices } from './pointPages'
import { openChildView, replaceWorkspaceView, setQuery, today, useQueryState } from './queryState'
import { PointsRecords } from './PointsRecords'
import { SurahPicker } from './SurahPicker'
import { WorkspaceBackButton } from './WorkspaceBackButton'
import type { WorkspaceBack } from './WorkspaceNavigation'
import { rankStudents, studentDisplayName } from './studentSearch'
import { createAttendanceSearch } from './workspaceStudentSearch'
import type { AttendanceRecord } from '../shared/effectiveAttendance'
import type { NeonRosterStudent } from '../shared/neon'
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
      teacherId: z.uuid().optional(),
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
  placeholder,
  studentSearchScope,
  studentRank,
}: {
  id: string
  label: string
  people: Person[]
  value: string
  onChoose: (id: string) => void
  inputRef: RefObject<HTMLInputElement | null>
  next: (pointerSelection?: string) => void
  placeholder?: string
  studentSearchScope?: string
  studentRank?: ReturnType<typeof createAttendanceSearch<Person>>
}) {
  const selected = people.find((person) => person.id === value)
  const [text, setText] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [cursor, setCursor] = useState<number | null>(null)
  const activeOption = useRef<HTMLLIElement>(null)
  const query = text ?? ''
  const learning = useStudentSearchLearning(
    studentSearchScope ?? '',
    studentSearchScope && open ? query : '',
  )
  const matches = (
    studentRank ? studentRank(query, learning.preference) : rankStudents(people, query)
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
  const activeId = open ? matches[active]?.id : undefined
  const hasOptions = open && matches.length > 0
  const listRef = useRef<HTMLUListElement>(null)
  useLayoutEffect(() => {
    const list = listRef.current
    const input = inputRef.current
    const viewport = window.visualViewport
    if (!hasOptions || !list || !input || !viewport) return
    const rail = input.closest('.workspace')?.querySelector('.workspace-rail')
    const place = () => {
      const field = input.getBoundingClientRect()
      const header = rail?.getBoundingClientRect()
      const top = Math.max(
        viewport.offsetTop,
        header && header.right > field.left && header.left < field.right ? header.bottom : 0,
      )
      const above = field.top - top - 8
      const below = viewport.offsetTop + viewport.height - field.bottom - 8
      const flip =
        below <
          Math.min(
            list.lastElementChild!.getBoundingClientRect().bottom -
              list.firstElementChild!.getBoundingClientRect().top +
              2,
            240,
          ) && above > below
      list.style.top = flip ? 'auto' : '100%'
      list.style.bottom = flip ? `${input.offsetHeight}px` : 'auto'
      list.style.maxBlockSize = `${Math.max(44, Math.min(240, flip ? above : below))}px`
    }
    place()
    viewport.addEventListener('resize', place)
    viewport.addEventListener('scroll', place)
    window.addEventListener('scroll', place)
    return () => {
      viewport.removeEventListener('resize', place)
      viewport.removeEventListener('scroll', place)
      window.removeEventListener('scroll', place)
    }
  }, [hasOptions, inputRef, matches.length])
  useLayoutEffect(() => {
    if (!activeId) return
    const option = activeOption.current
    const list = option?.parentElement
    if (!option || !list) return
    const bottom = option.offsetTop + option.offsetHeight
    if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop
    else if (bottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = bottom - list.clientHeight
    }
  }, [activeId])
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
        aria-activedescendant={activeId ? `${id}-${activeId}` : undefined}
        autoComplete="off"
        placeholder={placeholder}
        value={selected ? studentDisplayName(selected) : (text ?? '')}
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
      {placeholder && <Search className="points-choice-search" aria-hidden="true" />}
      {open && matches.length > 0 && (
        <ul ref={listRef} id={`${id}-list`} role="listbox">
          {matches.map((person, index) => (
            <li
              id={`${id}-${person.id}`}
              role="option"
              aria-selected={index === active}
              key={person.id}
              ref={index === active ? activeOption : undefined}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                choose(person)
                next(person.id)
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
  attendance,
  roster,
  searchScope,
  userId,
  canWrite,
  course,
  pointsDisabledCourses,
  back,
  teacherId,
  administrator,
}: {
  attendance: AttendanceRecord[]
  roster: NeonRosterStudent[]
  searchScope: string
  userId: string
  canWrite: boolean
  course: string
  pointsDisabledCourses: ReadonlySet<string>
  back?: WorkspaceBack
  teacherId?: string
  administrator?: Person
}) {
  const { language } = useLanguage()
  const tr = (en: string, ar: string) => (language === 'ar' ? ar : en)
  const notify = useWorkspaceToast()
  const { pointsView, pointsAction, studentScope, date: searchDate } = useQueryState()
  const mine = Boolean(teacherId && studentScope !== 'all')
  const [options, setOptions] = useState<Options | null>(null)
  const [student, setStudent] = useState('')
  const [manualTeacher, setManualTeacher] = useState('')
  const [pageTeacher, setPageTeacher] = useState<string | null>(null)
  const [courseCredit, setCourseCredit] = useState<string | null>(null)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState<string | null>('')
  const [entryMode, setEntryMode] = useState<'pages' | 'surah'>('pages')
  const [surahNumber, setSurahNumber] = useState<number | null>(null)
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
  const studentRank = useMemo(() => {
    const byId = new Map(roster.map((student) => [student.studentId, student]))
    const people = (availableStudents ?? []).map((person) => {
      const student = byId.get(person.id)
      return { ...person, firstName: student?.firstName, lastName: student?.lastName }
    })
    return createAttendanceSearch(people, language, attendance, searchDate)
  }, [availableStudents, roster, language, attendance, searchDate])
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
  const focusAfterSave = useRef(false)
  useLayoutEffect(() => {
    if (busy || !focusAfterSave.current) return
    focusAfterSave.current = false
    studentRef.current?.focus()
  })
  const isPages = pointsView === 'pages'
  const usage = usePageUsage(isPages && pointsAction === 'add' && canWrite, userId)
  const isSurah = isPages && entryMode === 'surah'
  const signedInTeacher = isPages
    ? options?.teachers.find((item) => item.id === teacherId)?.id
    : undefined
  const instructors = options?.teachers ?? emptyPeople
  const choices = useMemo(() => {
    if (!isPages) return instructors
    const people = instructors.map(({ id, name }) => ({ id, name, role: 'teacher' as const }))
    const candidates = administrator
      ? [...people, { ...administrator, role: 'administrator' as const }]
      : people
    const labels = instructorLabels(candidates, language === 'ar')
    return candidates.map(({ id, name }) => ({ id, name: labels.get(id) ?? name }))
  }, [administrator, instructors, isPages, language])
  const defaultTeacher = signedInTeacher ?? assignedTeacher(student) ?? administrator?.id
  const chosenTeacher = isPages ? (pageTeacher ?? defaultTeacher) : manualTeacher
  const teacher = choices.find((item) => item.id === chosenTeacher)?.id ?? ''
  const selectedSurah = surahNumber === null ? null : surahChoices[surahNumber - 1]
  const rangeFrom = isSurah ? selectedSurah : resolvePointPage(from)
  const rangeTo = !isSurah && to?.trim() ? resolvePointPage(to) : rangeFrom
  const invalidOrder = !!rangeFrom && !!rangeTo && rangeFrom.firstPage > rangeTo.lastPage
  const invalidFrom = !isSurah && !!from.trim() && !rangeFrom
  const invalidTo = !isSurah && !!to?.trim() && !rangeTo
  const rangeError =
    invalidFrom || invalidTo
      ? tr('Use page 1–604 or an Arabic surah name.', 'أدخل صفحة من ١ إلى ٦٠٤ أو اسم سورة.')
      : invalidOrder
        ? tr('The end page comes before the start.', 'صفحة النهاية تسبق صفحة البداية.')
        : null
  const emptyRangeHint = isSurah
    ? tr('Choose a surah to see its pages.', 'اختر سورة لعرض صفحاتها.')
    : tr('For one page, leave the end blank.', 'لحفظ صفحة واحدة، اترك النهاية فارغة.')
  const rangeIsEmpty = isSurah ? surahNumber === null : !from.trim() && !to?.trim()
  const eligibleEnrollments = options?.enrollments.filter(
    (entry) => entry.studentId === student && !pointsDisabledCourses.has(entry.courseId),
  )
  const enrollmentId = eligibleEnrollments?.find((entry) =>
    isPages || courseCredit === null ? entry.courseId === course : entry.id === courseCredit,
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
    if (error !== 'load') usage.current?.error()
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
    if (!rangeFrom) {
      showError('validation')
      return
    }
    if (!to?.trim()) setTo(null)
    const end = secondRef.current
    if (!end) return
    end.focus()
    requestAnimationFrame(() => {
      // Selecting a blurred field would move the next keystroke back into it.
      if (document.activeElement === end) end.select()
    })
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
      if (item.path === '/api/memorization/record') usage.current?.finish(true)
      setStudent('')
      setPageTeacher(null)
      setManualTeacher('')
      setCourseCredit(null)
      setFrom('')
      setTo('')
      setSurahNumber(null)
      setPoints('')
      setReason('')
      setSabr('')
      setMark('')
      notify({ kind: 'success', message: tr('Saved.', 'تم الحفظ.') })
      focusAfterSave.current = true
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
    if (
      !selectedStudent ||
      !z.iso.date().safeParse(date).success ||
      (pointsView !== 'cst' && !teacher) ||
      (isPages && (!rangeFrom || !rangeTo || invalidOrder)) ||
      (pointsView === 'manual' &&
        (!/^[1-9]\d*$/.test(digits) ||
          !positivePoints.safeParse(Number(digits)).success ||
          !reason.trim())) ||
      (pointsView === 'cst' && !sabr.trim())
    ) {
      showError('validation')
      return
    }
    if (isPages && rangeFrom && rangeTo)
      void send({
        path: '/api/memorization/record',
        body: {
          id,
          studentId: student,
          // Omitting the override lets the server attribute the entry to the signed-in admin.
          ...(teacher === administrator?.id ? {} : { teacherId: teacher }),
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
  function assignedTeacher(studentId: string) {
    const assigned = options?.students.find((item) => item.id === studentId)?.teacherId
    return options?.teachers.find((item) => item.id === assigned)?.id
  }
  const fieldsDisabled = !canWrite || busy || !options || !!pending
  const dateField = (
    <label className={isPages ? 'points-pages-date' : undefined}>
      {tr('Date', 'التاريخ')}
      <input
        ref={dateRef}
        type="date"
        value={date}
        disabled={fieldsDisabled}
        onChange={(event) => setDate(event.target.value)}
        onKeyDown={(event) => advance(event, () => submitRef.current?.focus())}
      />
    </label>
  )
  const creditField = !!eligibleEnrollments?.length && (
    <label>
      {tr('Course credit', 'احتساب الدورة')}
      <select value={enrollmentId ?? ''} onChange={(event) => setCourseCredit(event.target.value)}>
        <option value="">{tr('Without a course', 'بلا دورة')}</option>
        {eligibleEnrollments.map((entry) => (
          <option key={entry.id} value={entry.id}>
            {entry.courseName}
          </option>
        ))}
      </select>
    </label>
  )
  const saveLabel = pending ? tr('Retry save', 'إعادة الحفظ') : tr('Save', 'حفظ')
  const save = (
    <button
      ref={submitRef}
      className="primary icon-button"
      type="submit"
      disabled={!canWrite || busy || !options}
      aria-label={saveLabel}
      title={saveLabel}
    >
      <Save aria-hidden="true" />
    </button>
  )
  const entryModeSwitch = (
    <RadioGroup
      className="points-entry-mode"
      aria-label={tr('Record by', 'التسجيل حسب')}
      name="entryMode"
      form="points-page-entry"
      value={entryMode}
      onValueChange={setEntryMode}
      disabled={fieldsDisabled}
    >
      <Radio.Root value="pages">{tr('Pages', 'صفحات')}</Radio.Root>
      <Radio.Root
        value="surah"
        onClick={(event) => {
          if (event.detail > 0 && selectedStudent && teacher) {
            requestAnimationFrame(() => firstRef.current?.focus())
          }
        }}
      >
        {tr('Surah', 'سورة')}
      </Radio.Root>
    </RadioGroup>
  )
  return (
    <DirectionProvider direction={language === 'ar' ? 'rtl' : 'ltr'}>
      <Tabs.Root
        className="points"
        value={pointsView}
        onValueChange={(value) => {
          const tab = tabs.find((item) => item.value === value)
          if (tab && tab.value !== pointsView)
            replaceWorkspaceView({ pointsView: tab.value, pointsAction: '' }, pointsAction ? 1 : 0)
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
            ) : pointsAction === 'add' && isPages && canWrite ? (
              entryModeSwitch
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
              onChange={(scope) => setQuery({ studentScope: scope })}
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
              <form
                id={isPages ? 'points-page-entry' : undefined}
                className={isPages ? 'panel points-form points-pages' : 'panel points-form'}
                onSubmit={submit}
                onPointerDownCapture={(e) => {
                  if (e.target instanceof Element) usage.current?.tap(e.target)
                }}
                onClickCapture={(e) => {
                  if (
                    e.detail &&
                    e.target instanceof HTMLInputElement &&
                    e.target.id === 'points-to' &&
                    to === null
                  )
                    usage.current?.selectEnd(e.target)
                }}
                onInputCapture={() => usage.current?.input()}
                onKeyDownCapture={(e) => {
                  if (e.target instanceof Element) usage.current?.key(e.target.id, e.key)
                }}
              >
                <fieldset disabled={fieldsDisabled}>
                  <Choice
                    id="points-student"
                    label={tr('Student', 'الطالب')}
                    placeholder={isPages ? tr('Find student', 'ابحث عن طالب') : undefined}
                    people={availableStudents ?? emptyPeople}
                    studentSearchScope={searchScope}
                    studentRank={studentRank}
                    value={selectedStudent?.id ?? ''}
                    onChoose={(id) => {
                      setStudent(id)
                      setCourseCredit(null)
                      if (isPages) {
                        if ((student && student !== id) || !pageTeacher) setPageTeacher(null)
                        return
                      }
                      const assigned = options?.students.find((item) => item.id === id)?.teacherId
                      setManualTeacher(
                        teacherId && !options?.teachers.some((item) => item.id === assigned)
                          ? teacherId
                          : (assigned ?? ''),
                      )
                    }}
                    inputRef={studentRef}
                    next={(pointerSelection) => {
                      const skipTeacher =
                        isPages &&
                        pointerSelection &&
                        (signedInTeacher || assignedTeacher(pointerSelection) || administrator)
                      const nextField = pointsView === 'cst' || skipTeacher ? firstRef : teacherRef
                      nextField.current?.focus()
                    }}
                  />
                  {pointsView !== 'cst' && (
                    <Choice
                      id="points-teacher"
                      label={tr('Teacher', 'المعلم')}
                      placeholder={isPages ? tr('Find teacher', 'ابحث عن معلم') : undefined}
                      people={choices}
                      value={teacher}
                      onChoose={isPages ? setPageTeacher : setManualTeacher}
                      inputRef={teacherRef}
                      next={() => firstRef.current?.focus()}
                    />
                  )}
                  {isSurah ? (
                    <div className="points-surah-entry">
                      <SurahPicker
                        value={surahNumber}
                        onChange={setSurahNumber}
                        inputRef={firstRef}
                        onAdvance={() => dateRef.current?.focus()}
                      />
                    </div>
                  ) : (
                    <>
                      <label className={isPages ? 'points-page-field' : undefined}>
                        {isPages
                          ? tr('From page or surah', 'من صفحة أو سورة')
                          : pointsView === 'manual'
                            ? tr('Points', 'النقاط')
                            : tr('Assessment', 'السبر')}
                        <Input
                          ref={firstRef}
                          id={isPages ? 'points-from' : undefined}
                          value={isPages ? from : pointsView === 'manual' ? points : sabr}
                          placeholder={isPages ? tr('1–604', '١ إلى ٦٠٤') : undefined}
                          aria-invalid={isPages && invalidFrom ? true : undefined}
                          inputMode={pointsView === 'cst' ? 'text' : 'numeric'}
                          maxLength={pointsView === 'cst' ? 1000 : 100}
                          onChange={(event) =>
                            isPages
                              ? setFrom(event.target.value)
                              : pointsView === 'manual'
                                ? setPoints(event.target.value)
                                : setSabr(event.target.value)
                          }
                          onKeyDown={(event) =>
                            advance(event, isPages ? nextFrom : () => secondRef.current?.focus())
                          }
                        />
                      </label>
                      <label className={isPages ? 'points-page-field' : undefined}>
                        {isPages
                          ? tr('To page or surah', 'إلى صفحة أو سورة')
                          : pointsView === 'manual'
                            ? tr('Reason', 'السبب')
                            : tr('Mark (optional)', 'العلامة (اختياري)')}
                        <Input
                          ref={secondRef}
                          id={isPages ? 'points-to' : undefined}
                          value={
                            isPages
                              ? (to ?? (rangeFrom ? String(rangeFrom.lastPage) : ''))
                              : pointsView === 'manual'
                                ? reason
                                : mark
                          }
                          placeholder={isPages ? tr('Optional', 'اختياري') : undefined}
                          inputMode={isPages ? 'numeric' : 'text'}
                          aria-invalid={isPages && (invalidTo || invalidOrder) ? true : undefined}
                          maxLength={isPages ? 100 : 1000}
                          onChange={(event) =>
                            isPages
                              ? setTo(event.target.value)
                              : pointsView === 'manual'
                                ? setReason(event.target.value)
                                : setMark(event.target.value)
                          }
                          onKeyDown={(event) => advance(event, () => dateRef.current?.focus())}
                        />
                      </label>
                    </>
                  )}
                  {!isPages && (
                    <>
                      {dateField}
                      {creditField}
                    </>
                  )}
                </fieldset>
                {isPages ? (
                  <div className="points-pages-footer">
                    <output
                      id="points-range-summary"
                      className="points-page-range"
                      htmlFor={isSurah ? undefined : 'points-from points-to'}
                      aria-atomic="true"
                      data-state={rangeError ? 'invalid' : rangeFrom && rangeTo ? 'valid' : 'empty'}
                    >
                      {rangeError ? (
                        <>
                          <TriangleAlert aria-hidden="true" />
                          <span>{rangeError}</span>
                        </>
                      ) : (
                        <>
                          <BookOpen aria-hidden="true" />
                          {rangeFrom && rangeTo ? (
                            <>
                              <span className="points-range-metric">
                                <span>{tr('Page range', 'نطاق الصفحات')}</span>
                                <strong dir="ltr">
                                  {rangeFrom.firstPage === rangeTo.lastPage
                                    ? rangeFrom.firstPage
                                    : `${rangeFrom.firstPage}–${rangeTo.lastPage}`}
                                </strong>
                              </span>
                              <span className="points-range-metric points-range-count">
                                <span>{tr('Total pages', 'عدد الصفحات')}</span>
                                <strong>{rangeTo.lastPage - rangeFrom.firstPage + 1}</strong>
                              </span>
                            </>
                          ) : (
                            <span className="points-range-guidance">
                              {selectedStudent && rangeIsEmpty && !pending ? (
                                <PageSuggestion
                                  key={selectedStudent.id}
                                  userId={userId}
                                  studentId={selectedStudent.id}
                                  surahMode={isSurah}
                                  onPage={(page) => {
                                    setFrom(String(page))
                                    setTo('')
                                  }}
                                  onSurah={setSurahNumber}
                                  fallback={emptyRangeHint}
                                />
                              ) : (
                                emptyRangeHint
                              )}
                            </span>
                          )}
                        </>
                      )}
                    </output>
                    {dateField}
                    {save}
                  </div>
                ) : (
                  save
                )}
              </form>
            </>
          )}
        </Tabs.Panel>
      </Tabs.Root>
    </DirectionProvider>
  )
}
