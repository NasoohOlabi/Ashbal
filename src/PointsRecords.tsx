import { useEffect, useState } from 'react'
import { Button } from '@base-ui/react/button'
import { ChevronsDown, RotateCw } from 'lucide-react'
import { z } from 'zod'
import { adjacentPageGroups, pageRange } from './pageRanges'
import { accountFetch } from './accountRequest'
import { useWorkspaceToast } from './useWorkspaceToast'
import { withNameQualifier } from './studentSearch'

const base = {
  id: z.string(),
  studentId: z.string(),
  studentName: z.string(),
  nameQualifier: z.string().nullable().optional(),
  date: z.iso.date(),
  teacherName: z.string().nullable(),
}
const schemas = {
  pages: z.object({ ...base, pageNumber: z.number() }),
  manual: z.object({ ...base, points: z.number(), reason: z.string() }),
  cst: z.object({ ...base, sabr: z.string(), mark: z.string().nullable() }),
}
type Kind = keyof typeof schemas
type RecordRow = z.infer<(typeof schemas)[Kind]>
type Scope = 'mine' | 'active'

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
}: {
  kind: Kind
  course: string
  userId: string
  ar: boolean
  scope?: Scope
}) {
  const [records, setRecords] = useState<RecordRow[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const tr = (en: string, arabic: string) => (ar ? arabic : en)
  const notify = useWorkspaceToast()
  const failureMessage = tr('Could not load records.', 'تعذر تحميل السجلات.')
  useEffect(() => {
    const abort = new AbortController()
    // Reset the request state when retrying or changing the list.
    // oxlint-disable-next-line react/set-state-in-effect
    setLoading(true)
    setFailed(false)
    const schema = z.object({ records: z.array(schemas[kind]), nextBefore: z.string().nullable() })
    void accountFetch(
      recordsPath(kind, course, scope),
      userId,
      undefined,
      undefined,
      undefined,
      abort.signal,
    )
      .then(async (response) => {
        if (!response.ok) throw new Error('Records request failed')
        return schema.parse(await response.json())
      })
      .then((result) => {
        if (!abort.signal.aborted) {
          setRecords(result.records)
          setNext(result.nextBefore)
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) {
          setFailed(true)
          notify({ id: 'points-load-records', kind: 'error', message: failureMessage })
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false)
      })
    return () => abort.abort()
  }, [kind, course, scope, userId, attempt, notify, failureMessage])
  async function loadMore() {
    if (!next || loading) return
    setLoading(true)
    setFailed(false)
    try {
      const schema = z.object({
        records: z.array(schemas[kind]),
        nextBefore: z.string().nullable(),
      })
      const response = await accountFetch(recordsPath(kind, course, scope, next), userId)
      if (!response.ok) throw new Error('Records request failed')
      const result = schema.parse(await response.json())
      setRecords((current) => [...current, ...result.records])
      setNext(result.nextBefore)
    } catch {
      setFailed(true)
      notify({ id: 'points-load-records', kind: 'error', message: failureMessage })
    } finally {
      setLoading(false)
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
    <div className="panel points-records">
      {loading && <p role="status">{tr('Loading…', 'جارٍ التحميل…')}</p>}
      {failed && (
        <Button
          type="button"
          className="icon-button"
          aria-label={tr('Retry', 'إعادة المحاولة')}
          title={tr('Retry', 'إعادة المحاولة')}
          onClick={() =>
            next && records.length ? void loadMore() : setAttempt((value) => value + 1)
          }
        >
          <RotateCw aria-hidden="true" />
        </Button>
      )}
      {!loading && !failed && groups.length === 0 && (
        <p>{tr('No records yet.', 'لا توجد سجلات بعد.')}</p>
      )}
      {groups.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>{tr('Student', 'الطالب')}</th>
              <th>{tr('Date', 'التاريخ')}</th>
              {kind !== 'cst' && <th>{tr('Teacher', 'المعلم')}</th>}
              <th>
                {kind === 'pages'
                  ? tr('Page', 'الصفحة')
                  : kind === 'manual'
                    ? tr('Points', 'النقاط')
                    : tr('Assessment', 'السبر')}
              </th>
              {kind !== 'pages' && (
                <th>{kind === 'manual' ? tr('Reason', 'السبب') : tr('Mark', 'العلامة')}</th>
              )}
            </tr>
          </thead>
          <tbody>
            {groups.map((group) => {
              const record = group[0]
              const last = group[group.length - 1]
              return (
                <tr key={record.id}>
                  <td className="points-record-student" data-label={tr('Student', 'الطالب')}>
                    {withNameQualifier(record.studentName, record.nameQualifier)}
                  </td>
                  <td className="points-record-date" data-label={tr('Date', 'التاريخ')}>
                    {record.date}
                  </td>
                  {kind !== 'cst' && (
                    <td className="points-record-meta" data-label={tr('Teacher', 'المعلم')}>
                      {record.teacherName ?? '—'}
                    </td>
                  )}
                  {'pageNumber' in record ? (
                    <td className="points-record-value" data-label={tr('Page', 'الصفحة')}>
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
                        {record.reason}
                      </td>
                    </>
                  ) : (
                    <>
                      <td className="points-record-meta" data-label={tr('Assessment', 'السبر')}>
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
      {next && !failed && (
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
