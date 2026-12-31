import type { WorkspaceChange } from '../shared/workspaceEdits'
import { useLanguage } from './useLanguage'
import { useWorkspaceEdits } from './useWorkspaceEdits'
import { useStaffReplica } from './staffReplicaContext'

export function WorkspaceEditList({ onError }: { onError: (message: string) => void }) {
  const { delivery, changes } = useWorkspaceEdits()
  const { language } = useLanguage()
  const ledger = useStaffReplica()
  const ar = language === 'ar'
  const student = (id?: string) => ledger.roster.find((row) => row.studentId === id)?.name
  const course = (id: string) => ledger.courses.find((row) => row.id === id)?.name
  const enrollment = (id: string) => {
    const row = ledger.enrollments.find((entry) => entry.id === id)
    return row && [course(row.courseId), student(row.studentId)].filter(Boolean).join(' · ')
  }
  function description(change: WorkspaceChange) {
    switch (change.path) {
      case '/api/admin/courses':
        return [ar ? 'الدورة' : 'Course', change.body.name]
      case '/api/admin/courses/status':
        return [
          change.body.open
            ? ar
              ? 'فتح الدورة'
              : 'Reopen course'
            : ar
              ? 'إغلاق الدورة'
              : 'Close course',
          course(change.body.id),
        ]
      case '/api/admin/students':
      case '/api/admin/students/enroll':
      case '/api/admin/students/attendance': {
        const input = change.path === '/api/admin/students' ? change.body : change.body.student
        return [
          ar ? 'بيانات الطالب' : 'Student details',
          input.firstName + ' ' + input.lastName,
          change.path !== '/api/admin/students' && course(change.body.enrollment.courseId),
          change.path === '/api/admin/students/attendance' && change.body.attendance.date,
        ]
      }
      case '/api/admin/teachers/save':
        return [ar ? 'بيانات المعلم' : 'Teacher details', change.body.name]
      case '/api/admin/enrollments/membership':
        return [
          ar ? 'التسجيل' : 'Enrollment',
          course(change.body.courseId),
          student(change.body.studentId),
        ]
      case '/api/admin/enrollments/assignment':
        return [
          ar ? 'تعديل التسجيل' : 'Change enrollment',
          change.body.kind === 'edit' ? enrollment(change.body.id) : course(change.body.courseId),
        ]
      case '/api/admin/enrollments/materials':
        return [
          change.body.item === 'folder'
            ? ar
              ? 'الملف'
              : 'Folder'
            : ar
              ? 'جزء القرآن'
              : 'Qur’an juz’',
          change.body.received
            ? ar
              ? 'تم الاستلام'
              : 'Received'
            : ar
              ? 'لم يستلم'
              : 'Not received',
          enrollment(change.body.id),
        ]
      case '/api/groups/save':
        return [ar ? 'المجموعة' : 'Group', change.body.name, course(change.body.courseId)]
      case '/api/groups/enrollments':
        return [
          ar ? 'نقل المجموعة' : 'Change group',
          course(change.body.courseId),
          change.body.studentIds.length === 1
            ? student(change.body.studentIds[0])
            : change.body.studentIds.length,
        ]
      case '/api/me/profile':
        return [ar ? 'اسم الملف الشخصي' : 'Profile name', change.body.name]
      case '/api/memorization/record':
        return [
          ar ? 'تسجيل الحفظ' : 'Record pages',
          student(change.body.studentId),
          change.body.fromPage + ' → ' + change.body.toPage,
        ]
      case '/api/events/correct':
        return [
          ar ? 'تصحيح السجل' : 'Correct record',
          ...change.body.events.map(({ payload }) => payload.kind === 'reversal' && payload.reason),
        ]
    }
  }
  if (!delivery || !changes.length) return null
  return (
    <section
      className="space-y-2 [overflow-wrap:anywhere]"
      aria-label={ar ? 'تغييرات مساحة العمل' : 'Workspace changes'}
    >
      {changes.map(({ id, change, state, time, failure }) => (
        <div key={id} className="panel space-y-3">
          <p className="font-semibold">
            <bdi>{description(change).filter(Boolean).join(' · ')}</bdi>
          </p>
          <p className="muted">
            <time dateTime={time}>{new Date(time).toLocaleString(language)}</time>
            {' · '}
            {state === 'pending'
              ? ar
                ? 'بانتظار المزامنة'
                : 'Pending sync'
              : failure?.status === 409
                ? ar
                  ? 'تعارض — يلزم المراجعة'
                  : 'Conflict — review required'
                : ar
                  ? 'رفض الخادم التغيير'
                  : 'Change declined'}
          </p>
          {state === 'review' && (
            <>
              <p>
                {ar
                  ? 'لم يُطبّق التغيير. راجع السجل الحالي قبل إعادة إدخاله.'
                  : 'This change was not applied. Check the current record before entering it again.'}
              </p>
              <button
                type="button"
                className="secondary min-h-11"
                onClick={() => {
                  if (window.confirm(ar ? 'تجاهل هذه النسخة المحلية؟' : 'Discard this local copy?'))
                    void delivery
                      .discard(id)
                      .catch(() =>
                        onError(ar ? 'تعذر تجاهل التغيير.' : 'Could not discard the change.'),
                      )
                }}
              >
                {ar ? 'تجاهل التغيير المحلي' : 'Discard local change'}
              </button>
            </>
          )}
        </div>
      ))}
    </section>
  )
}
