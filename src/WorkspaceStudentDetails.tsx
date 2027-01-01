import { StudentDuplicateWarning } from './StudentDuplicateWarning'
import { StudentNameHint } from './StudentNameHint'
import { useStudentNameSuggestions } from './StudentNameSuggestions'
import { hasActiveDuplicate, studentNameErrorMessage } from './studentNameErrors'
import { StudentQrCard } from './StudentQrCard'
import { WorkspaceBackButton } from './WorkspaceBackButton'
import { bilingual, isNumericValueInRange, NumericField } from './ui'
import { Toggle } from '@base-ui/react/toggle'
import { PhoneNumber } from './PhoneNumber'
import { StudentContactPhoneList, StudentContactPhones } from './StudentContactPhones'
import {
  studentContactPhoneValues,
  studentPhoneDraft,
  studentPhoneLabel,
  studentPhoneRows,
  studentPhoneSaveValues,
  studentPrimaryPhone,
  type PhoneField,
} from './studentContactPhoneValues'
import { studentDisplayName } from './studentSearch'
import {
  BookOpen,
  BookOpenCheck,
  Cake,
  CircleMinus,
  ClipboardCheck,
  MapPin,
  Pencil,
  RefreshCw,
  StickyNote,
} from 'lucide-react'
import { useLanguage } from './useLanguage'
import { useMemo, useRef, useState } from 'react'
import { studentMemorizationReplica } from './memorizationModel'
import { useRoleReplica } from './useRoleReplica'
import {
  normalizedNoteTags,
  type Attendance,
  type projectEvents,
  type Payload,
  type Status,
} from '../shared/ledger'
import { navigateNotebook, openChildView, queryHref, setQuery } from './queryState'
import { courseAttendance } from '../shared/courseGrading'
import type { SaveStudentProfile } from './useLedger'
import { StudentAttendanceCalendar } from './StudentAttendanceCalendar'
import { StudentCourseMemberships } from './StudentCourseMemberships'
import { StudentFlags } from './StudentFlags'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import { RosterPhotoAction, RosterPortrait } from './RosterPhoto'
import { isRosterPhotoId, useRosterPhoto } from './rosterPhotos'
import {
  teacherStudentUpdateSchema,
  type Course,
  type Enrollment,
  type NeonRosterStudent,
} from '../shared/neon'

export function StudentDetails({
  student,
  projected,
  allAttendance,
  courses,
  enrollments,
  courseId,
  refresh,
  busy,
  canWrite,
  offline,
  save,
  saveStudentProfile,
  date,
  administrator,
  flagsUserId,
  photoUserId,
  canEditPhoto,
  attendanceStatus,
  canMarkAttendance,
  canEditAttendance,
  attendanceDisabled,
  onMarkAttendance,
  userId,
  onBack,
  backLabel,
}: {
  userId?: string
  onBack: () => void
  backLabel: string
  student: NeonRosterStudent | undefined
  projected: Pick<ReturnType<typeof projectEvents>, 'notes'>
  allAttendance: { value: Attendance }[]
  courses: Course[]
  enrollments: Enrollment[]
  courseId: string
  refresh?: () => Promise<boolean>
  busy: boolean
  canWrite: boolean
  offline: boolean
  save: (payloads: Payload[]) => Promise<boolean>
  saveStudentProfile: SaveStudentProfile
  date: string
  administrator: boolean
  flagsUserId?: string
  photoUserId?: string
  canEditPhoto: boolean
  attendanceStatus: Status | null
  canMarkAttendance: boolean
  canEditAttendance: boolean
  attendanceDisabled: boolean
  onMarkAttendance: (studentId: string, status: Status | null) => void
}) {
  const { t, language } = useLanguage()
  const ar = language === 'ar'
  const [editing, setEditing] = useState(false)
  const [note, setNote] = useState('')
  const [tags, setTags] = useState('')
  const [addingNote, setAddingNote] = useState(false)
  const [saving, setSaving] = useState(false)
  const [profileRefresh, setProfileRefresh] = useState(0)
  const memo = useMemo(
    () => studentMemorizationReplica(student?.studentId ?? ''),
    [student?.studentId],
  )
  const { data: savedMemorization } = useRoleReplica(
    memo,
    userId ?? '',
    undefined,
    offline && !!userId && !!student && 'saved-only',
  )
  const photo = useRosterPhoto(
    'student',
    student?.studentId,
    administrator || !student?.deleted ? photoUserId : undefined,
    profileRefresh,
  )
  if (!student)
    return (
      <section className="panel">
        <p>{ar ? 'الطالب غير متاح' : 'Student unavailable'}</p>
        <WorkspaceBackButton label={backLabel} onClick={onBack} />
      </section>
    )
  const memberships = enrollments.filter((entry) => entry.studentId === student.studentId)
  const courseMembership = memberships.find((entry) => entry.courseId === courseId)
  const detailRecords = allAttendance.filter(
    ({ value }) =>
      value.studentId === student.studentId &&
      (!courseId || (courseMembership && value.enrollmentId === courseMembership.id)),
  )
  const counts = { present: 0, absent: 0, excused: 0 }
  for (const { value } of detailRecords) counts[value.status]++
  const notes = projected.notes.filter(({ value }) => value.studentId === student.studentId)
  const materialMemberships = memberships.filter(
    (entry) =>
      (!courseId || entry.courseId === courseId) &&
      (entry.active || entry.folderReceivedOn || entry.quranJuzReceivedOn),
  )
  const selectedCourse = courses.find((course) => course.id === courseId)
  const eligible =
    !student.deleted &&
    student.active &&
    (!courseId ? !memberships.length : courseMembership?.active && selectedCourse?.open)
  const editInSettings = administrator && !offline && !student.deleted
  const editLabel = ar ? 'تعديل الطالب' : 'Edit student'
  const historyLabel = ar ? 'سجل الحضور' : 'Attendance history'
  const followUp = {
    view: 'messages',
    messageView: 'whatsapp',
    messagePeer: '',
    waPage: 'contact',
    waStudent: student.studentId,
    waCourse:
      courseId ||
      memberships.find((m) => m.active && courses.some((c) => c.id === m.courseId && c.open))
        ?.courseId ||
      '',
  }
  const fatherName = student.fatherName?.trim()
  const primaryPhone = studentPhoneRows(student)[0]
  return (
    <div className="student-details">
      <section className="panel student-details-overview" aria-labelledby="student-details-title">
        <WorkspacePageHeader
          parent={<WorkspaceBackButton label={backLabel} onClick={onBack} />}
          title={
            <span id="student-details-title">
              {editing && (
                <>
                  <span className="student-initials" aria-hidden="true">
                    {(student.firstName || student.name).trim().at(0)}{' '}
                    {student.lastName?.trim().at(0)}
                  </span>
                  <bdi>{studentDisplayName(student)}</bdi>
                </>
              )}
              <span>
                {ar
                  ? '\u0645\u0639\u0644\u0648\u0645\u0627\u062a \u0627\u0644\u0637\u0627\u0644\u0628'
                  : 'Student information'}
              </span>
            </span>
          }
          actions={
            <>
              {selectedCourse && selectedCourse.pointsEnabled !== false && !offline && (
                <button
                  className="icon-button"
                  aria-label={ar ? 'الواجبات' : 'Homework'}
                  title={ar ? 'الواجبات' : 'Homework'}
                  onClick={() =>
                    openChildView({
                      view: 'homework',
                      homeworkView: 'summary',
                      course: courseId,
                      student: student.studentId,
                    })
                  }
                >
                  <BookOpenCheck size={20} aria-hidden="true" />
                </button>
              )}
              {administrator && userId && !offline && student.active && !student.deleted && (
                <StudentQrCard
                  key={student.studentId}
                  studentId={student.studentId}
                  userId={userId}
                  ar={ar}
                />
              )}
              {(editInSettings || (userId && canWrite && !editing)) && (
                <button
                  className="icon-button"
                  aria-label={editLabel}
                  title={editLabel}
                  onClick={() => {
                    if (editInSettings)
                      openChildView({
                        view: 'edit-student',
                        student: student.studentId,
                        account: '',
                      })
                    else setEditing(true)
                  }}
                >
                  <Pencil size={20} aria-hidden="true" />
                </button>
              )}
              {refresh && (
                <button
                  className="icon-button"
                  aria-label={t('Refresh')}
                  title={t('Refresh')}
                  disabled={busy}
                  onClick={() => {
                    setProfileRefresh((current) => current + 1)
                    void refresh()
                  }}
                >
                  <RefreshCw size={20} aria-hidden="true" />
                </button>
              )}
            </>
          }
        />
        {student.deleted && <p role="status">{ar ? 'طالب محذوف' : 'Deleted student'}</p>}
        {selectedCourse && !courseMembership?.active && (
          <p className="student-course-warning" role="status">
            {ar ? 'الطالب غير مسجل في الدورة' : 'Student is not enrolled in'}{' '}
            <bdi>{selectedCourse.name}</bdi>
          </p>
        )}
        {userId && editing && (
          <TeacherStudentForm
            userId={userId}
            offline={offline}
            key={student.studentId}
            student={student}
            disabled={!canWrite}
            saveStudentProfile={saveStudentProfile}
            cancel={() => setEditing(false)}
          />
        )}
        <div className="student-detail-profile">
          <div className="student-detail-top">
            {canEditPhoto && photoUserId && isRosterPhotoId(student.studentId) ? (
              <RosterPhotoAction
                key={student.studentId}
                userId={photoUserId}
                kind="student"
                id={student.studentId}
                name={studentDisplayName(student)}
                ar={ar}
                photo={photo}
              />
            ) : (
              <RosterPortrait image={photo.image} />
            )}
            <strong className="student-detail-name">
              <bdi>{studentDisplayName(student)}</bdi>
            </strong>
            {student.whatsapp && <PhoneNumber value={student.whatsapp} part="whatsapp" />}
          </div>
          {fatherName && (
            <dl className="mb-1 flex flex-wrap gap-x-1.5 text-sm">
              <dt>{ar ? 'اسم الأب' : 'Father’s name'}</dt>
              <dd className="min-w-0 font-medium [overflow-wrap:anywhere]">
                <bdi>{fatherName}</bdi>
              </dd>
            </dl>
          )}
          <div className="student-detail-meta">
            <span>
              {student.whatsapp && primaryPhone && (
                <span className={primaryPhone.field === 'unspecifiedPhone' ? 'sr-only' : undefined}>
                  {studentPhoneLabel(student, primaryPhone.field, ar)}:{' '}
                </span>
              )}
              {student.whatsapp ? (
                <PhoneNumber value={student.whatsapp} part="dial" />
              ) : ar ? (
                '\u063a\u064a\u0631 \u0645\u062a\u0648\u0641\u0631'
              ) : (
                'Not provided'
              )}
            </span>
            {canWrite && !offline && (
              <a
                className="course-name-link inline-flex min-h-11 min-w-11 items-center"
                aria-label={ar ? 'متابعة عبر واتساب' : 'Follow up in WhatsApp'}
                title={ar ? 'متابعة عبر واتساب' : 'Follow up in WhatsApp'}
                href={queryHref(followUp)}
                onClick={(event) => {
                  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
                  event.preventDefault()
                  openChildView(followUp)
                }}
              >
                {ar ? 'متابعة' : 'Follow up'}
              </a>
            )}
            <span className="student-detail-meta-item">
              <MapPin size={14} aria-hidden="true" />
              <span className="sr-only">
                {ar ? '\u0627\u0644\u0645\u0646\u0637\u0642\u0629' : 'Location'}:{' '}
              </span>
              <bdi>{student.location || '\u2014'}</bdi>
            </span>
            <span className="student-detail-meta-item">
              <Cake size={14} aria-hidden="true" />
              <span className="sr-only">
                {ar
                  ? '\u0633\u0646\u0629 \u0627\u0644\u0645\u064a\u0644\u0627\u062f'
                  : 'Birth year'}
                :{' '}
              </span>
              <bdi>{student.birthYear ?? '\u2014'}</bdi>
            </span>
            <div className="flex min-w-0 flex-auto items-center justify-between gap-2">
              <StudentCourseMemberships
                key={student.studentId}
                studentId={student.studentId}
                courses={courses}
                enrollments={memberships}
                administrator={administrator}
              />
              {userId && (!offline || savedMemorization) && (
                <button
                  className="student-details-memorization inline-flex min-h-11 shrink-0 items-center gap-1 font-semibold"
                  aria-label={
                    ar
                      ? '\u0641\u062a\u062d \u0633\u062c\u0644 \u0627\u0644\u062d\u0641\u0638'
                      : 'Open memorization'
                  }
                  title={
                    ar
                      ? '\u0641\u062a\u062d \u0633\u062c\u0644 \u0627\u0644\u062d\u0641\u0638'
                      : 'Open memorization'
                  }
                  onClick={() =>
                    openChildView({ view: 'memorization', student: student.studentId })
                  }
                >
                  <BookOpen size={20} strokeWidth={1.6} aria-hidden="true" focusable="false" />
                  {ar ? 'الحفظ' : 'Memorization'}
                </button>
              )}
            </div>
          </div>
          <StudentContactPhoneList student={student} ar={ar} />
        </div>
      </section>
      <div className="student-details-activity">
        <section
          className="panel student-details-attendance"
          aria-labelledby="student-attendance-title"
        >
          <header className="student-details-section-heading">
            <h2 id="student-attendance-title">{t('Attendance')}</h2>
            {canWrite && eligible && (
              <button
                className="primary inline-flex min-h-11 items-center gap-2"
                onClick={() =>
                  navigateNotebook('attendance', courseId, {
                    q: administrator ? '' : studentDisplayName(student),
                    group: '',
                    student: '',
                  })
                }
              >
                <ClipboardCheck className="shrink-0" size={18} aria-hidden="true" />
                {ar ? 'تسجيل الحضور' : 'Take attendance'}
              </button>
            )}
          </header>
          {canMarkAttendance && (
            <div className="student-attendance-mark">
              <label>
                {t('Session date')}
                <input
                  type="date"
                  value={date}
                  onChange={(event) => {
                    if (event.target.value) setQuery({ date: event.target.value })
                  }}
                />
              </label>
              <Toggle
                className="icon-button"
                disabled={attendanceDisabled}
                aria-label={t('excused')}
                title={t('excused')}
                pressed={attendanceStatus === 'excused'}
                onPressedChange={(pressed) =>
                  onMarkAttendance(student.studentId, pressed ? 'excused' : null)
                }
              >
                <CircleMinus size={20} aria-hidden="true" />
              </Toggle>
            </div>
          )}
          {administrator && memberships.length > 0 && (
            <div className="student-course-results">
              <h3>{ar ? 'الحضور في الدورات' : 'Course attendance'}</h3>
              <table className="compact-record-table role-table">
                <thead>
                  <tr>
                    <th scope="col">{ar ? 'الدورة' : 'Course'}</th>
                    <th scope="col" className="attendance-rate">
                      {ar ? 'نسبة الحضور' : 'Attendance rate'}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {memberships.map((entry) => {
                    const course = courses.find((item) => item.id === entry.courseId)
                    if (!course) return null
                    const { ratio } = courseAttendance(allAttendance, entry)
                    return (
                      <tr key={entry.id}>
                        <td data-label={ar ? 'الدورة' : 'Course'}>
                          <bdi>{course.name}</bdi>
                          {!course.open && ` (${ar ? 'مغلقة' : 'Closed'})`}
                          {!entry.active && ` (${ar ? 'منسحب' : 'Withdrawn'})`}
                        </td>
                        <td
                          className="attendance-rate tabular-nums"
                          data-label={ar ? 'نسبة الحضور' : 'Attendance rate'}
                        >
                          <bdi>{ratio === null ? '—' : `${ratio.toFixed(1)}%`}</bdi>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          <dl className="student-detail-fields student-detail-totals">
            <div>
              <dt>{t('present')}</dt>
              <dd>{counts.present}</dd>
            </div>
            <div>
              <dt>{t('absent')}</dt>
              <dd>{counts.absent}</dd>
            </div>
            <div>
              <dt>{t('excused')}</dt>
              <dd>{counts.excused}</dd>
            </div>
            <div>
              <dt>{ar ? 'الجلسات المسجلة' : 'Recorded sessions'}</dt>
              <dd>{detailRecords.length}</dd>
            </div>
            <div>
              <dt>{ar ? 'نسبة الحضور' : 'Attendance rate'}</dt>
              <dd>
                <bdi>
                  {detailRecords.length
                    ? `${((counts.present / detailRecords.length) * 100).toFixed(1)}%`
                    : '—'}
                </bdi>
              </dd>
            </div>
          </dl>
        </section>
        <section className="panel student-details-notes" aria-labelledby="student-notes-title">
          <header className="student-details-section-heading">
            <h2 id="student-notes-title">{ar ? 'ملاحظات الطالب' : 'Student notes'}</h2>
            {canWrite && (
              <button
                className="secondary inline-flex min-h-11 items-center gap-2"
                onClick={() => setAddingNote(true)}
              >
                <StickyNote className="shrink-0" size={18} aria-hidden="true" />
                {t('Add note')}
              </button>
            )}
          </header>
          {addingNote && (
            <form
              className="role-editor"
              onSubmit={async (event) => {
                event.preventDefault()
                if (!canWrite || saving || !note.trim()) return
                setSaving(true)
                if (
                  await save([
                    {
                      kind: 'note',
                      studentId: student.studentId,
                      date,
                      tags: normalizedNoteTags(tags),
                      text: note,
                    },
                  ])
                ) {
                  setNote('')
                  setTags('')
                  setAddingNote(false)
                }
                setSaving(false)
              }}
            >
              <label>
                {t('Note')}
                <textarea
                  placeholder={ar ? 'اكتب ملاحظة' : 'Write a note'}
                  required
                  maxLength={10000}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                />
              </label>
              <label>
                {t('Tags, separated by commas')}
                <input
                  placeholder={ar ? 'مثلاً قراءة, مراجعة' : 'e.g. Reading, Review'}
                  value={tags}
                  onChange={(event) => setTags(event.target.value)}
                />
              </label>
              <button className="primary" disabled={!canWrite || saving || !note.trim()}>
                {t('Save note')}
              </button>
              <button type="button" className="secondary" onClick={() => setAddingNote(false)}>
                {t('Cancel')}
              </button>
            </form>
          )}
          {notes.length ? (
            <ul className="student-detail-notes" aria-labelledby="student-notes-title">
              {notes.map(({ event, value }) => (
                <li key={event.id}>
                  <time className="muted" dateTime={value.date}>
                    {value.date}
                  </time>
                  <p className="whitespace-pre-wrap">
                    <bdi>{value.text}</bdi>
                  </p>
                  <p className="muted flex flex-wrap gap-x-2">
                    <bdi>{event.actor}</bdi>
                    {[...new Set(value.tags)].map((tag) => (
                      <bdi key={tag} dir="ltr">
                        #{tag}
                      </bdi>
                    ))}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            !addingNote && <p className="muted">{ar ? 'لا توجد ملاحظات' : 'No student notes'}</p>
          )}
        </section>
        <section className="panel student-details-history">
          <details key={`${student.studentId}:${courseId}`} open={selectedCourse?.open === true}>
            <summary>{historyLabel}</summary>
            <div role="region" aria-label={historyLabel}>
              <StudentAttendanceCalendar
                records={detailRecords}
                courses={courses}
                memberships={memberships}
                showDayDetails
                onEdit={
                  canEditAttendance && student.active && !student.deleted
                    ? (value, status) => save([{ ...value, status }])
                    : undefined
                }
                editDisabled={attendanceDisabled}
              />
            </div>
          </details>
        </section>
      </div>
      <section className="panel mt-4" aria-labelledby="student-materials-title">
        <header className="student-details-section-heading">
          <h2 id="student-materials-title">{ar ? 'سجل المستلزمات' : 'Materials record'}</h2>
        </header>
        {materialMemberships.length ? (
          <table className="compact-record-table role-table">
            <thead>
              <tr>
                <th scope="col">{ar ? 'الدورة' : 'Course'}</th>
                <th scope="col">{ar ? 'استلم الملف' : 'Folder received'}</th>
                <th scope="col">{ar ? 'استلم جزء القرآن' : 'Qur’an juz’ received'}</th>
              </tr>
            </thead>
            <tbody>
              {materialMemberships.map((entry) => (
                <tr key={entry.id}>
                  <td data-label={ar ? 'الدورة' : 'Course'}>
                    <bdi>{courses.find((course) => course.id === entry.courseId)?.name ?? '—'}</bdi>
                  </td>
                  <td className="tabular-nums" data-label={ar ? 'استلم الملف' : 'Folder received'}>
                    <bdi>{entry.folderReceivedOn ?? '—'}</bdi>
                  </td>
                  <td
                    className="tabular-nums"
                    data-label={ar ? 'استلم جزء القرآن' : 'Qur’an juz’ received'}
                  >
                    <bdi>{entry.quranJuzReceivedOn ?? '—'}</bdi>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">{ar ? 'لا يوجد' : 'None'}</p>
        )}
      </section>
      {flagsUserId && (
        <StudentFlags
          key={`${flagsUserId}:${student.studentId}:${profileRefresh}`}
          studentId={student.studentId}
          userId={flagsUserId}
          ar={ar}
        />
      )}
    </div>
  )
}

const maximumBirthYear = new Date().getFullYear()

function TeacherStudentForm({
  student,
  userId,
  offline,
  disabled,
  saveStudentProfile,
  cancel,
}: {
  userId: string
  offline: boolean
  student: NeonRosterStudent
  disabled: boolean
  saveStudentProfile: SaveStudentProfile
  cancel: () => void
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const birthYearInput = useRef<HTMLInputElement>(null)
  const birthYearRangeError = bilingual(language, {
    en: `Enter a birth year between 1900 and ${maximumBirthYear}.`,
    ar: `أدخل سنة ميلاد بين 1900 و${maximumBirthYear}.`,
  })
  const [expected] = useState(() => ({
    firstName: student.firstName ?? student.name,
    lastName: student.lastName ?? '',
    group: student.group,
    whatsapp: student.whatsapp ?? null,
    ...studentContactPhoneValues(student),
    location: student.location ?? null,
    birthYear: student.birthYear ?? null,
  }))
  const [firstName, setFirstName] = useState(student.firstName ?? student.name)
  const [lastName, setLastName] = useState(student.lastName ?? '')
  const group = student.group
  const [primaryPhone, setPrimaryPhone] = useState<PhoneField | null>(
    () => studentPhoneRows(student).find((row) => row.primary)?.field ?? null,
  )
  const [contactPhones, setContactPhones] = useState(() => studentPhoneDraft(student))
  const [location, setLocation] = useState(student.location ?? '')
  const [birthYear, setBirthYear] = useState(student.birthYear?.toString() ?? '')
  const firstNameField = useRef<HTMLInputElement>(null)
  const suggestions = useStudentNameSuggestions(userId, firstNameField, 250)
  const [saving, setSaving] = useState(false)
  const busy = saving || suggestions.checking
  const [error, setError] = useState('')
  const [duplicate, setDuplicate] =
    useState<Exclude<Awaited<ReturnType<SaveStudentProfile>>, boolean>>()
  const [reviewedName, setReviewedName] = useState('')
  const name = JSON.stringify([firstName.trim(), lastName.trim()])
  const changedName =
    firstName.trim() !== expected.firstName || lastName.trim() !== expected.lastName
  const candidates =
    (reviewedName === name ? duplicate?.issue.duplicateCandidates : undefined) ?? []
  const saveError = ar ? 'تعذّر الحفظ. حاول مجدداً.' : 'Could not save. Please try again.'
  function submit(allowDuplicate = false) {
    if (disabled || busy) return
    const trimmedBirthYear = birthYear.trim()
    if (
      !isNumericValueInRange(trimmedBirthYear, {
        mode: 'integer',
        min: 1900,
        max: maximumBirthYear,
      })
    ) {
      setError(birthYearRangeError)
      birthYearInput.current?.focus()
      return
    }
    const input = teacherStudentUpdateSchema.safeParse({
      studentId: student.studentId,
      firstName,
      lastName,
      group,
      whatsapp: studentPrimaryPhone(contactPhones, primaryPhone),
      ...studentPhoneSaveValues(contactPhones, primaryPhone, student),
      location: location.trim() || null,
      birthYear: trimmedBirthYear ? Number(trimmedBirthYear) : null,
      expected,
      allowDuplicate: allowDuplicate || undefined,
    })
    if (!input.success) {
      setError(ar ? 'تحقق من المعلومات' : 'Check the entered information')
      return
    }
    setError('')
    const { studentId, firstName: first, lastName: last } = input.data
    void suggestions.check(
      !offline && changedName && !allowDuplicate && { studentId, firstName: first, lastName: last },
      () => {
        setSaving(true)
        void saveStudentProfile(input.data, duplicate?.id)
          .then((result) => {
            if (typeof result === 'object') {
              setDuplicate(result)
              setReviewedName(name)
              setError(studentNameErrorMessage(result.issue.error, ar))
            } else if (result) cancel()
            else setError(saveError)
          })
          .catch(() => setError(saveError))
          .finally(() => setSaving(false))
      },
    )
  }
  function cancelEdit() {
    if (!duplicate) {
      cancel()
      return
    }
    setSaving(true)
    void saveStudentProfile(
      teacherStudentUpdateSchema.parse({ ...expected, studentId: student.studentId, expected }),
      duplicate.id,
    )
      .then((result) => {
        if (result === true) cancel()
        else setError(saveError)
      })
      .catch(() => setError(saveError))
      .finally(() => setSaving(false))
  }
  return (
    <form
      className="role-editor teacher-student-form"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <div className="student-personal-fields">
        <h2>{ar ? 'البيانات الشخصية' : 'Personal details'}</h2>
        <div className="role-fields">
          <label>
            {ar ? '\u0627\u0644\u0627\u0633\u0645 \u0627\u0644\u0623\u0648\u0644' : 'First name'}
            <input
              readOnly={busy}
              placeholder={ar ? 'أدخل الاسم الأول' : 'Enter first name'}
              required
              maxLength={200}
              dir="auto"
              value={firstName}
              ref={firstNameField}
              onChange={(e) => setFirstName(e.target.value)}
            />
          </label>
          <label>
            {ar ? '\u0627\u0633\u0645 \u0627\u0644\u0639\u0627\u0626\u0644\u0629' : 'Last name'}
            <input
              aria-label={ar ? 'اسم العائلة' : 'Last name'}
              readOnly={busy}
              placeholder={ar ? 'أدخل اسم العائلة' : 'Enter last name'}
              maxLength={200}
              dir="auto"
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
            />
            {changedName && !offline && (
              <StudentNameHint
                userId={userId}
                firstName={firstName}
                lastName={lastName}
                studentId={student.studentId}
              />
            )}
          </label>
          <label>
            {ar ? '\u0627\u0644\u0645\u0646\u0637\u0642\u0629' : 'Location'}
            <input
              readOnly={busy}
              placeholder={ar ? 'المدينة أو الحي' : 'City / area'}
              maxLength={200}
              dir="auto"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
            />
          </label>
          <NumericField
            readOnly={busy}
            ref={birthYearInput}
            label={bilingual(language, { en: 'Birth year', ar: 'سنة الميلاد' })}
            placeholder="2012"
            min={1900}
            max={maximumBirthYear}
            rangeError={birthYearRangeError}
            value={birthYear}
            onChange={(e) => setBirthYear(e.target.value)}
          />
        </div>
      </div>
      <StudentContactPhones
        quickEdit
        phones={contactPhones}
        preferred={primaryPhone}
        onPrimaryChange={setPrimaryPhone}
        onChange={setContactPhones}
        ar={ar}
        readOnly={disabled || busy}
      />
      {error && <p role="alert">{error}</p>}
      <StudentDuplicateWarning
        candidates={candidates}
        confirm={
          reviewedName === name && hasActiveDuplicate(duplicate?.issue)
            ? () => submit(true)
            : undefined
        }
        disabled={disabled || busy}
        rename
      />
      <button className="primary" disabled={disabled || busy}>
        {ar ? 'حفظ التغييرات' : 'Save changes'}
      </button>
      <button className="secondary" type="button" disabled={busy} onClick={cancelEdit}>
        {ar ? '\u0625\u0644\u063a\u0627\u0621' : 'Cancel'}
      </button>
      {suggestions.dialog}
    </form>
  )
}
