import { Check, Copy, UserRoundPlus } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import {
  offlineProfileOperationSchema,
  offlineStudentOutcomeSchema,
} from '../shared/offlineStudent'
import { attendanceStudentName, studentDisplayName } from './studentSearch'
import { recentAttendance, countAttendance } from './workspaceStudentSearch'
import { useAttendanceSearch } from './useAttendanceSearch'
import { useLanguage } from './useLanguage'
import { localGrant } from './offlineAccess'
import { useQueryState, attendanceToday } from './queryState'
import { projectEvents } from '../shared/ledger'
import { effectiveAttendance } from '../shared/effectiveAttendance'
import { writeClipboard } from './clipboard'
import type { Contact } from './communityDiff'
import { request, getNotebookView, type NotebookView } from './neon'
import { PhoneNumber } from './PhoneNumber'
import { internationalPhone } from './phoneFormat'

import { z } from 'zod'
import { studentContactPhoneSchema } from '../shared/neon'
import { saveEnrollmentGroups } from './rosterGroupCatalog'

const directorySchema = z.object({
  students: z.array(
    studentContactPhoneSchema.extend({
      studentId: z.uuid(),
      name: z.string(),
      nameQualifier: z.string().nullable(),
      groupName: z.string(),
      whatsapp: z.string().nullable(),
      enrolled: z.boolean(),
      enrollmentId: z.uuid().nullable(),
      groupId: z.uuid().nullable(),
    }),
  ),
  groups: z.array(z.object({ id: z.uuid(), name: z.string() })),
  account: z.email().nullable(),
})

type Props = {
  courseId: string
  extra: { number: string; names: string[] }[]
  candidates: Contact[]
  refresh?: () => void
  userId: string
  t: (en: string, ar: string) => string
}

function CopyPhone({ number, t }: { number: string; t: Props['t'] }) {
  const [result, setResult] = useState('')
  const copied = t('Copied', 'تم النسخ')
  const label = t('Copy number', 'نسخ الرقم')
  useEffect(() => {
    if (result !== copied) return
    const timer = window.setTimeout(() => setResult(''), 2000)
    return () => window.clearTimeout(timer)
  }, [result, copied])
  return (
    <>
      <button
        type="button"
        className="icon-button"
        title={result || label}
        aria-label={label + ' ' + number}
        onBlur={() => setResult('')}
        onClick={async () => {
          try {
            await writeClipboard(number)
            setResult(copied)
          } catch {
            setResult(t('Select the number to copy it manually.', 'حدّد الرقم لنسخه يدويًا.'))
          }
        }}
      >
        {result === copied ? (
          <Check size={16} aria-hidden="true" />
        ) : (
          <Copy size={16} aria-hidden="true" />
        )}
      </button>
      <span
        role="status"
        className={result === copied || !result ? 'sr-only' : 'order-last w-full'}
      >
        {result}
      </span>
    </>
  )
}

export function OutsideRoster({ courseId, extra, candidates, refresh, userId, t }: Props) {
  const [editing, edit] = useState('')
  const [notice, notify] = useState('')
  const [busy, setBusy] = useState(false)
  const assign = t('Assign to student', 'ربط بطالب')
  return (
    <section className="panel">
      <h3>
        {t('Outside this roster', 'خارج هذه القائمة')} · {extra.length}
      </h3>
      <div role="status">{notice}</div>
      {!extra.length && <p>{t('No extra numbers', 'لا توجد أرقام إضافية')}</p>}
      {extra.map(({ number, names }) => (
        <div key={number} className="wa-result py-2">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="min-w-0 flex-1 basis-40">
              <div className="flex flex-wrap items-center">
                <PhoneNumber value={number} part="dial" />
                <CopyPhone number={number} t={t} />
              </div>
              <div className="text-sm">
                {names.join('، ') || t('Unknown number', 'رقم غير مسجل')}
              </div>
            </div>
            {!names.length && refresh && internationalPhone(number) && (
              <button
                type="button"
                className="icon-button"
                title={assign}
                aria-label={assign + ' ' + number}
                aria-expanded={editing === number}
                disabled={busy}
                onClick={() => {
                  notify('')
                  edit(editing === number ? '' : number)
                }}
              >
                <UserRoundPlus size={18} aria-hidden="true" />
              </button>
            )}
          </div>
          {editing === number && !names.length && refresh && (
            <AssignContact
              {...{ courseId, candidates, number, userId, t, busy, setBusy, refresh }}
              close={(message) => {
                edit('')
                notify(message)
              }}
            />
          )}
        </div>
      ))}
    </section>
  )
}

function AssignContact({
  courseId,
  candidates,
  number,
  userId,
  t,
  busy,
  setBusy,
  refresh,
  close,
}: Pick<Props, 'courseId' | 'candidates' | 'userId' | 't'> & {
  number: string
  busy: boolean
  setBusy: (value: boolean) => void
  refresh: () => void
  close: (message: string) => void
}) {
  const [search, find] = useState('')
  const [id, select] = useState('')
  const [field, choose] = useState('')
  const [error, fail] = useState('')
  const [directory, setDirectory] = useState<z.infer<typeof directorySchema>>()
  const [group, setGroup] = useState('')
  const [google, setGoogle] = useState(false)
  const [attempt, retry] = useState(0)
  const [failed, setFailed] = useState(false)
  const [snapshot, setSnapshot] = useState<NotebookView>()
  const { language, t: translate } = useLanguage()
  const { waDate } = useQueryState()
  const date = waDate || attendanceToday()
  const loading = !directory && !failed
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void request(
      '/api/admin/whatsapp',
      userId,
      { action: 'directory', courseId },
      false,
      undefined,
      signal,
    )
      .then((data) => {
        if (!signal.aborted) setDirectory(directorySchema.parse(data))
      })
      .catch(() => {
        if (!signal.aborted) setFailed(true)
      })
    return () => controller.abort()
  }, [userId, courseId, attempt])
  useEffect(() => {
    const controller = new AbortController()
    void getNotebookView(userId, { kind: 'session', course: courseId, date }, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setSnapshot(data)
      })
      .catch(() => {
        /* Keep the directory searchable when attendance history is unavailable. */
      })
    return () => controller.abort()
  }, [userId, courseId, date])
  const { enrolled, unenrolled, records, regulars } = useMemo(() => {
    const roster = new Map(snapshot?.students.map((s) => [s.studentId, s]))
    const pool = new Map<string, Contact>(candidates.map((s) => [s.studentId, s]))
    const others: Contact[] = []
    for (const entry of directory?.students ?? []) {
      const profile = roster.get(entry.studentId)
      const row = { ...entry, firstName: profile?.firstName, lastName: profile?.lastName }
      if (entry.enrolled) pool.set(entry.studentId, row)
      else {
        pool.delete(entry.studentId)
        others.push(row)
      }
    }
    const enrolled = [...pool.values()]
    const entries = snapshot?.enrollments.filter((e) => e.courseId === courseId) ?? []
    const ids = new Set(entries.map((e) => e.id))
    const marks = projectEvents(snapshot?.events ?? []).attendance.filter(
      ({ value }) => value.enrollmentId && ids.has(value.enrollmentId),
    )
    const records = effectiveAttendance(
      recentAttendance(marks, date),
      entries,
      snapshot?.students ?? [],
    )
    const counts =
      snapshot?.focus?.kind === 'session' ? snapshot.focus.presentCountsByStudentId : undefined
    const projectedCounts = counts ? undefined : countAttendance(marks)
    const present = (id: string) => counts?.[id] ?? projectedCounts?.get(id)?.present ?? 0
    const collator = new Intl.Collator(language)
    const regulars = enrolled.toSorted(
      (a, b) =>
        present(b.studentId) - present(a.studentId) ||
        collator.compare(studentDisplayName(a), studentDisplayName(b)),
    )
    return { enrolled, unenrolled: others, records, regulars }
  }, [directory, candidates, snapshot, courseId, language, date])
  const account = snapshot?.teacher ?? localGrant(userId)?.account
  const scope = JSON.stringify([userId, account?.id, account?.role, 'attendance', courseId])
  const { matches, unenrolledMatches, learning } = useAttendanceSearch(
    enrolled,
    unenrolled,
    regulars,
    records,
    date,
    language,
    scope,
    search,
    true,
  )
  useLayoutEffect(() => {
    if (!id && search.trim())
      learning.observe([...matches, ...unenrolledMatches].map((s) => s.studentId))
  })
  const member = directory?.students.find((s) => s.studentId === id)
  const student = member ?? candidates.find((s) => s.studentId === id)
  const outside = member && (!member.enrolled || !candidates.some((s) => s.studentId === id))
  const enroll = outside && !member.enrolled
  const fields = [
    ['whatsapp', t('Primary WhatsApp', 'واتساب الأساسي')],
    ['personalPhone', t('Student', 'الطالب')],
    ['fatherPhone', t('Father', 'الأب')],
    ['motherPhone', t('Mother', 'الأم')],
    ['otherPhone', t('Other', 'آخر')],
  ] as const
  const available = fields.filter(([key]) => !student?.[key])
  const target = available.find(([key]) => key === field)?.[0]
  async function save() {
    if (busy || !student || !target) return
    setBusy(true)
    fail('')
    try {
      const operation = offlineProfileOperationSchema.parse({
        kind: 'profile-v1',
        id: crypto.randomUUID(),
        studentId: student.studentId,
        clientTime: new Date().toISOString(),
        expected: { [target]: null },
        changes: { [target]: number },
      })
      const result = offlineStudentOutcomeSchema.parse(
        await request('/api/student/sync', userId, { accountId: userId, operation }, false),
      )
      if (result.id !== operation.id) throw new Error()
      if (result.kind === 'conflict') {
        choose('')
        fail(
          t(
            'This field changed. Check the contact and choose an empty field.',
            'تغيّر هذا الحقل. راجع جهة الاتصال واختر حقلاً فارغاً.',
          ),
        )
        refresh()
        return
      }
      if (result.kind !== 'saved' || result.profile?.[target] !== number) throw new Error()
      const messages = [
        t('Number saved for ', 'تم حفظ الرقم للطالب ') + studentDisplayName(student),
      ]
      let canAssign = true
      if (enroll) {
        try {
          await request(
            '/api/admin/enrollments/membership',
            userId,
            {
              courseId,
              studentId: id,
              id: member.enrollmentId ?? crypto.randomUUID(),
              active: true,
            },
            false,
          )
          messages.push(t('Enrolled in course', 'تم التسجيل في الدورة'))
        } catch {
          messages.push(
            t(
              'Check enrollment in Courses. Group assignment skipped.',
              'تحقق من التسجيل في الدورات. لم تُعدّل المجموعة.',
            ),
          )
          canAssign = false
        }
      }
      if (canAssign && outside && group !== (member.groupId ?? '')) {
        try {
          await saveEnrollmentGroups(userId, courseId, [id], group || null)
          messages.push(t('Group updated', 'تم تحديث المجموعة'))
        } catch {
          messages.push(t('Check the group in Courses.', 'تحقق من المجموعة في الدورات.'))
        }
      }
      if (google && directory?.account) {
        try {
          z.object({ saved: z.literal(true) }).parse(
            await request(
              '/api/admin/google-contact',
              userId,
              { studentId: id, phone: number, account: directory.account },
              false,
            ),
          )
          messages.push(t('Google contact created', 'تم إنشاء جهة اتصال Google'))
        } catch {
          messages.push(
            t(
              'Could not confirm contact creation. Check Google Contacts.',
              'تعذّر تأكيد الإنشاء. تحقق من جهات اتصال Google.',
            ),
          )
        }
      }
      close(messages.join(' · '))
      refresh()
    } catch {
      fail(
        t(
          'Could not confirm the save. Check the student profile before retrying.',
          'تعذّر تأكيد الحفظ. تحقق من ملف الطالب قبل إعادة المحاولة.',
        ),
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <fieldset disabled={busy} className="wa-assign">
      <legend>{t('Assign to student', 'ربط بطالب')}</legend>
      {!student ? (
        <>
          <label>
            {translate('Find a student')}
            <input
              type="search"
              dir={search ? 'auto' : undefined}
              enterKeyHint="search"
              value={search}
              onChange={(e) => find(e.target.value)}
            />
          </label>
          {loading && <small role="status">{t('Loading students…', 'جار تحميل الطلاب…')}</small>}
          {failed && (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setFailed(false)
                retry((n) => n + 1)
              }}
            >
              {t('Retry loading the full register', 'إعادة تحميل سجل الطلاب')}
            </button>
          )}
          <div className="wa-candidates" key={search}>
            {!loading && !matches.length && !unenrolledMatches.length && (
              <p>{t('No matching students.', 'لا يوجد طلاب مطابقون.')}</p>
            )}
            {[
              { title: t('Enrolled', 'المسجلون'), rows: matches },
              { title: translate('Not enrolled'), rows: unenrolledMatches },
            ].map(
              ({ title, rows }) =>
                rows.length > 0 && (
                  <section key={title} aria-label={title} className="grid gap-1">
                    <h4>{title}</h4>
                    {rows.map((s) => (
                      <button
                        key={s.studentId}
                        type="button"
                        className="secondary"
                        onClick={() => {
                          select(s.studentId)
                          setGroup(
                            directory?.students.find((row) => row.studentId === s.studentId)
                              ?.groupId ?? '',
                          )
                          setGoogle(false)
                          learning.select(s.studentId)
                          choose('')
                          fail('')
                        }}
                      >
                        <bdi>{attendanceStudentName(s)}</bdi>
                        <small>{s.groupName || t('Unassigned', 'بلا حلقة')}</small>
                      </button>
                    ))}
                  </section>
                ),
            )}
          </div>
        </>
      ) : (
        <>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              select('')
              fail('')
            }}
          >
            <bdi>{studentDisplayName(student)}</bdi> ·{' '}
            {student.groupName || t('Unassigned', 'بلا حلقة')} · {t('Change', 'تغيير')}
          </button>
          {outside && directory && (
            <>
              {enroll && (
                <p>
                  {t(
                    'Saving will enroll this student in the selected course.',
                    'سيؤدي الحفظ إلى تسجيل الطالب في الدورة المحددة.',
                  )}
                </p>
              )}
              <label>
                {t('Course group', 'مجموعة الدورة')}
                <select value={group} onChange={(e) => setGroup(e.target.value)}>
                  <option value="">{t('Unassigned', 'بلا مجموعة')}</option>
                  {directory.groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          {available.length ? (
            <label>
              {t('Save number as', 'حفظ الرقم بصفة')}
              <select
                value={target ?? ''}
                onChange={(e) => {
                  choose(e.target.value)
                  fail('')
                }}
              >
                <option value="" disabled>
                  {t('Choose an empty field', 'اختر حقلاً فارغاً')}
                </option>
                {available.map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p>{t('All phone fields are in use.', 'جميع حقول الهاتف مستخدمة.')}</p>
          )}
        </>
      )}
      {student &&
        directory &&
        (directory.account ? (
          <label className="flex flex-row flex-wrap items-center gap-2">
            <input type="checkbox" checked={google} onChange={(e) => setGoogle(e.target.checked)} />
            {t('Create Google contact', 'إنشاء جهة اتصال Google')}{' '}
            <bdi className="break-all">{directory.account}</bdi>
          </label>
        ) : (
          <small>
            {t('Shared Google account is not connected.', 'حساب Google المشترك غير متصل.')}
          </small>
        ))}
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        {student && (
          <button
            className="primary"
            type="button"
            disabled={!target || loading}
            onClick={() => void save()}
          >
            {busy
              ? t('Saving…', 'جار الحفظ…')
              : enroll
                ? t('Save and enroll', 'حفظ وتسجيل')
                : t('Save number', 'حفظ الرقم')}
          </button>
        )}
        <button type="button" className="secondary" onClick={() => close('')}>
          {t('Cancel', 'إلغاء')}
        </button>
      </div>
    </fieldset>
  )
}
