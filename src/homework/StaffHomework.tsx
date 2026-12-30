import { type RefObject, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Bell,
  Check,
  ChevronRight,
  ClipboardList,
  Trophy,
} from 'lucide-react'
import { z } from 'zod'
import {
  attendanceToday,
  openChildView,
  queryHref,
  returnToParent,
  setQuery,
  useQueryState,
} from '../queryState'
import { TableToolbar, TableControls } from '../DataTable'
import { FilterPopup } from '../TableFilters'
import { useDataTable } from '../useDataTable'
import { createStudentSearch } from '../rankedStudentSearch'
import { WorkspacePageHeader } from '../WorkspacePageHeader'
import { WorkspaceSectionLinks } from '../WorkspaceSections'
import { useLanguage } from '../useLanguage'
import {
  courseSummarySchema,
  decisionsSchema,
  formatDay,
  formatGrade,
  HomeworkError,
  homeworkPath,
  homeworkDecisions,
  homeworkRequest,
  notificationsSchema,
  reviewsSchema,
  shiftDay,
  useHomework,
  type Answers,
  type HomeworkTask,
  type Notification,
  type Review,
} from './api'
import { estimate } from './estimate'
import { Standings } from './Standings'
import { Programs } from './Programs'
import { TaskGuidance } from './TaskGuidance'
import './homework.css'

const okSchema = z.object({ ok: z.literal(true) })
const groupsSchema = z.object({ groups: z.array(z.object({ id: z.uuid(), name: z.string() })) })
type Operation =
  | 'approve'
  | 'approveSelected'
  | 'removeSelected'
  | 'removeSelectedAndApproveRest'
  | 'removeReport'
  | 'undo'
type Decision = {
  occurrence: string
  reportRevision: string
  revision: string
  requestId: string
  operation: Operation
  items: string[]
}

function command(
  row: Notification,
  operation: Operation,
  items: string[] = [],
  revision = row.revision,
): Decision {
  return {
    occurrence: row.id,
    reportRevision: row.reportRevision,
    revision,
    requestId: crypto.randomUUID(),
    operation,
    items,
  }
}

async function decide(userId: string, input: Decision[]) {
  const response = await homeworkRequest(homeworkPath('decisions'), userId, decisionsSchema, input)
  homeworkDecisions.dispatchEvent(new Event(userId))
  return response
}

function acknowledge(userId: string, row: Notification) {
  return homeworkRequest(homeworkPath('notifications/read'), userId, okSchema, {
    occurrence: row.id,
    reportRevision: row.reportRevision,
  })
}

export function HomeworkBell({ userId, course }: { userId: string; course: string }) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const [filter, setFilter] = useState('all')
  const [pending, setPending] = useState<Decision>()
  const [hidden, setHidden] = useState('')
  const [failed, setFailed] = useState<Decision>()
  const [undoApproval, setUndoApproval] = useState<Decision>()
  const bell = useRef<HTMLDetailsElement>(null)
  const inbox = useHomework(
    homeworkPath('notifications', { filter, course }),
    userId,
    notificationsSchema,
  )
  const count = inbox.data?.unread ?? 0
  const label = ar ? `النشاط، ${count} غير مقروءة` : `Activity, ${count} unread`
  async function approve(input: Decision) {
    if (pending) return
    setPending(input)
    if (filter === 'outstanding' && input.operation === 'approve') setHidden(input.occurrence)
    setFailed(undefined)
    try {
      const { results } = await decide(userId, [input])
      const outcome = results[0]?.outcome
      if (outcome?.status !== 'ok') throw new Error('Review changed')
      setUndoApproval(
        input.operation === 'approve'
          ? {
              ...input,
              operation: 'undo',
              revision: outcome.revision,
              requestId: crypto.randomUUID(),
            }
          : undefined,
      )
      if (input.operation === 'undo') setHidden('')
    } catch {
      setHidden('')
      setFailed(input)
    } finally {
      setPending(undefined)
    }
  }
  if (inbox.error instanceof HomeworkError && inbox.error.status === 404) return null
  return (
    <details className="homework-bell" ref={bell}>
      <summary aria-label={label} title={label}>
        <Bell size={21} aria-hidden="true" />
        {count > 0 && (
          <span className="homework-badge" aria-hidden="true">
            {count > 99 ? '99+' : count}
          </span>
        )}
      </summary>
      <div className="homework-inbox">
        <h2>{ar ? 'النشاط' : 'Activity'}</h2>
        <div className="homework-controls">
          {[
            ['all', 'All', 'الكل'],
            ['unread', 'Unread', 'غير مقروءة'],
            ['outstanding', 'Needs review', 'تحتاج مراجعة'],
          ].map(([value, en, arabic]) => (
            <button
              type="button"
              className="secondary"
              key={value}
              aria-pressed={filter === value}
              onClick={() => {
                setFilter(value)
                setHidden('')
              }}
            >
              {ar ? arabic : en}
            </button>
          ))}
        </div>
        {!!inbox.error && (
          <p role="alert">
            {ar ? 'تعذر تحميل النشاط.' : 'Could not load activity.'}{' '}
            <button type="button" className="secondary" onClick={inbox.retry}>
              {ar ? 'إعادة المحاولة' : 'Retry'}
            </button>
          </p>
        )}
        {failed && (
          <p role="alert">
            {ar ? 'تعذر التأكيد. تحقق من أحدث سجل.' : 'Could not confirm. Check the latest report.'}{' '}
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setFailed(undefined)
                inbox.retry()
              }}
            >
              {ar ? 'تحديث' : 'Refresh'}
            </button>
          </p>
        )}
        {inbox.data?.rows.length === 0 && <p>{ar ? 'لا نشاط هنا.' : 'No activity here.'}</p>}
        {undoApproval && (
          <button
            className="secondary"
            disabled={!!pending}
            onClick={() => void approve(undoApproval)}
          >
            {ar ? 'تراجع' : 'Undo'}
          </button>
        )}
        {inbox.data?.rows
          .filter((row) => row.id !== hidden || !row.outstanding)
          .map((row) => (
            <div className="homework-notification" key={row.id} data-unread={row.unread}>
              <button
                type="button"
                className="homework-text-button"
                onClick={() => {
                  if (bell.current) bell.current.open = false
                  void acknowledge(userId, row)
                    .then(inbox.retry)
                    .catch(() => undefined)
                  openChildView({
                    view: 'homework',
                    homeworkView: 'summary',
                    homeworkOccurrence: row.id,
                    course: row.courseId,
                    homeworkDate: row.date,
                  })
                }}
              >
                <strong>
                  <bdi>{row.student}</bdi>
                </strong>
                <small>
                  <bdi>{row.courseName}</bdi> · {formatDay(row.date, language)} ·{' '}
                  {formatGrade(row.grade, language)}
                </small>
                <small>
                  {row.corrected ? (ar ? 'معدّل' : 'Changed') : ar ? 'جديد' : 'Submitted'} ·{' '}
                  {new Intl.DateTimeFormat(language, {
                    hour: 'numeric',
                    minute: '2-digit',
                    timeZone: 'Asia/Damascus',
                  }).format(new Date(row.reportedAt))}
                </small>
              </button>
              {row.outstanding && (
                <button
                  type="button"
                  className="secondary icon-button"
                  disabled={pending?.occurrence === row.id}
                  aria-label={ar ? `تأكيد ${row.student}` : `Confirm ${row.student}`}
                  title={ar ? 'تأكيد' : 'Confirm'}
                  onClick={() => void approve(command(row, 'approve'))}
                >
                  <Check size={19} aria-hidden="true" />
                </button>
              )}
            </div>
          ))}
        <button
          type="button"
          className="secondary"
          onClick={() => {
            if (bell.current) bell.current.open = false
            openChildView({
              view: 'points',
              pointsView: 'homework',
              pointsAction: '',
              homeworkDate: '',
              homeworkFrom: '',
              homeworkAssignment: '',
              homeworkView: '',
              homeworkOccurrence: '',
              course: course || 'all',
              homeworkGroup: '',
              student: '',
            })
          }}
        >
          {ar ? 'مراجعة الواجبات' : 'Review homework'} <bdi>{inbox.data?.outstanding ?? 0}</bdi>
        </button>
      </div>
    </details>
  )
}

export function StaffHomework({
  assistantHost,
  userId,
  course,
  administrator,
  canWrite,
  offline,
}: {
  assistantHost: RefObject<HTMLElement | null>
  userId: string
  course: string
  administrator: boolean
  canWrite: boolean
  offline: boolean
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const query = useQueryState()
  const view = query.homeworkView === 'day' ? 'summary' : query.homeworkView
  const [creationHost, setCreationHost] = useState<HTMLDivElement | null>(null)
  const title = ar ? 'الواجبات' : 'Homework'
  return (
    <section className="homework">
      <WorkspacePageHeader
        title={title}
        actions={!offline && administrator && view === 'programs' && <div ref={setCreationHost} />}
      />
      {offline ? (
        <p>{ar ? 'اتصل بالإنترنت لفتح الواجبات.' : 'Connect to open homework.'}</p>
      ) : (
        <>
          <WorkspaceSectionLinks
            ar={ar}
            label={ar ? 'أقسام الواجبات' : 'Homework sections'}
            current={view}
            className="course-sections homework-sections"
            sections={(
              [
                ['summary', 'Course summary', 'ملخص الدورة', 'Summary', 'الملخص', BarChart3],
                ...(course
                  ? [
                      [
                        'standings',
                        'Group standings',
                        'ترتيب المجموعة',
                        'Standings',
                        'الترتيب',
                        Trophy,
                      ] as const,
                    ]
                  : []),
                ...(administrator
                  ? [
                      [
                        'programs',
                        'Manage assignments',
                        'إدارة الواجبات',
                        'Manage',
                        'الإدارة',
                        ClipboardList,
                      ] as const,
                    ]
                  : []),
              ] as const
            ).map(([id, en, arabic, shortEn, shortAr, Icon]) => {
              const next = {
                homeworkView: id,
                homeworkOccurrence: '',
                homeworkDate: '',
                homeworkFrom: '',
              }
              return {
                id,
                accessible: ar ? arabic : en,
                label: (
                  <span className="homework-icon-label">
                    <Icon size={17} aria-hidden="true" />
                    <span className="course-sections-full-label">{ar ? arabic : en}</span>
                    <span className="course-sections-short-label">{ar ? shortAr : shortEn}</span>
                  </span>
                ),
                href: queryHref(next),
                navigate: () => setQuery(next),
              }
            })}
          />
          {view === 'programs' && administrator ? (
            <Programs
              creationHost={creationHost}
              assistantHost={assistantHost}
              userId={userId}
              canWrite={canWrite}
              course={course}
            />
          ) : view === 'standings' && course ? (
            <Standings userId={userId} course={course} />
          ) : (
            <HomeworkReports userId={userId} course={course} canWrite={canWrite} summaryView />
          )}
        </>
      )}
    </section>
  )
}

export function HomeworkReports({
  userId,
  course,
  canWrite,
  summaryView = false,
}: {
  userId: string
  course: string
  canWrite: boolean
  summaryView?: boolean
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const query = useQueryState()

  const today = attendanceToday()
  const through = query.homeworkDate || today
  const from = query.homeworkFrom || shiftDay(through, query.homeworkRange === 'month' ? -29 : -6)
  const groupOptions = useHomework(
    `/api/groups?courseId=${encodeURIComponent(course)}`,
    userId,
    groupsSchema,
    !!course,
  )
  const [search, setSearch] = useState('')
  const changed = summaryView ? '' : query.homeworkType
  const sections =
    query.homeworkFilter === 'all' ? (['outstanding', 'reviewed'] as const) : [query.homeworkFilter]

  const filters = {
    course,
    group: query.homeworkGroup,
    student: summaryView ? query.student : '',
    assignment: summaryView ? query.homeworkAssignment : '',
    changed,
    from: summaryView || query.homeworkFrom ? from : '',
    through: summaryView || query.homeworkDate ? through : '',
  }
  const queuePath = homeworkPath('reviews', {
    ...filters,
    filter: summaryView ? 'all' : query.homeworkFilter === 'unread' ? 'unread' : 'outstanding',
  })
  const list = useHomework(queuePath, userId, reviewsSchema, !!query.homeworkOccurrence)
  const summary = useHomework(
    homeworkPath('summary', {
      course,
      group: query.homeworkGroup,
      student: query.student,
      assignment: query.homeworkAssignment,
      from,
      through,
    }),
    userId,
    courseSummarySchema,
    !!course && summaryView,
  )
  const detail = useHomework(
    homeworkPath('reviews', { course, occurrence: query.homeworkOccurrence, filter: 'all' }),
    userId,
    reviewsSchema,
    !!query.homeworkOccurrence,
  )
  const reviews = useReviewTable(list.data?.rows, search, ar)
  const summarySearch = useMemo(() => createStudentSearch(summary.data?.rows ?? []), [summary.data])
  const students = useDataTable(
    'homeworkSummary',
    summarySearch(search),
    [
      { id: 'name', label: ar ? 'الطالب' : 'Student', value: (row) => row.name },
      { id: 'reported', label: ar ? 'أيام مسجلة' : 'Days reported', value: (row) => row.reported },
      { id: 'grade', label: ar ? 'الدرجة' : 'Grade', value: (row) => row.grade },
      { id: 'review', label: ar ? 'تحتاج مراجعة' : 'Needs review', value: (row) => row.review },
    ],
    false,
  )
  const activeFilters = [
    query.homeworkGroup,
    query.homeworkFrom,
    query.homeworkDate,
    changed,
    !summaryView
      ? query.homeworkFilter !== 'all'
      : ['month', 'custom'].includes(query.homeworkRange),
  ].filter(Boolean).length
  const selectedRow = detail.data?.rows[0]
  return (
    <>
      {!query.homeworkOccurrence && (
        <TableToolbar
          className="homework-tools"
          actions={
            <>
              {!summaryView ? (
                <TableControls model={reviews} />
              ) : (
                <TableControls model={students} />
              )}
              <FilterPopup
                ar={ar}
                activeCount={activeFilters}
                reset={() => {
                  setQuery({
                    homeworkGroup: '',
                    homeworkDate: '',
                    homeworkFrom: '',
                    ...(!summaryView
                      ? { homeworkFilter: 'all', homeworkType: '' }
                      : { homeworkRange: '' }),
                  })
                }}
              >
                <div className="homework-filters">
                  {groupOptions.data && (
                    <label className="homework-field">
                      {ar ? 'المجموعة' : 'Group'}
                      <select
                        value={query.homeworkGroup}
                        onChange={(event) => {
                          setQuery({ homeworkGroup: event.currentTarget.value })
                        }}
                      >
                        <option value="">{ar ? 'جميع المجموعات' : 'All groups'}</option>
                        {groupOptions.data.groups.map((group) => (
                          <option key={group.id} value={group.id}>
                            {group.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {!summaryView ? (
                    <>
                      <label className="homework-field">
                        {ar ? 'حالة السجل' : 'Report status'}
                        <select
                          value={query.homeworkFilter}
                          onChange={(event) => {
                            setQuery({ homeworkFilter: event.currentTarget.value })
                          }}
                        >
                          <option value="outstanding">
                            {ar ? 'تحتاج مراجعة' : 'Needs review'}
                          </option>
                          <option value="all">{ar ? 'الكل' : 'All'}</option>
                          <option value="reviewed">{ar ? 'تمت المراجعة' : 'Reviewed'}</option>
                          <option value="unread">{ar ? 'غير مقروءة' : 'Unread'}</option>
                        </select>
                      </label>
                      <label className="homework-field">
                        {ar ? 'نوع السجل' : 'Report type'}
                        <select
                          value={changed}
                          onChange={(event) => {
                            setQuery({ homeworkType: event.currentTarget.value })
                          }}
                        >
                          <option value="">{ar ? 'الكل' : 'All'}</option>
                          <option value="new">{ar ? 'جديد' : 'New'}</option>
                          <option value="changed">{ar ? 'معدّل' : 'Changed'}</option>
                        </select>
                      </label>
                    </>
                  ) : (
                    <label className="homework-field">
                      {ar ? 'الفترة' : 'Date range'}
                      <select
                        value={query.homeworkRange === 'all' ? 'week' : query.homeworkRange}
                        onChange={(event) =>
                          setQuery({
                            homeworkRange: event.currentTarget.value,
                            homeworkFrom: '',
                            homeworkDate: '',
                          })
                        }
                      >
                        <option value="week">{ar ? 'آخر ٧ أيام' : 'Last 7 days'}</option>
                        <option value="month">{ar ? 'آخر ٣٠ يومًا' : 'Last 30 days'}</option>
                        <option value="custom">{ar ? 'فترة مخصصة' : 'Custom dates'}</option>
                      </select>
                    </label>
                  )}
                  {(!summaryView || query.homeworkRange === 'custom') && (
                    <>
                      <label className="homework-field">
                        {ar ? 'من' : 'From'}
                        <input
                          type="date"
                          value={query.homeworkFrom}
                          onChange={(event) => {
                            setQuery({ homeworkFrom: event.currentTarget.value })
                          }}
                        />
                      </label>
                      <label className="homework-field">
                        {ar ? 'إلى' : 'Through'}
                        <input
                          type="date"
                          value={query.homeworkDate}
                          onChange={(event) => {
                            setQuery({ homeworkDate: event.currentTarget.value })
                          }}
                        />
                      </label>
                    </>
                  )}
                </div>
              </FilterPopup>
            </>
          }
        >
          <label className="homework-field">
            <input
              type="search"
              aria-label={ar ? 'بحث عن طالب' : 'Find a student'}
              placeholder={ar ? 'بحث عن طالب' : 'Find a student'}
              value={search}
              onChange={(event) => setSearch(event.currentTarget.value)}
            />
          </label>
        </TableToolbar>
      )}
      {query.homeworkOccurrence && (
        <section
          className="panel homework-detail"
          aria-label={ar ? 'تفاصيل الواجب' : 'Report details'}
        >
          <ReviewHeader row={selectedRow} />
          {selectedRow ? (
            <ReviewDetail
              key={selectedRow.id}
              row={selectedRow}
              canWrite={canWrite}
              userId={userId}
              refresh={() => {
                list.retry()
                detail.retry()
              }}
              next={() => {
                const next = reviews.rows.find(
                  (item) => item.outstanding && item.id !== selectedRow.id,
                )
                setQuery({ homeworkOccurrence: next?.id ?? '' })
              }}
            />
          ) : detail.error || detail.data ? (
            <p role="alert">
              {ar ? 'السجل غير متاح.' : 'This report is unavailable.'}{' '}
              <button type="button" className="secondary" onClick={detail.retry}>
                {ar ? 'تحديث' : 'Refresh report'}
              </button>
            </p>
          ) : (
            <p role="status">{ar ? 'جارٍ فتح السجل…' : 'Opening report…'}</p>
          )}
        </section>
      )}
      {!query.homeworkOccurrence &&
        (summaryView ? (
          summary.error ? (
            <p role="alert">
              {ar ? 'تعذر تحميل الملخص.' : 'Could not load the course summary.'}{' '}
              <button className="secondary" onClick={summary.retry}>
                {ar ? 'إعادة المحاولة' : 'Retry'}
              </button>
            </p>
          ) : (
            summary.data && (
              <CourseSummary
                data={summary.data}
                rows={students.rows}
                open={(occurrence) => openChildView({ homeworkOccurrence: occurrence })}
              />
            )
          )
        ) : (
          sections.map((filter) => {
            const path = homeworkPath('reviews', { ...filters, filter })
            return (
              <ReviewSection
                key={path}
                path={path}
                filter={filter}
                search={search}
                userId={userId}
                canWrite={canWrite}
                showCourse={!course}
              />
            )
          })
        ))}
    </>
  )
}

function useReviewTable(data: Review[] | undefined, search: string, ar: boolean) {
  const rows = useMemo(() => (data ?? []).map((row) => ({ ...row, name: row.student })), [data])
  const searchRows = useMemo(() => createStudentSearch(rows), [rows])
  return useDataTable(
    'homeworkReviews',
    searchRows(search),
    [
      { id: 'name', label: ar ? 'الطالب' : 'Student', value: (row) => row.student },
      { id: 'date', label: ar ? 'التاريخ' : 'Date', value: (row) => row.date },
      {
        id: 'grade',
        label: ar ? 'الدرجة' : 'Grade',
        value: (row) => (row.outstanding ? row.grade : row.officialGrade),
      },
    ],
    false,
  )
}
function ReviewSection({
  path,
  filter,
  search,
  userId,
  canWrite,
  showCourse,
}: {
  path: string
  filter: 'unread' | 'outstanding' | 'reviewed'
  search: string
  userId: string
  canWrite: boolean
  showCourse: boolean
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const [before, setBefore] = useState('')
  const list = useHomework(before ? path + '&before=' + before : path, userId, reviewsSchema)
  const visible = useReviewTable(list.data?.rows, search, ar).rows
  const pending = filter === 'outstanding'
  const heading =
    filter === 'unread'
      ? ar
        ? 'غير مقروءة'
        : 'Unread'
      : pending
        ? ar
          ? 'بانتظار المراجعة'
          : 'Awaiting review'
        : ar
          ? 'تمت المراجعة'
          : 'Reviewed'
  return (
    <section className="panel homework-review-section" aria-label={heading}>
      <h2>
        {heading}{' '}
        {list.data && (
          <bdi>
            ({visible.length}
            {list.data.next && !search ? '+' : ''})
          </bdi>
        )}
      </h2>
      {list.error ? (
        <p role="alert">
          {ar ? 'تعذر تحميل السجلات.' : 'Could not load reports.'}{' '}
          <button className="secondary" onClick={list.retry}>
            {ar ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </p>
      ) : list.data ? (
        <ReviewList
          key={before + ':' + search}
          rows={visible}
          userId={userId}
          canWrite={canWrite}
          showCourse={showCourse}
          empty={
            search || before || filter === 'unread'
              ? ar
                ? 'لا سجلات في هذا العرض.'
                : 'No reports in this view.'
              : pending
                ? ar
                  ? 'لا توجد واجبات بانتظار المراجعة.'
                  : 'No homework awaiting review.'
                : ar
                  ? 'لم تتم مراجعة أي واجب بعد.'
                  : 'No homework reviewed yet.'
          }
          refresh={list.retry}
        />
      ) : (
        <p role="status">{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>
      )}
      {list.data?.next && (
        <button className="secondary" onClick={() => setBefore(list.data?.next ?? '')}>
          {ar ? 'سجلات أقدم' : 'Older reports'}
        </button>
      )}
      {before && (
        <button className="secondary" onClick={() => setBefore('')}>
          {ar ? 'أحدث السجلات' : 'Latest reports'}
        </button>
      )}
    </section>
  )
}
function ReviewList({
  empty,
  showCourse,
  rows,
  userId,
  canWrite,
  refresh,
}: {
  empty: string
  showCourse: boolean
  rows: Review[]
  userId: string
  canWrite: boolean
  refresh: () => void
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const [selected, setSelected] = useState<string[]>([])
  const [failed, setFailed] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [undo, setUndo] = useState<Decision[]>([])
  const [uncertain, setUncertain] = useState<Decision[]>([])
  const choices = rows.filter((row) => row.outstanding)
  const checked = choices.filter((row) => selected.includes(row.id))
  async function send(inputs: Decision[], recordUndo = true) {
    if (busy) return
    setBusy(true)
    setUncertain([])
    try {
      const { results } = await decide(userId, inputs)
      const conflicts = results
        .filter((result) => result.outcome.status !== 'ok')
        .map((result) => result.occurrence)
      setFailed(conflicts)
      setSelected(conflicts)
      if (recordUndo)
        setUndo(
          results.flatMap((result) => {
            const row = rows.find((row) => row.id === result.occurrence)
            return row && result.outcome.status === 'ok'
              ? [command(row, 'undo', [], result.outcome.revision)]
              : []
          }),
        )
      else setUndo([])
    } catch {
      setUncertain(inputs)
      setFailed(inputs.map((item) => item.occurrence))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="homework-report-list">
      {!rows.length && <p>{empty}</p>}
      {canWrite && choices.length > 1 && (
        <label className="homework-select-all">
          <input
            type="checkbox"
            checked={checked.length === choices.length}
            disabled={busy}
            onChange={(event) =>
              setSelected(event.currentTarget.checked ? choices.map((row) => row.id) : [])
            }
          />
          {ar ? 'تحديد السجلات الظاهرة' : 'Select visible reports'}
        </label>
      )}
      {rows.map((row) => (
        <article className="homework-report-row" key={row.id}>
          {canWrite && choices.length > 1 && row.outstanding && (
            <label className="homework-check">
              <input
                type="checkbox"
                aria-label={(ar ? 'تحديد ' : 'Select ') + row.student}
                checked={selected.includes(row.id)}
                disabled={busy}
                onChange={(event) =>
                  setSelected(
                    event.currentTarget.checked
                      ? [...selected, row.id]
                      : selected.filter((id) => id !== row.id),
                  )
                }
              />
            </label>
          )}
          <button
            className="homework-text-button"
            type="button"
            onClick={() => {
              void acknowledge(userId, row).catch(() => undefined)
              openChildView({ homeworkOccurrence: row.id })
            }}
          >
            <strong>
              <bdi>{row.student}</bdi>
            </strong>
            <small>
              {showCourse && (
                <>
                  <bdi>{row.courseName}</bdi> ·{' '}
                </>
              )}
              {row.label[language]} · {formatDay(row.date, language)}
            </small>
            <small>
              <bdi>{formatGrade(row.outstanding ? row.grade : row.officialGrade, language)}</bdi>
              {!row.outstanding && row.officialPoints != null && (
                <>
                  {' '}
                  · <bdi>{row.officialPoints}</bdi> {ar ? 'نقطة' : 'points'}
                </>
              )}
              {row.corrected && (ar ? ' · معدّل' : ' · Corrected')}
            </small>{' '}
          </button>
          {canWrite && row.outstanding && (
            <button
              className="secondary icon-button"
              disabled={busy}
              aria-label={ar ? `تأكيد ${row.student}` : `Confirm ${row.student}`}
              title={ar ? 'تأكيد' : 'Confirm'}
              onClick={() => void send([command(row, 'approve')])}
            >
              <Check size={19} aria-hidden="true" />
            </button>
          )}
          {failed.includes(row.id) && (
            <small role="alert">{ar ? 'تحقق من أحدث سجل' : 'Check the latest report'}</small>
          )}
        </article>
      ))}
      {(checked.length > 0 || failed.length > 0 || undo.length > 0) && (
        <div className="homework-controls homework-bulk">
          {checked.length > 0 && (
            <button
              className="primary"
              disabled={busy}
              onClick={() => void send(checked.map((row) => command(row, 'approve')))}
            >
              {ar ? 'تأكيد المحدد' : 'Confirm selected'} ({checked.length})
            </button>
          )}
          {failed.length > 0 && (
            <button
              className="secondary"
              disabled={busy}
              onClick={() => {
                if (uncertain.length) void send(uncertain)
                else refresh()
              }}
            >
              {ar ? 'إعادة المحاولة' : 'Retry'}
            </button>
          )}
          {undo.length > 0 && (
            <button className="secondary" disabled={busy} onClick={() => void send(undo, false)}>
              {ar ? 'تراجع' : 'Undo'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function CourseSummary({
  data,
  rows,
  open,
}: {
  data: z.infer<typeof courseSummarySchema>
  rows: z.infer<typeof courseSummarySchema>['rows']
  open: (occurrence: string) => void
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const states = {
    missing: ar ? 'بلا سجل' : 'No report',
    unscheduled: ar ? 'بلا واجب' : 'Not scheduled',
    future: ar ? 'قادم' : 'Future',
    excused: ar ? 'بعذر' : 'Excused',
    outstanding: ar ? 'تحتاج مراجعة' : 'Needs review',
    approved: ar ? 'مؤكّد' : 'Confirmed',
    revised: ar ? 'عُدّل' : 'Revised',
  }
  return (
    <div className="homework-course-summary">
      {data.assignments.length > 0 && (
        <label className="homework-field">
          {ar ? 'الواجب' : 'Assignment'}
          <select
            value={data.assignment ?? ''}
            onChange={(event) => setQuery({ homeworkAssignment: event.currentTarget.value })}
          >
            {data.assignments.map((item) => (
              <option value={item.id} key={item.id}>
                {item.label[language]}
              </option>
            ))}
          </select>
        </label>
      )}
      {rows.length === 0 && (
        <p>{ar ? 'لا واجبات أو سجلات في هذه الفترة.' : 'No homework or reports in this period.'}</p>
      )}
      {data.truncated && (
        <p>
          {ar
            ? 'اختر مجموعة أو طالبًا لتضييق القائمة.'
            : 'Choose a group or student to narrow the list.'}
        </p>
      )}
      {rows.map((row) => (
        <details className="homework-course-student" key={row.studentId}>
          <summary>
            <strong>
              <bdi>{row.name}</bdi>
            </strong>
            <span>
              <bdi>
                {row.reported} / {row.scheduled}
              </bdi>{' '}
              {ar ? 'أيام مسجلة' : 'days reported'}
            </span>
            <span>
              {formatGrade(row.grade, language)} · {ar ? 'رسمي' : 'Official'}{' '}
              {formatGrade(row.officialGrade, language)}
            </span>
            {row.points !== null && (
              <span>
                <bdi>
                  {row.officialPoints} / {row.points}
                </bdi>{' '}
                {ar ? 'رسمي / مسجل' : 'official / reported points'}
              </span>
            )}
            {row.review > 0 && (
              <span>
                {row.review} {ar ? 'للمراجعة' : 'to review'}
              </span>
            )}
          </summary>
          <div className="homework-course-days" data-week={row.days.length <= 7}>
            {row.days.map((item) =>
              item.occurrence ? (
                <button
                  className="secondary"
                  key={item.date}
                  onClick={() => open(item.occurrence ?? '')}
                >
                  <bdi>{formatDay(item.date, language)}</bdi>
                  <small>{states[item.state]}</small>
                </button>
              ) : (
                <span key={item.date}>
                  <bdi>{formatDay(item.date, language)}</bdi>
                  <small>{states[item.state]}</small>
                </span>
              ),
            )}
          </div>
        </details>
      ))}
    </div>
  )
}

function ReviewHeader({ row }: { row?: Review }) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const back = ar ? 'العودة إلى السجلات' : 'Back to reports'
  const status = !row?.outstanding ? 'reviewed' : row.corrected ? 'updated' : 'awaiting'
  const labels = {
    reviewed: ar ? 'تمت المراجعة' : 'Reviewed',
    updated: ar ? 'معدّل للمراجعة' : 'Updated',
    awaiting: ar ? 'بانتظار المراجعة' : 'Awaiting review',
  }
  return (
    <header className="homework-detail-header">
      <button
        type="button"
        className="icon-button homework-detail-back"
        aria-label={back}
        title={back}
        onClick={() => returnToParent({ homeworkOccurrence: '' })}
      >
        <ArrowLeft className="icon-directional" size={20} aria-hidden="true" />
      </button>
      {row && (
        <>
          <div>
            <h2>
              <bdi>{row.student}</bdi>
            </h2>
            <p>
              {row.label[language]} · {formatDay(row.date, language)}
            </p>
          </div>
          <span className="homework-status homework-detail-status" data-status={status}>
            {labels[status]}
          </span>
        </>
      )}
    </header>
  )
}

function ReviewItem({
  task,
  row,
  hasPriorOfficial,
  selected,
  pending,
  onToggle,
}: {
  task: HomeworkTask
  row: Review
  hasPriorOfficial: boolean
  selected: boolean
  pending: boolean
  onToggle?: () => void
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const value = row.answers[task.id]
  const prior = row.officialAnswers[task.id]
  const changed = prior !== undefined && value !== prior
  const added = hasPriorOfficial && prior === undefined && value !== undefined
  const option = task.type === 'choice' ? task.options.find((item) => item.id === value) : undefined
  const marks =
    task.type === 'count' && typeof value === 'number'
      ? Number((((task.maxMarks ?? 0) * Math.min(value, task.target)) / task.target).toFixed(2))
      : task.type === 'rating' && typeof value === 'number'
        ? Number(((task.maxMarks ?? 0) * (value / task.max)).toFixed(2))
        : option?.marks
  const content = (
    <span className="homework-item-content">
      <span className="homework-item-question">
        <span>{task.label[language]}</span>
        {(changed || added) && (
          <small className="homework-status">
            {changed ? (ar ? 'معدّلة' : 'Changed') : ar ? 'جديدة' : 'New'}
          </small>
        )}
      </span>
      <span className="homework-item-outcome">
        <bdi className="homework-item-answer">
          {task.type === 'rating' && typeof value === 'number'
            ? `${value} / ${task.max}`
            : (option?.label[language] ?? value ?? '—')}
        </bdi>
        {marks != null && (
          <small className="homework-item-marks">
            <bdi>{marks}</bdi> {ar ? 'علامة' : marks === 1 ? 'mark' : 'marks'}
          </small>
        )}
      </span>
    </span>
  )
  return (
    <li className="homework-item-row" data-selected={selected}>
      {onToggle && value !== undefined ? (
        <label className="homework-item-main">
          <input type="checkbox" disabled={pending} checked={selected} onChange={onToggle} />
          {content}
        </label>
      ) : (
        <div className="homework-item-main">{content}</div>
      )}
      <TaskGuidance task={task} />
    </li>
  )
}

function ReviewDetail({
  row,
  userId,
  canWrite,
  refresh,
  next,
}: {
  row: Review
  userId: string
  canWrite: boolean
  refresh: () => void
  next: () => void
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const [items, setItems] = useState<string[]>([])
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState<Decision>()
  const [undo, setUndo] = useState<Decision>()
  const proposed: Answers = Object.fromEntries(
    Object.entries(row.answers).filter(([key]) => !items.includes(key)),
  )
  const projected = estimate({ form: row.rubric }, proposed)
  const sections = row.rubric.sections.filter((section) => section.items.length > 0)
  const hasPriorOfficial = Object.keys(row.officialAnswers).length > 0
  const dayActions = items.length === 0 && (row.outstanding || Object.keys(row.answers).length > 0)
  function toggle(id: string) {
    setItems((current) =>
      current.includes(id) ? current.filter((key) => key !== id) : [...current, id],
    )
  }
  async function send(input: Decision) {
    if (pending) return
    setPending(true)
    setFailed(undefined)
    try {
      const { results } = await decide(userId, [input])
      const result = results[0]?.outcome
      if (result?.status !== 'ok') {
        setFailed(input)
        return
      }
      setItems([])
      setUndo(input.operation === 'undo' ? undefined : command(row, 'undo', [], result.revision))
    } catch {
      setFailed(input)
    } finally {
      setPending(false)
    }
  }
  return (
    <>
      <dl className="homework-detail-score">
        <div>
          <dt>{ar ? 'المسجلة' : 'Reported'}</dt>
          <dd>
            <bdi>{formatGrade(row.grade, language)}</bdi>
          </dd>
        </div>
        <div>
          <dt>{ar ? 'الرسمية' : 'Official'}</dt>
          <dd>
            <bdi>{formatGrade(row.officialGrade, language)}</bdi>
          </dd>
        </div>
        {row.points !== null && (
          <div>
            <dt>{ar ? 'النقاط' : 'Points'}</dt>
            <dd>
              <bdi>{row.officialPoints ?? '—'}</bdi>
              {row.officialPoints !== projected && (
                <>
                  <ArrowRight className="icon-directional" size={14} aria-hidden="true" />
                  <strong data-projected={items.length > 0 ? 'true' : undefined}>
                    <span className="sr-only">{ar ? 'المتوقعة' : 'Projected'}</span>
                    <bdi>{projected}</bdi>
                  </strong>
                </>
              )}
            </dd>
          </div>
        )}
      </dl>
      <div className="homework-detail-sections">
        {sections.map((section) => (
          <section key={section.id}>
            {(sections.length > 1 || section.label[language] !== row.rubric.label[language]) && (
              <h3>{section.label[language]}</h3>
            )}
            <ul className="homework-items">
              {section.items.map((task) => (
                <ReviewItem
                  key={task.id}
                  task={task}
                  row={row}
                  hasPriorOfficial={hasPriorOfficial}
                  selected={items.includes(task.id)}
                  pending={pending}
                  onToggle={canWrite ? () => toggle(task.id) : undefined}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>
      {row.familyNote && (
        <div className="homework-detail-note">
          <h3>{ar ? 'ملاحظة اليوم' : 'Daily note'}</h3>
          <p>{row.familyNote}</p>
        </div>
      )}
      {canWrite && items.length > 0 && (
        <div className="homework-detail-selection">
          <div className="homework-controls">
            <span role="status">
              {ar ? `محدد ${items.length}` : `${items.length} selected`}
              {row.points !== null && (
                <>
                  {' '}
                  · {ar ? 'النقاط المتوقعة' : 'Projected points'} <bdi>{projected}</bdi>
                </>
              )}
            </span>
            <button
              type="button"
              className="secondary"
              disabled={pending}
              onClick={() => setItems([])}
            >
              {ar ? 'إلغاء التحديد' : 'Clear'}
            </button>
          </div>
          <div className="homework-controls">
            <button
              type="button"
              className="primary"
              disabled={pending}
              onClick={() => void send(command(row, 'removeSelectedAndApproveRest', items))}
            >
              {ar ? 'إزالة المحدد وتأكيد الباقي' : 'Remove selected and confirm the rest'}
            </button>
            <button
              type="button"
              className="secondary homework-detail-danger"
              disabled={pending}
              onClick={() => void send(command(row, 'removeSelected', items))}
            >
              {ar ? 'إزالة المحدد' : 'Remove selected'}
            </button>
            {items.every((key) => row.pending.includes(key)) && (
              <button
                type="button"
                className="secondary"
                disabled={pending}
                onClick={() => void send(command(row, 'approveSelected', items))}
              >
                {ar ? 'تأكيد المحدد' : 'Confirm selected'}
              </button>
            )}
          </div>
        </div>
      )}
      {canWrite && (dayActions || undo) && (
        <div className="homework-controls">
          {dayActions && row.outstanding && (
            <button
              type="button"
              className="primary homework-detail-confirm"
              disabled={pending}
              onClick={() => void send(command(row, 'approve'))}
            >
              <Check size={18} aria-hidden="true" />
              <span>{ar ? 'تأكيد اليوم' : 'Confirm day'}</span>
            </button>
          )}
          {dayActions && Object.keys(row.answers).length > 0 && (
            <button
              type="button"
              className="secondary homework-detail-danger"
              disabled={pending}
              onClick={() => void send(command(row, 'removeReport'))}
            >
              {ar ? 'إزالة اليوم' : 'Remove day'}
            </button>
          )}
          {undo && (
            <button
              type="button"
              className="secondary"
              disabled={pending}
              onClick={() => void send(undo)}
            >
              {ar ? 'تراجع' : 'Undo'}
            </button>
          )}
        </div>
      )}
      {failed && (
        <p role="alert">
          {ar ? 'تعذر حفظ القرار.' : 'Could not save this decision.'}
          <button
            type="button"
            className="secondary"
            onClick={() => {
              refresh()
              void send(failed)
            }}
          >
            {ar ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </p>
      )}
      <footer className="homework-detail-footer">
        <button type="button" className="secondary homework-detail-next" onClick={next}>
          <span>{ar ? 'السجل التالي للمراجعة' : 'Next unreviewed'}</span>
          <ChevronRight className="icon-directional" size={18} aria-hidden="true" />
        </button>
      </footer>
    </>
  )
}
