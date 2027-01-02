import { ChevronRight, GraduationCap, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { z } from 'zod'
import { neonStudentAttendanceSchema } from '../shared/neon'
import { TableToolbar } from './DataTable'
import { request } from './neon'
import type { CachedAccess } from './offlineAccess'
import type { Profile } from './ProfileMenu'
import { ProfileSettings } from './ProfileSettings'
import {
  attendanceToday,
  openChildView,
  returnToParent,
  setQuery,
  useQueryState,
} from './queryState'
import { ContactChat, ContactEntry } from './messaging/ContactChat'
import { messageLabels } from './messaging/messageLabels'
import { useAttendanceHistory } from './useAttendanceHistory'
import { AttendanceHistory } from './StudentAttendance'
import { subscribeWorkspaceChanges } from './syncStream'
import { useLanguage } from './useLanguage'
import { WorkspaceNavigation } from './WorkspaceNavigation'
import { WorkspacePageHeader } from './WorkspacePageHeader'

const familySchema = z.object({ children: z.array(neonStudentAttendanceSchema).min(1) })
type Child = z.infer<typeof neonStudentAttendanceSchema>

export function FamilyAttendance({
  userId,
  profile,
  signOut,
  cached,
}: {
  userId: string
  profile: Profile
  signOut: () => void
  cached?: CachedAccess
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const query = useQueryState()
  const [version, setVersion] = useState(0)
  const [result, setResult] = useState<Child[] | 'error'>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (cached) return
    let pending: AbortController | undefined
    function load() {
      pending?.abort()
      const current = new AbortController()
      pending = current
      setBusy(true)
      void request('/api/student/attendance', userId, undefined, true, undefined, current.signal)
        .then((raw) => familySchema.parse(raw).children)
        .then(
          (children) => {
            if (!current.signal.aborted) setResult(children)
          },
          () => {
            if (!current.signal.aborted) setResult('error')
          },
        )
        .finally(() => {
          if (!current.signal.aborted) setBusy(false)
        })
    }
    load()
    const stop = subscribeWorkspaceChanges(userId, load, { skipInitial: true })
    return () => {
      stop()
      pending?.abort()
    }
  }, [userId, cached, version])
  const children = !cached && Array.isArray(result) ? result : []
  const selected =
    children.length === 1
      ? children[0]
      : children.find((item) => item.student.studentId === query.student)
  const history = useAttendanceHistory(
    [...(selected?.attendance ?? [])].sort((a, b) => b.date.localeCompare(a.date)),
  )
  const title = ar ? 'أبنائي' : 'My children'
  const refresh = (
    <button
      type="button"
      className="icon-button"
      disabled={busy}
      title={t('Refresh')}
      aria-label={t('Refresh')}
      onClick={() => {
        cached?.reconnect()
        setVersion((v) => v + 1)
      }}
    >
      <RefreshCw size={20} aria-hidden="true" />
    </button>
  )
  if (query.view === 'profile' && !cached)
    return <ProfileSettings workspaceRole="guardian" profile={profile} signOut={signOut} />
  const child = Array.isArray(result)
    ? result.find((item) => item.student.studentId === query.student)
    : undefined
  if (query.messageView === 'contact' && child) {
    const back = {
      label: messageLabels(language).back,
      onClick: () => returnToParent({ view: 'notebook', student: query.student }),
    }
    return (
      <div className="workspace messages-workspace">
        <WorkspaceNavigation
          workspaceRole="guardian"
          profile={profile}
          offline={!!cached}
          leave={signOut}
          back={back}
        />
        <main id="main-content" className="workspace-main messages-main" tabIndex={-1}>
          <ContactChat
            key={query.student}
            userId={userId}
            child={child.student}
            back={back}
            cached={cached}
          />
        </main>
      </div>
    )
  }
  return (
    <div className="workspace">
      <WorkspaceNavigation
        workspaceRole="guardian"
        profile={profile}
        offline={!!cached}
        leave={signOut}
      />
      <main id="main-content" className="workspace-main" tabIndex={-1}>
        <WorkspacePageHeader
          title={selected ? t('Attendance') : title}
          actions={
            selected ? (
              <TableToolbar
                model={history.attendance.length ? history.attendanceTable : undefined}
                actions={refresh}
              >
                {null}
              </TableToolbar>
            ) : (
              refresh
            )
          }
        />
        {cached || result === 'error' ? (
          <p className="panel" role="status">
            {ar
              ? 'اتصل بالإنترنت وحدّث الصفحة لعرض الحضور.'
              : 'Reconnect and refresh to view attendance.'}
          </p>
        ) : !result ? (
          <p role="status">{t('Loading records…')}</p>
        ) : selected ? (
          <>
            <div className="student-identity grid items-end gap-3 break-words">
              {children.length > 1 ? (
                <label>
                  {ar ? 'الطالب' : 'Student'}
                  <select
                    value={selected.student.studentId}
                    onChange={(event) => setQuery({ student: event.target.value })}
                  >
                    {children.map(({ student }) => (
                      <option key={student.studentId} value={student.studentId}>
                        {student.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <strong>
                  <bdi>{selected.student.name}</bdi>
                </strong>
              )}
            </div>
            <ContactEntry studentId={selected.student.studentId} />
            <AttendanceHistory {...history} />
          </>
        ) : (
          <div className="student-history grid gap-3">
            {children.map((child) => (
              <ChildCard key={child.student.studentId} child={child} />
            ))}
          </div>
        )}
      </main>
    </div>
  )
}

function ChildCard({ child: { student, attendance } }: { child: Child }) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const today = attendanceToday()
  const marks = attendance.filter((item) => item.date === today)
  return (
    <button
      type="button"
      className="panel family-child"
      aria-labelledby={'child-' + student.studentId}
      onClick={() => openChildView({ view: 'notebook', student: student.studentId })}
    >
      <GraduationCap className="family-mark" size={44} aria-hidden="true" />
      <span className="min-w-0">
        <strong className="block text-lg" id={'child-' + student.studentId}>
          <bdi>{student.name}</bdi>
        </strong>
        <span className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          {marks.length ? (
            <>
              {ar ? 'اليوم' : 'Today'}
              {marks.map((mark) => (
                <span
                  className="rounded-xl px-2 py-1 font-semibold"
                  key={mark.enrollmentId ?? 'legacy'}
                  data-status={mark.status}
                >
                  {mark.course && (
                    <>
                      <bdi>{mark.course}</bdi> ·{' '}
                    </>
                  )}
                  {t(mark.status)}
                </span>
              ))}
            </>
          ) : (
            <span className="muted">
              {ar ? 'لم يُسجَّل الحضور اليوم' : 'No attendance recorded today'}
            </span>
          )}
        </span>
      </span>
      <ChevronRight className="icon-directional" size={21} aria-hidden="true" />
    </button>
  )
}
