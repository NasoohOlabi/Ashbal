import { WorkspaceBackButton } from './WorkspaceBackButton'
import { Copy, RefreshCw } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { z } from 'zod'
import { getNotebookView, NeonRequestError, request } from './neon'
import {
  invitationMessage,
  invitationRequestSchema,
  invitationResponseSchema,
} from '../shared/invitations'
import type { Course, StudentNameIssue } from '../shared/neon'
import { normalizeNameKey } from '../shared/studentNameKey'
import {
  hasActiveDuplicate,
  studentNameErrorMessage,
  type InactiveStudentMatches,
} from './studentNameErrors'
import { StudentDuplicateWarning } from './StudentDuplicateWarning'
import { StudentNameHint } from './StudentNameHint'
import { useStudentNameSuggestions } from './StudentNameSuggestions'
import { pointDigits } from './pointPages'

const personSchema = invitationRequestSchema.shape.people.element
type Person = z.infer<typeof personSchema>
export type Invitation = z.infer<typeof invitationResponseSchema>['invitations'][number]
type InviteState =
  | { kind: 'editing' }
  | { kind: 'sending' }
  | { kind: 'uncertain'; person: Person }
  | { kind: 'done'; invitation: Invitation }

export function InviteAccounts({
  userId,
  ar,
  done,
  onSendingChange,
  backLabel,
  inactiveMatches,
}: {
  userId: string
  ar: boolean
  done: () => void
  onSendingChange: (sending: boolean) => void
  backLabel: string
  inactiveMatches: InactiveStudentMatches
}) {
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [fatherName, setFatherName] = useState('')
  const [birthYear, setBirthYear] = useState('')
  const [nameIssue, setNameIssue] = useState<StudentNameIssue>()
  const [nameError, setNameError] = useState<StudentNameIssue['error']>()
  const [requirement, setRequirement] = useState<'father' | 'year'>()
  const [phone, setPhone] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [phoneError, setPhoneError] = useState(false)
  const [role, setRole] = useState<Person['role']>('teacher')
  const [state, setState] = useState<InviteState>({ kind: 'editing' })
  const sending = useRef(false)
  const requestId = useRef(crypto.randomUUID())
  const firstNameField = useRef<HTMLInputElement>(null)
  const fatherField = useRef<HTMLInputElement>(null)
  const birthYearField = useRef<HTMLInputElement>(null)
  const suggestions = useStudentNameSuggestions(userId, firstNameField)
  const fatherKey = normalizeNameKey(fatherName)
  const needsFather = role === 'student' && Boolean(requirement)
  const needsBirthYear = needsFather && requirement === 'year'
  const digits = pointDigits(birthYear.trim())
  const year = /^\d{4}$/.test(digits) ? Number(digits) : undefined
  const validYear = year !== undefined && personSchema.shape.birthYear.safeParse(year).success
  useEffect(() => {
    if (nameError === 'student_father_name_required') fatherField.current?.focus()
    if (nameError === 'student_birth_year_required' || nameError === 'student_name_duplicate')
      birthYearField.current?.focus()
  }, [nameError])
  function clearNameIssue() {
    setNameError(undefined)
    setNameIssue(undefined)
    setRequirement(undefined)
  }
  async function submit(person: Person) {
    if (sending.current) return
    sending.current = true
    onSendingChange(true)
    setState({ kind: 'sending' })
    try {
      const payload = invitationRequestSchema.parse({
        requestId: requestId.current,
        people: [person],
      })
      const result = invitationResponseSchema.parse(
        await request('/api/admin/accounts/invite', userId, payload),
      )
      const [invitation] = result.invitations
      if (!invitation || result.invitations.length !== 1) throw new Error('Unexpected response')
      setState({ kind: 'done', invitation })
    } catch (error) {
      if (error instanceof NeonRequestError && error.studentNameIssue) {
        setNameIssue(error.studentNameIssue)
        setNameError(error.studentNameIssue.error)
        if (error.studentNameIssue.error === 'student_father_name_required')
          setRequirement('father')
        if (
          error.studentNameIssue.error === 'student_birth_year_required' ||
          error.studentNameIssue.error === 'student_name_duplicate'
        )
          setRequirement('year')
        setState({ kind: 'editing' })
      } else setState({ kind: 'uncertain', person })
    } finally {
      sending.current = false
      onSendingChange(false)
    }
  }
  const ready = Boolean(firstName.trim() && lastName.trim() && confirmed)
  function submitDraft(allowDuplicate = false) {
    if (!ready || suggestions.checking) return
    const person = personSchema.safeParse({
      firstName,
      lastName,
      role,
      phone,
      phoneConfirmed: confirmed,
      fatherName: role === 'student' && fatherName.trim() ? fatherName : undefined,
      birthYear: role === 'student' && validYear ? year : undefined,
      allowDuplicate: allowDuplicate || undefined,
    })
    if (!person.success) {
      setPhoneError(true)
      return
    }
    const { firstName: first, lastName: last, fatherName: father } = person.data
    void suggestions.check(
      role === 'student' &&
        !allowDuplicate && { firstName: first, lastName: last, fatherName: father },
      () => void submit(person.data),
    )
  }
  if (state.kind === 'done') {
    return (
      <div className="invite-result">
        <h3 className="text-lg font-semibold">{ar ? 'تم إنشاء الحساب' : 'Account created'}</h3>
        <p className="muted">
          {ar
            ? 'أرسل الرابط إلى صاحب الحساب بشكل خاص. يمكن استخدامه مرة واحدة.'
            : 'Send the link privately to the account holder. It can be used once.'}
        </p>
        <CopyableInvitation invitation={state.invitation} ar={ar} userId={userId}>
          <WorkspaceBackButton label={backLabel} onClick={done} />
        </CopyableInvitation>
      </div>
    )
  }
  return (
    <div className="role-editor">
      {state.kind === 'editing' && (
        <fieldset className="role-fields" disabled={suggestions.checking}>
          <label>
            {ar ? 'الاسم الأول' : 'First name'}
            <input
              placeholder={ar ? 'أدخل الاسم الأول' : 'Enter first name'}
              ref={firstNameField}
              dir="auto"
              maxLength={49}
              value={firstName}
              onChange={(e) => {
                setFirstName(e.target.value)
                clearNameIssue()
              }}
            />
          </label>
          <label>
            {ar ? 'اسم العائلة' : 'Last name'}
            <input
              aria-label={ar ? 'اسم العائلة' : 'Last name'}
              placeholder={ar ? 'أدخل اسم العائلة' : 'Enter last name'}
              dir="auto"
              maxLength={49}
              value={lastName}
              onChange={(e) => {
                setLastName(e.target.value)
                clearNameIssue()
              }}
            />
            {role === 'student' && (
              <StudentNameHint
                userId={userId}
                firstName={firstName}
                lastName={lastName}
                fatherName={fatherName.trim() || undefined}
              />
            )}
          </label>
          {role === 'student' && (
            <label>
              {ar ? 'اسم الأب' : 'Father’s name'}
              <input
                placeholder={ar ? 'أدخل اسم الأب' : 'Enter father’s name'}
                ref={fatherField}
                required={needsFather}
                dir="auto"
                maxLength={200}
                value={fatherName}
                onChange={(e) => {
                  setFatherName(e.target.value)
                  if (normalizeNameKey(e.target.value) !== fatherKey) clearNameIssue()
                }}
              />
            </label>
          )}
          {needsBirthYear && (
            <label>
              {ar ? 'سنة الميلاد' : 'Birth year'}
              <input
                placeholder="2012"
                ref={birthYearField}
                required
                inputMode="numeric"
                maxLength={4}
                value={birthYear}
                onChange={(e) => {
                  setBirthYear(e.target.value)
                  setNameError(undefined)
                }}
                dir="ltr"
              />
            </label>
          )}
          <label>
            {ar ? 'الدور' : 'Role'}
            <select
              value={role}
              onChange={(e) => {
                setRole(personSchema.shape.role.parse(e.target.value))
                clearNameIssue()
                setFatherName('')
                setBirthYear('')
              }}
            >
              <option value="teacher">{ar ? 'معلم' : 'Teacher'}</option>
              <option value="student">{ar ? 'طالب' : 'Student'}</option>
              <option value="administrator">{ar ? 'مسؤول' : 'Administrator'}</option>
            </select>
          </label>
          <label>
            {ar ? 'رقم الهاتف' : 'Phone number'}
            <input
              placeholder="09xx xxx xxx"
              type="tel"
              dir="ltr"
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value)
                setConfirmed(false)
                setPhoneError(false)
              }}
            />
          </label>
          <button
            type="button"
            className="secondary"
            aria-pressed={confirmed}
            disabled={!phone.trim()}
            onClick={() => setConfirmed(true)}
          >
            {confirmed
              ? ar
                ? 'تم تأكيد رقم الهاتف'
                : 'Phone number confirmed'
              : ar
                ? 'أكد رقم الهاتف بعد السؤال مباشرة'
                : 'Confirm phone number after asking directly'}
          </button>
          <button
            type="button"
            className="primary"
            disabled={!ready || (needsFather && !fatherKey) || (needsBirthYear && !validYear)}
            onClick={() => submitDraft()}
          >
            {ar ? 'إنشاء حساب' : 'Create account'}
          </button>
          {nameError && <p role="alert">{studentNameErrorMessage(nameError, ar)}</p>}
          {phoneError && (
            <p role="alert">
              {ar
                ? 'أدخل رقم هاتف صحيحاً مع رمز البلد.'
                : 'Enter a valid phone number with country code.'}
            </p>
          )}
        </fieldset>
      )}
      {state.kind === 'editing' && role === 'student' && (
        <StudentDuplicateWarning
          candidates={
            nameIssue?.duplicateCandidates ?? inactiveMatches({ firstName, lastName, fatherName })
          }
          confirm={hasActiveDuplicate(nameIssue) ? () => submitDraft(true) : undefined}
          disabled={!ready || suggestions.checking}
        />
      )}
      {state.kind === 'sending' && (
        <p role="status">{ar ? 'جارٍ إنشاء الحساب…' : 'Creating account…'}</p>
      )}
      {state.kind === 'uncertain' && (
        <>
          <p role="alert">
            {ar
              ? 'تعذّر تأكيد النتيجة. أعد المحاولة بأمان لاستعادة رابط الدعوة.'
              : 'The result could not be confirmed. Retry safely to recover the invitation link.'}
          </p>
          <button type="button" className="secondary" onClick={() => void submit(state.person)}>
            {ar ? 'إعادة المحاولة بأمان' : 'Retry safely'}
          </button>
        </>
      )}
      {state.kind !== 'sending' && (
        <div className="role-actions">
          <WorkspaceBackButton label={backLabel} onClick={done} />
        </div>
      )}
      {suggestions.dialog}
    </div>
  )
}

export function CopyableInvitation({
  invitation,
  ar,
  userId,
  children,
}: {
  invitation: Invitation | { firstName: string; lastName: string; role: 'guardian'; code: string }
  ar: boolean
  userId?: string
  children?: ReactNode
}) {
  const courseCatalogUser = invitation.role === 'teacher' ? userId : undefined
  const retryLabel = ar ? 'إعادة تحميل الدورات' : 'Reload courses'
  const [courseCatalog, setCourseCatalog] = useState<Course[] | 'error'>()
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [courseId, setCourseId] = useState('')
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'manual'>('idle')
  const messageField = useRef<HTMLTextAreaElement>(null)
  const courses = Array.isArray(courseCatalog) ? courseCatalog : []
  const selectedCourse = courses.find((course) => course.id === courseId)
  const text = invitationMessage(invitation.code, ar, window.location.origin, selectedCourse?.id)

  useEffect(() => {
    if (!courseCatalogUser) return
    const controller = new AbortController()
    void getNotebookView(courseCatalogUser, { kind: 'catalog' }, controller.signal)
      .then(({ courses }) => {
        if (!controller.signal.aborted) setCourseCatalog(courses.filter((course) => course.open))
      })
      .catch(() => {
        if (!controller.signal.aborted) setCourseCatalog('error')
      })
    return () => controller.abort()
  }, [courseCatalogUser, loadAttempt])

  async function copyMessage() {
    try {
      await navigator.clipboard.writeText(text)
      if (messageField.current?.value === text) setCopyStatus('copied')
    } catch {
      const field = messageField.current
      if (!field || field.value !== text) return
      field.focus({ preventScroll: true })
      field.select()
      setCopyStatus('manual')
    }
  }
  return (
    <div className="invite-result">
      {courseCatalogUser && (
        <div className="space-y-2">
          <label className="max-w-xs">
            {ar ? 'الدورة الافتراضية' : 'Default course'}
            <select
              disabled={!Array.isArray(courseCatalog)}
              value={selectedCourse?.id ?? ''}
              onChange={(event) => {
                setCourseId(event.target.value)
                setCopyStatus('idle')
              }}
            >
              <option value="">{ar ? 'بلا تحديد دورة' : 'No course selected'}</option>
              {courses.map((course) => (
                <option key={course.id} value={course.id} dir="auto">
                  {course.name}
                </option>
              ))}
            </select>
          </label>
          {courseCatalog === undefined && (
            <p role="status">{ar ? 'جارٍ تحميل الدورات…' : 'Loading courses…'}</p>
          )}
          {courseCatalog === 'error' && (
            <div className="flex flex-wrap items-center gap-2">
              <p role="alert">{ar ? 'تعذّر تحميل الدورات.' : 'Could not load courses.'}</p>
              <button
                type="button"
                className="icon-button"
                aria-label={retryLabel}
                title={retryLabel}
                onClick={() => {
                  setCourseCatalog(undefined)
                  setLoadAttempt((attempt) => attempt + 1)
                }}
              >
                <RefreshCw size={20} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      )}
      <label>
        <span>
          <bdi>{[invitation.firstName, invitation.lastName].filter(Boolean).join(' ')}</bdi>
        </span>
        <textarea
          className="invite-message"
          ref={messageField}
          readOnly
          rows={7}
          dir={ar ? 'rtl' : 'ltr'}
          value={text}
        />
      </label>
      <p role="status" className="muted">
        {copyStatus === 'copied' && (ar ? 'تم نسخ الرسالة' : 'Message copied')}
        {copyStatus === 'manual' &&
          (ar
            ? 'تعذّر النسخ التلقائي. الرسالة محدّدة، انسخها يدوياً.'
            : 'Automatic copy failed. The message is selected. Copy it manually.')}
      </p>
      <div className="role-actions">
        <button
          type="button"
          className="primary inline-flex items-center gap-2"
          onClick={() => void copyMessage()}
        >
          <Copy size={16} aria-hidden="true" />
          {ar ? 'نسخ الرسالة' : 'Copy message'}
        </button>
        {children}
      </div>
    </div>
  )
}
