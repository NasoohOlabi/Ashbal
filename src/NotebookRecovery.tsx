import { RefreshCw } from 'lucide-react'
import { navigateNotebook, useQueryState } from './queryState'
import { openStaffChanges, useStaffReplica } from './staffReplicaContext'
import { useLanguage } from './useLanguage'
import { WorkspaceBackButton } from './WorkspaceBackButton'
import type { WorkspaceBack } from './WorkspaceNavigation'
import { WorkspacePageHeader } from './WorkspacePageHeader'

export function RecoveryHeader({
  title,
  back,
  retry,
}: {
  title: string
  back?: WorkspaceBack
  retry?: () => void
}) {
  const { t } = useLanguage()
  return (
    <WorkspacePageHeader
      title={title}
      parent={back && <WorkspaceBackButton {...back} />}
      actions={
        retry && (
          <button
            className="icon-button"
            aria-label={t('Try again')}
            title={t('Try again')}
            onClick={retry}
          >
            <RefreshCw size={20} aria-hidden="true" />
          </button>
        )
      }
    />
  )
}

export function NotebookRecovery({
  back,
  retry,
  pending,
  invalid,
}: {
  back?: WorkspaceBack
  retry?: () => void
  pending: boolean
  invalid: boolean
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const { view, tab, courseView, date } = useQueryState()
  const { courses, savedSessions } = useStaffReplica()
  const title = () => {
    switch (view) {
      case 'courses':
        return courseView === 'history' ? t('History & corrections') : ar ? 'الدورات' : 'Courses'
      case 'history':
        return t('History & corrections')
      case 'student':
        return ar ? 'معلومات الطالب' : 'Student information'
      case 'points':
        return ar ? 'نقاط' : 'Points'
      case 'memorization':
      case 'record-pages':
        return ar ? 'الحفظ' : 'Memorization'
      case 'qr-scanner':
        return t('Attendance')
      default:
        return {
          attendance: t('Attendance'),
          summary: t('Attendance overview'),
          roster: t('Students'),
          dashboard: t('Attendance & notes'),
        }[tab]
    }
  }
  return (
    <>
      <RecoveryHeader title={title()} back={back} retry={retry} />
      <div className="space-y-3">
        {view === 'notebook' && (tab === 'attendance' || tab === 'dashboard') && (
          <time dateTime={date} dir="ltr" className="tabular-nums">
            {date}
          </time>
        )}
        <p role="status" className="muted">
          {!retry
            ? t('Loading records…')
            : invalid
              ? ar
                ? 'تعذّر التحقق من السجلات. سنحاول تحميلها مجدداً تلقائياً.'
                : 'We couldn’t verify these records. We’ll try again automatically.'
              : ar
                ? 'هذه السجلات غير محفوظة على هذا الجهاز بعد. ستظهر تلقائياً عند عودة الاتصال.'
                : 'These records aren’t saved on this device yet. They’ll load automatically when you reconnect.'}
        </p>
        {pending && (
          <button className="secondary" onClick={openStaffChanges}>
            {ar ? 'تغييراتي' : 'My changes'}
          </button>
        )}
        {savedSessions.map((session) => {
          const course = courses.find(({ id }) => id === session.course)
          if (!course?.open) return null
          return (
            <button
              key={session.course + session.date}
              className="secondary block"
              onClick={() =>
                navigateNotebook('attendance', session.course, {
                  date: session.date,
                  student: '',
                  q: '',
                  group: '',
                  attendanceRecords: '',
                  unmarked: '',
                })
              }
            >
              {ar ? 'الحضور المحفوظ' : 'Saved attendance'} · <bdi>{course.name}</bdi> ·{' '}
              <bdi>{session.date}</bdi>
            </button>
          )
        })}
      </div>
    </>
  )
}
