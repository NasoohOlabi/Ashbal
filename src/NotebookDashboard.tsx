import { UserRoundPlus } from 'lucide-react'
import type { ReactNode } from 'react'
import { useState } from 'react'
import type { Attendance } from '../shared/ledger'
import type { NeonRosterStudent } from '../shared/neon'
import { useLanguage } from './useLanguage'
import { openChildView, useQueryState, setQuery } from './queryState'
import { WhatsAppIcon } from './PhoneNumber'
import { studentDisplayName } from './studentSearch'
import {
  TeacherHomeActions,
  TeacherHomeStudentSearch,
  TeacherHomeStudentTrigger,
  type TeacherHomeContext,
} from './TeacherHomeActions'
import './dashboard.css'

const followupGroupLimit = 5

export function NotebookDashboard({
  projected,
  date,
  canAdd,
  canRecord,
  onAttendance,
  onAdd,
  onStudent,
  teacherActions,
  children,
}: {
  projected: { students: NeonRosterStudent[]; attendance: { value: Attendance }[] }
  date: string
  canAdd: boolean
  canRecord: boolean
  onAttendance: () => void
  onAdd: () => void
  onStudent: (studentId: string, trigger: HTMLElement) => void
  teacherActions?: TeacherHomeContext
  children?: ReactNode
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const { course } = useQueryState()
  const reviewLabel = ar ? 'مراجعة الغياب عبر واتساب' : 'Review absences in WhatsApp'
  const addStudentLabel = t('Add student')
  const [showAll, setShowAll] = useState(false)
  const students = projected.students.filter((student) => student.active)
  const ids = new Set(students.map((student) => student.studentId))
  const records = projected.attendance.filter(
    ({ value }) => ids.has(value.studentId) && value.date <= date,
  )
  const dates = [
    ...new Set(
      projected.attendance.filter(({ value }) => value.date <= date).map(({ value }) => value.date),
    ),
  ]
    .sort()
    .slice(-6)
  const marksByStudent = new Map<string, Map<string, Attendance['status']>>()
  for (const { value } of records) {
    const marks = marksByStudent.get(value.studentId) ?? new Map<string, Attendance['status']>()
    marks.set(value.date, value.status)
    marksByStudent.set(value.studentId, marks)
  }
  const rows = students
    .map((student) => {
      const marks = marksByStudent.get(student.studentId)
      return { student, missedDates: dates.filter((day) => marks?.get(day) === 'absent') }
    })
    .filter(({ missedDates }) => missedDates.length > 0)
    .sort(
      (a, b) =>
        b.missedDates.length - a.missedDates.length ||
        studentDisplayName(a.student).localeCompare(studentDisplayName(b.student), language),
    )
  const groupsByDates = new Map<string, { missedDates: string[]; students: NeonRosterStudent[] }>()
  for (const { student, missedDates } of rows) {
    const key = missedDates.join(',')
    const group = groupsByDates.get(key)
    if (group) group.students.push(student)
    else groupsByDates.set(key, { missedDates, students: [student] })
  }
  const groups = [...groupsByDates]
  const counts = { present: 0, absent: 0, excused: 0 }
  for (const { value } of records) if (value.date === date) counts[value.status]++
  const numberFormatter = new Intl.NumberFormat(language)
  const dateFormatter = new Intl.DateTimeFormat(ar ? 'ar' : 'en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'numeric',
    timeZone: 'UTC',
  })
  const number = (value: number) => numberFormatter.format(value)
  const formatDate = (value: string) => dateFormatter.format(new Date(`${value}T00:00:00Z`))
  const dateLabels = new Map(dates.map((day) => [day, formatDate(day)]))
  const dashboard = (
    <section className="dashboard" aria-label={ar ? 'الرئيسية' : 'Dashboard'}>
      <section className="dashboard-actions">
        <div className="dashboard-session">
          <label>
            {t('Session date')}
            <input
              className="max-sm:px-2"
              type="date"
              value={date}
              onChange={(event) => {
                if (event.target.value) setQuery({ date: event.target.value })
              }}
            />
          </label>
          <div className="dashboard-status">
            {!canRecord ? (
              <p>{ar ? 'الحضور متاح للعرض فقط هنا.' : 'Attendance is view-only here.'}</p>
            ) : !students.length ? (
              <p>
                {ar ? 'لا يوجد طلاب حاليون في هذا العرض.' : 'No current students in this view.'}
              </p>
            ) : !dates.includes(date) ? (
              <p>{ar ? 'لم يُسجَّل الحضور بعد' : 'No attendance recorded'}</p>
            ) : (
              <p>
                {ar
                  ? `${number(counts.present)} حاضر، ${number(counts.absent)} غائب`
                  : `${number(counts.present)} present, ${number(counts.absent)} absent`}
                {counts.excused > 0 &&
                  (ar ? `، ${number(counts.excused)} بعذر` : `, ${number(counts.excused)} excused`)}
              </p>
            )}
          </div>
        </div>
        <div className="dashboard-buttons max-sm:basis-full">
          <button
            className="primary dashboard-primary min-w-0 leading-tight max-sm:flex-1"
            onClick={onAttendance}
          >
            {ar ? 'تسجيل الحضور' : 'Take attendance'}
          </button>
          {canRecord && dates.length > 0 && (
            <button
              className="secondary inline-flex size-11 shrink-0 items-center justify-center p-0"
              aria-label={reviewLabel}
              title={reviewLabel}
              onClick={() =>
                openChildView({
                  view: 'messages',
                  messageView: 'whatsapp',
                  waPage: 'absences',
                  waDate: date,
                  waCourse: course,
                })
              }
            >
              <WhatsAppIcon />
            </button>
          )}
          {canAdd && (
            <button
              className="secondary inline-flex size-11 shrink-0 items-center justify-center p-0"
              aria-label={addStudentLabel}
              title={addStudentLabel}
              onClick={onAdd}
            >
              <UserRoundPlus size={22} aria-hidden="true" />
            </button>
          )}
        </div>
      </section>
      <section className="panel dashboard-insight">
        <div
          className={teacherActions ? 'teacher-home-insight-heading' : 'dashboard-insight-heading'}
        >
          <h2>{ar ? 'طلاب للمتابعة' : 'Students to follow up'}</h2>
          <p className="muted">
            {ar
              ? 'أكثر الغيابات في آخر ست جلسات حتى التاريخ المحدد.'
              : 'Most absences in the last six sessions through this date.'}
          </p>
          {teacherActions && <TeacherHomeStudentSearch students={students} />}
        </div>
        {!dates.length ? (
          <p className="muted">{ar ? 'لا توجد بيانات حضور بعد.' : 'No attendance data yet.'}</p>
        ) : !groups.length ? (
          <p className="muted">
            {ar
              ? 'لا توجد غيابات مسجلة تحتاج للمتابعة في هذه الفترة.'
              : 'No recorded absences to follow up in this window.'}
          </p>
        ) : (
          <>
            <ol className="dashboard-followups" role="list">
              {(showAll ? groups : groups.slice(0, followupGroupLimit)).map(
                ([key, { missedDates, students }]) => (
                  <li key={key}>
                    <div className="dashboard-followup-heading">
                      <strong>
                        {ar
                          ? `${number(missedDates.length)} غياب`
                          : `${number(missedDates.length)} ${missedDates.length === 1 ? 'absence' : 'absences'}`}
                      </strong>
                      <ul
                        className="dashboard-strip"
                        role="list"
                        aria-label={ar ? 'تواريخ الغياب' : 'Missed dates'}
                      >
                        {missedDates.map((day) => (
                          <li key={day} className="dashboard-mark dashboard-mark-absent">
                            <time dateTime={day}>{dateLabels.get(day)}</time>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <ul className="dashboard-followup-students" role="list">
                      {students.map((student) => (
                        <li key={student.studentId}>
                          {teacherActions ? (
                            <TeacherHomeStudentTrigger
                              student={student}
                              className="dashboard-student"
                            />
                          ) : (
                            <button
                              className="dashboard-student"
                              onClick={(event) => onStudent(student.studentId, event.currentTarget)}
                              dir="auto"
                            >
                              {studentDisplayName(student)}
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </li>
                ),
              )}
            </ol>
            {groups.length > followupGroupLimit && (
              <button
                className="secondary dashboard-show-all"
                aria-expanded={showAll}
                onClick={() => setShowAll(!showAll)}
              >
                {showAll
                  ? ar
                    ? 'عرض أقل'
                    : 'Show less'
                  : ar
                    ? `عرض كل مجموعات الغياب (${number(groups.length)})`
                    : `Show all groups (${number(groups.length)})`}
              </button>
            )}
          </>
        )}
      </section>
      {children}
    </section>
  )
  return teacherActions ? (
    <TeacherHomeActions
      context={teacherActions}
      students={students}
      date={date}
      onStudent={onStudent}
    >
      {dashboard}
    </TeacherHomeActions>
  ) : (
    dashboard
  )
}
