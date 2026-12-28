import { useEffect, useRef, useState } from 'react'
import { Button } from '@base-ui/react/button'
import { ChevronsDown, RotateCw } from 'lucide-react'
import { z } from 'zod'
import { adjacentPageGroups, pageRange } from './pageRanges'
import { accountFetch } from './accountRequest'
import { useWorkspaceToast } from './useWorkspaceToast'
import { studentDisplayName } from './studentSearch'
import { courseNameAr, courseNameEn } from './brand/names'
import { readPointsCache, writePointsCache } from './pointsCache'

import { verseRangeSchema } from './pointsQueue'
import { surahChoices } from './pointPages'
import { subscribeWorkspaceChanges } from './syncStream'
const base = {
  id: z.string(),
  studentId: z.string(),
  studentName: z.string(),
  firstName: z.string().nullable().optional(),
  lastName: z.string().nullable().optional(),
  nameQualifier: z.string().nullable().optional(),
  date: z.iso.date(),
  teacherName: z.string().nullable(),
}
const schemas = {
  pages: z.union([
    z.object({ ...base, pageNumber: z.number() }),
    z.object({ ...base, verses: verseRangeSchema }),
  ]),
  manual: z.object({ ...base, points: z.number(), reason: z.string() }),
  cst: z.object({ ...base, sabr: z.string(), mark: z.string().nullable() }),
  homework: z.object({
    ...base,
    points: z.number(),
    label: z.object({ ar: z.string(), en: z.string() }),
  }),
}
type Kind = keyof typeof schemas
type RecordRow = z.infer<(typeof schemas)[Kind]>
type Scope = 'mine' | 'active' | 'self'
const summarySchema = z.object({
  pages: z.number(),
  assessments: z.number(),
  manual: z.number(),
  homework: z.number().optional(),
})
type RecordPage = {
  summary?: z.infer<typeof summarySchema>
  records: RecordRow[]
  nextBefore: string | null
}

function parsePage(kind: Kind, value: unknown) {
  return z
    .object({
      summary: summarySchema.optional(),
      records: z.array(schemas[kind]),
      nextBefore: z.string().nullable(),
    })
    .parse(value)
}

function cachedPage(kind: Kind, userId: string, path: string): RecordPage | null {
  if (kind === 'homework') return null
  try {
    return parsePage(kind, readPointsCache(userId, path))
  } catch {
    return null
  }
}

function recordsPath(kind: Kind, course: string, scope?: Scope, before?: string) {
  const query = new URLSearchParams({ kind })
  if (course) query.set('course', course)
  if (scope) query.set('scope', scope)
  if (before) query.set('before', before)
  return `/api/points/records?${query}`
}

export function PointsRecords({
  kind,
  course,
  userId,
  ar,
  scope,
  offline,
  refresh,
  pendingIds,
}: {
  kind: Kind
  course: string
  userId: string
  ar: boolean
  scope?: Scope
  offline: boolean
  refresh?: number
  pendingIds?: Set<string>
}) {
  const self = scope === 'self'
  const firstPath = recordsPath(kind, course, scope)
  const [page, setPage] = useState<RecordPage | null>(() => cachedPage(kind, userId, firstPath))
  const [loading, setLoading] = useState(!offline)
  const [failed, setFailed] = useState<'initial' | 'more' | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (offline || (!self && kind !== 'homework')) return
    return subscribeWorkspaceChanges(userId, () => setAttempt((value) => value + 1), {
      skipInitial: true,
    })
  }, [offline, self, kind, userId])
  const request = useRef<AbortController | null>(null)
  // A read can see an accepted operation before its original receipt arrives.
  const records = page?.records.filter((row) => !pendingIds?.has(row.id)) ?? []
  const next = page?.nextBefore
  const tr = (en: string, arabic: string) => (ar ? arabic : en)
  const notify = useWorkspaceToast()
  const failureMessage = tr('Could not load records.', 'تعذر تحميل السجلات.')
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    setFailed(null)
    if (offline) {
      setLoading(false)
      setPage((current) => current ?? cachedPage(kind, userId, firstPath))
      return
    }
    const abort = new AbortController()
    request.current = abort
    setLoading(true)
    void accountFetch(firstPath, userId, undefined, undefined, undefined, abort.signal)
      .then(async (response) => {
        if (!response.ok) throw new Error('Records request failed')
        return parsePage(kind, await response.json())
      })
      .then((result) => {
        if (!abort.signal.aborted) {
          if (kind !== 'homework')
            writePointsCache(userId, firstPath, {
              ...result,
              summary: result.summary && { ...result.summary, homework: undefined },
            })
          setPage(result)
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) {
          setFailed('initial')
          notify({ id: 'points-load-records', kind: 'error', message: failureMessage })
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false)
      })
    return () => {
      abort.abort()
      request.current = null
    }
  }, [kind, firstPath, offline, userId, attempt, refresh, notify, failureMessage])
  const nextPath = next ? recordsPath(kind, course, scope, next) : null
  const cachedNext = offline && nextPath ? cachedPage(kind, userId, nextPath) : null
  const connectionRequired = offline && (!page || (nextPath && !cachedNext))

  function appendPage(result: RecordPage) {
    setPage((current) => ({
      summary: current?.summary,
      records: [...(current?.records ?? []), ...result.records],
      nextBefore: result.nextBefore,
    }))
  }

  async function loadMore() {
    if (!nextPath || loading) return
    if (offline) {
      if (cachedNext) appendPage(cachedNext)
      return
    }
    const signal = request.current?.signal
    if (!signal || signal.aborted) return
    setLoading(true)
    setFailed(null)
    try {
      const response = await accountFetch(nextPath, userId, undefined, undefined, undefined, signal)
      if (!response.ok) throw new Error('Records request failed')
      const result = parsePage(kind, await response.json())
      if (signal.aborted) return
      if (kind !== 'homework') writePointsCache(userId, nextPath, result)
      appendPage(result)
    } catch {
      if (!signal.aborted) {
        setFailed('more')
        notify({ id: 'points-load-records', kind: 'error', message: failureMessage })
      }
    } finally {
      if (!signal.aborted) setLoading(false)
    }
  }
  const groups = adjacentPageGroups(
    records,
    (record) => ('pageNumber' in record ? record.pageNumber : 0),
    (a, b) =>
      'pageNumber' in a &&
      'pageNumber' in b &&
      a.studentId === b.studentId &&
      a.studentName === b.studentName &&
      a.date === b.date &&
      a.teacherName === b.teacherName,
  )
  return (
    <div className="panel points-records" data-self={self}>
      {self && page?.summary && (
        <div className="student-total">
          <div>
            {tr('Total points', 'مجموع النقاط')}{' '}
            <strong>
              <bdi>
                {page.summary.pages * 10 +
                  page.summary.assessments * 300 +
                  page.summary.manual +
                  (offline ? 0 : (page.summary.homework ?? 0))}
              </bdi>
            </strong>
          </div>
          <div>
            {tr('Pages', 'الصفحات')} <bdi dir="ltr">{page.summary.pages} × 10</bdi>
          </div>
          <div>
            {tr('Assessments', 'السبر')} <bdi dir="ltr">{page.summary.assessments} × 300</bdi>
          </div>
          <div>
            {tr('Manual points', 'نقاط يدوية')} <bdi dir="ltr">{page.summary.manual}</bdi>
          </div>
          {!offline && page.summary.homework !== undefined && (
            <div>
              {tr('Homework points', 'نقاط الواجبات')} <bdi>{page.summary.homework}</bdi>
            </div>
          )}
        </div>
      )}
      {!offline && loading && !page && <p role="status">{tr('Loading…', 'جارٍ التحميل…')}</p>}
      {connectionRequired && (
        <p role="status">
          {tr(
            `Connect to the ${courseNameEn} to open this page.`,
            `اتصل ب${courseNameAr} لفتح هذه الصفحة.`,
          )}
        </p>
      )}
      {!offline && failed && (
        <Button
          type="button"
          className="icon-button"
          aria-label={tr('Retry', 'إعادة المحاولة')}
          title={tr('Retry', 'إعادة المحاولة')}
          onClick={() => (failed === 'more' ? void loadMore() : setAttempt((value) => value + 1))}
        >
          <RotateCw aria-hidden="true" />
        </Button>
      )}
      {!loading && !failed && page && page.records.length === 0 && (
        <p>{tr('No records yet.', 'لا توجد سجلات بعد.')}</p>
      )}
      {groups.length > 0 && (
        <table>
          <thead>
            <tr>
              {!self && <th>{tr('Student', 'الطالب')}</th>}
              <th>{tr('Date', 'التاريخ')}</th>
              {kind !== 'cst' && kind !== 'homework' && <th>{tr('Teacher', 'المعلم')}</th>}
              <th>
                {kind === 'pages'
                  ? tr('Page', 'الصفحة')
                  : kind === 'manual' || kind === 'homework'
                    ? tr('Points', 'النقاط')
                    : tr('Assessment', 'السبر')}
              </th>
              {kind !== 'pages' && (
                <th>
                  {kind === 'manual'
                    ? tr('Reason', 'السبب')
                    : kind === 'homework'
                      ? tr('Homework', 'الواجب')
                      : tr('Mark', 'العلامة')}
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {groups.map((group) => {
              const record = group[0]
              const last = group[group.length - 1]
              return (
                <tr key={record.id}>
                  {!self && (
                    <td className="points-record-student" data-label={tr('Student', 'الطالب')}>
                      {studentDisplayName({ ...record, name: record.studentName })}
                    </td>
                  )}
                  <td className="points-record-date" data-label={tr('Date', 'التاريخ')}>
                    {record.date}
                  </td>
                  {kind !== 'cst' && kind !== 'homework' && (
                    <td className="points-record-meta" data-label={tr('Teacher', 'المعلم')}>
                      {record.teacherName ?? '—'}
                    </td>
                  )}
                  {'verses' in record ? (
                    <td className="points-record-value points-verses">
                      <bdi>{surahChoices[record.verses.surah - 1].name}</bdi> ·{' '}
                      {tr('Verses', 'الآيات')}{' '}
                      <bdi dir="ltr">{pageRange(record.verses.from, record.verses.to)}</bdi>
                    </td>
                  ) : 'pageNumber' in record ? (
                    <td
                      className="points-record-value points-page-number"
                      data-label={tr('Page', 'الصفحة')}
                    >
                      <bdi dir="ltr">
                        {pageRange(
                          record.pageNumber,
                          'pageNumber' in last ? last.pageNumber : record.pageNumber,
                        )}
                      </bdi>
                    </td>
                  ) : 'points' in record ? (
                    <>
                      <td className="points-record-value" data-label={tr('Points', 'النقاط')}>
                        {record.points}
                      </td>
                      <td className="points-record-reason" data-label={tr('Reason', 'السبب')}>
                        {'label' in record ? record.label[ar ? 'ar' : 'en'] : record.reason}
                      </td>
                    </>
                  ) : (
                    <>
                      <td
                        className="points-record-meta points-assessment"
                        data-label={tr('Assessment', 'السبر')}
                      >
                        {record.sabr}
                      </td>
                      <td className="points-record-value" data-label={tr('Mark', 'العلامة')}>
                        <span className="points-record-mark">{record.mark ?? '—'}</span>
                      </td>
                    </>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {next && (offline ? cachedNext : !failed) && (
        <Button
          type="button"
          className="icon-button"
          aria-label={tr('Load more', 'تحميل المزيد')}
          title={tr('Load more', 'تحميل المزيد')}
          disabled={loading}
          onClick={() => void loadMore()}
        >
          <ChevronsDown aria-hidden="true" />
        </Button>
      )}
    </div>
  )
}
