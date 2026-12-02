import { WorkspaceBackButton } from './WorkspaceBackButton'
import { Copy } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { z } from 'zod'
import { NeonRequestError, request } from './neon'
import {
  invitationMessage,
  invitationRequestSchema,
  invitationResponseSchema,
} from '../shared/invitations'
import type { StudentNameIssue } from '../shared/neon'
import { hasActiveDuplicate, studentNameErrorMessage } from './studentNameErrors'
import { StudentDuplicateWarning, type StudentDuplicatePreview } from './StudentDuplicateWarning'
import { pointDigits } from './pointPages'

const personSchema = invitationRequestSchema.shape.people.element
type Person = z.infer<typeof personSchema>
type Invitation = z.infer<typeof invitationResponseSchema>['invitations'][number]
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
  inactiveMatches: (
    firstName: string,
    lastName: string,
    studentId: string | null,
  ) => StudentDuplicatePreview[]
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
  const fatherField = useRef<HTMLInputElement>(null)
  const birthYearField = useRef<HTMLInputElement>(null)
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
  function resetNameDetails() {
    setNameError(undefined)
    setNameIssue(undefined)
    setRequirement(undefined)
    setFatherName('')
    setBirthYear('')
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
    if (!ready) return
    const person = personSchema.safeParse({
      firstName,
      lastName,
      role,
      phone,
      phoneConfirmed: confirmed,
      fatherName: needsFather && fatherName.trim() ? fatherName : undefined,
      birthYear: role === 'student' && validYear ? year : undefined,
      allowDuplicate: allowDuplicate || undefined,
    })
    if (person.success) void submit(person.data)
    else setPhoneError(true)
  }
  if (state.kind === 'done') {
    return (
      <div className="invite-result">
        <h3 className="text-lg font-semibold">{ar ? 'تم إنشاء الحساب' : 'Account created'}</h3>
        <p className="muted">
          {ar
            ? 'أرسل الرسالة إلى صاحب الحساب بشكل خاص. ستختفي كلمة المرور عند مغادرة هذه الصفحة.'
            : 'Send this message privately to the account holder. The password disappears when you leave this page.'}
        </p>
        <CopyableInvitation invitation={state.invitation} ar={ar}>
          <WorkspaceBackButton label={backLabel} onClick={done} />
        </CopyableInvitation>
      </div>
    )
  }
  return (
    <div className="role-editor">
      {state.kind === 'editing' && (
        <div className="role-fields">
          <label>
            {ar ? 'الاسم الأول' : 'First name'}
            <input
              dir="auto"
              maxLength={49}
              value={firstName}
              onChange={(e) => {
                setFirstName(e.target.value)
                resetNameDetails()
              }}
            />
          </label>
          <label>
            {ar ? 'اسم العائلة' : 'Last name'}
            <input
              dir="auto"
              maxLength={49}
              value={lastName}
              onChange={(e) => {
                setLastName(e.target.value)
                resetNameDetails()
              }}
            />
          </label>
          {needsFather && (
            <label>
              {ar ? 'اسم الأب' : 'Father’s name'}
              <input
                ref={fatherField}
                required
                dir="auto"
                maxLength={200}
                value={fatherName}
                onChange={(e) => {
                  setFatherName(e.target.value)
                  setRequirement('father')
                  setNameError(undefined)
                }}
              />
            </label>
          )}
          {needsBirthYear && (
            <label>
              {ar ? 'سنة الميلاد' : 'Birth year'}
              <input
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
                resetNameDetails()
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
            disabled={
              !ready || (needsFather && !fatherName.trim()) || (needsBirthYear && !validYear)
            }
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
        </div>
      )}
      {state.kind === 'editing' && role === 'student' && (
        <StudentDuplicateWarning
          candidates={nameIssue?.duplicateCandidates ?? inactiveMatches(firstName, lastName, null)}
          confirm={hasActiveDuplicate(nameIssue) ? () => submitDraft(true) : undefined}
          disabled={!ready}
        />
      )}
      {state.kind === 'sending' && (
        <p role="status">{ar ? 'جارٍ إنشاء الحساب…' : 'Creating account…'}</p>
      )}
      {state.kind === 'uncertain' && (
        <>
          <p role="alert">
            {ar
              ? 'تعذر تأكيد النتيجة. ربما أُنشئ الحساب. عد إلى الحسابات وتحقق منه قبل المحاولة مجدداً، وأعد تعيين كلمة المرور عند الحاجة.'
              : 'The result could not be confirmed. The account may have been created. Return to Accounts and check before trying again. Reset the password if needed.'}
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
    </div>
  )
}

export function CopyableInvitation({
  invitation,
  ar,
  children,
}: {
  invitation: Invitation
  ar: boolean
  children?: ReactNode
}) {
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'manual'>('idle')
  const messageField = useRef<HTMLTextAreaElement>(null)
  const text = invitationMessage(invitation, ar, window.location.origin)
  async function copyMessage() {
    try {
      await navigator.clipboard.writeText(text)
      setCopyStatus('copied')
    } catch {
      const field = messageField.current
      if (!field) return
      field.focus({ preventScroll: true })
      field.select()
      setCopyStatus('manual')
    }
  }
  return (
    <div className="invite-result">
      <label>
        <span>
          <bdi>
            {invitation.firstName} {invitation.lastName}
          </bdi>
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
