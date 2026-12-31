import { Trash2 } from 'lucide-react'
import { useState } from 'react'
import { PhoneNumber } from './PhoneNumber'
import {
  phoneLabels,
  studentPhoneLabel,
  studentPhoneRows,
  studentPrimaryField,
  type ContactPhoneDraft,
  type StudentContactPhoneValues,
  type PhoneField,
} from './studentContactPhoneValues'

const sectionLabel = { en: 'Additional phone numbers', ar: 'أرقام هاتف إضافية' }

export function StudentContactPhones({
  phones,
  quickEdit = false,
  preferred,
  onChange,
  onPrimaryChange,
  ar,
  readOnly,
}: {
  phones: ContactPhoneDraft
  quickEdit?: boolean
  preferred: PhoneField | null
  onChange: (phones: ContactPhoneDraft) => void
  onPrimaryChange: (field: PhoneField) => void
  ar: boolean
  readOnly: boolean
}) {
  const language = ar ? 'ar' : 'en'
  const fields: PhoneField[] = [
    'unspecifiedPhone',
    'personalPhone',
    'motherPhone',
    'fatherPhone',
    'otherPhone',
  ]
  const [rows, setRows] = useState<PhoneField[]>(() => {
    const populated = fields.filter((field) => phones[field]?.trim())
    return populated.length ? populated : ['unspecifiedPhone']
  })
  const visibleRows = [
    ...rows,
    ...fields.filter((field) => phones[field]?.trim() && !rows.includes(field)),
  ]
  const selected = studentPrimaryField(phones, preferred)
  const removeLabel = ar ? 'حذف الرقم' : 'Remove number'
  const hint = (
    <p>
      {ar
        ? 'يُستخدم الرقم الأساسي لتسجيل الدخول والمراسلة.'
        : 'The primary number is used for sign-in and messaging.'}
    </p>
  )
  const singlePrimary =
    quickEdit && visibleRows.length === 1 && selected && phones[selected]?.trim()
  return (
    <fieldset className="student-contact-phones">
      <legend>
        {ar ? 'أرقام الهاتف' : 'Phone numbers'}
        {singlePrimary && <span>{ar ? 'أساسي' : 'Primary'}</span>}
      </legend>
      {!quickEdit && hint}
      <div className="student-contact-phones-body">
        {visibleRows.map((field) => (
          <div className="student-contact-phone-row" key={field}>
            <label>
              {ar ? 'صاحب الرقم' : 'Phone label'}
              <select
                value={field}
                disabled={readOnly}
                onChange={(event) => {
                  const next = fields.find((candidate) => candidate === event.target.value)
                  if (!next || next === field) return
                  onChange({
                    ...phones,
                    [next]: phones[field],
                    [field]: null,
                    ...(field === 'otherPhone' ? { otherPhoneLabel: null } : {}),
                  })
                  setRows(visibleRows.map((row) => (row === field ? next : row)))
                  if (selected === field) onPrimaryChange(next)
                }}
              >
                {fields.map((option) => (
                  <option
                    key={option}
                    value={option}
                    disabled={option !== field && visibleRows.includes(option)}
                  >
                    {phoneLabels[option][language]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {ar ? 'رقم الهاتف' : 'Phone number'}
              <input
                placeholder="09xx xxx xxx"
                type="tel"
                aria-label={(ar ? 'رقم الهاتف: ' : 'Phone number: ') + phoneLabels[field][language]}
                dir="ltr"
                maxLength={40}
                readOnly={readOnly}
                autoComplete="off"
                value={phones[field] ?? ''}
                onChange={(event) => {
                  const next = { ...phones, [field]: event.target.value }
                  if (!selected && event.target.value.trim()) onPrimaryChange(field)
                  else if (selected === field && !event.target.value.trim()) {
                    const fallback = studentPrimaryField(next, null)
                    if (fallback) onPrimaryChange(fallback)
                  }
                  onChange(next)
                }}
              />
            </label>
            {field === 'otherPhone' && (
              <label>
                {ar ? 'تسمية الرقم المخصصة' : 'Custom label'}
                <input
                  dir="auto"
                  maxLength={60}
                  readOnly={readOnly}
                  placeholder={ar ? 'مثلاً: المنزل، الأخت' : 'e.g. Home, Sister'}
                  value={phones.otherPhoneLabel ?? ''}
                  onChange={(event) => onChange({ ...phones, otherPhoneLabel: event.target.value })}
                />
              </label>
            )}
            {!singlePrimary && phones[field]?.trim() && (
              <label className="student-contact-primary">
                <input
                  type="radio"
                  name="student-primary-phone"
                  checked={selected === field}
                  aria-label={(ar ? 'الرقم الأساسي: ' : 'Primary: ') + phoneLabels[field][language]}
                  disabled={readOnly}
                  onChange={() => onPrimaryChange(field)}
                />
                {ar ? 'الرقم الأساسي' : 'Primary'}
              </label>
            )}
            <button
              className={quickEdit ? 'icon-button' : 'secondary'}
              title={quickEdit ? removeLabel : undefined}
              aria-label={quickEdit ? removeLabel : undefined}
              type="button"
              disabled={readOnly}
              onClick={() => {
                const next = {
                  ...phones,
                  [field]: null,
                  ...(field === 'otherPhone' ? { otherPhoneLabel: null } : {}),
                }
                const fallback = studentPrimaryField(next, null)
                if (selected === field && fallback) onPrimaryChange(fallback)
                onChange(next)
                setRows(visibleRows.filter((row) => row !== field))
              }}
            >
              {quickEdit ? <Trash2 size={18} aria-hidden /> : removeLabel}
            </button>
          </div>
        ))}
        {quickEdit && hint}
        {visibleRows.length < fields.length && (
          <button
            className="secondary"
            type="button"
            disabled={readOnly}
            onClick={() => {
              const next = fields.find((field) => !visibleRows.includes(field))
              if (next) setRows([...visibleRows, next])
            }}
          >
            {quickEdit && <span aria-hidden="true">＋ </span>}
            {ar ? 'إضافة رقم' : 'Add number'}
          </button>
        )}
      </div>
    </fieldset>
  )
}

export function StudentContactPhoneList({
  student,
  ar,
}: {
  student: StudentContactPhoneValues & { whatsapp?: string | null }
  ar: boolean
}) {
  const language = ar ? 'ar' : 'en'
  const contacts = studentPhoneRows(student).filter((row) => !student.whatsapp || !row.primary)
  if (!contacts.length) return null

  return (
    <dl className="student-detail-contact-phones" aria-label={sectionLabel[language]}>
      {contacts.map(({ field, value }) => (
        <div key={field}>
          <dt>
            <bdi>{studentPhoneLabel(student, field, ar)}</bdi>
          </dt>
          <dd>
            <PhoneNumber value={value} part="dial" />
          </dd>
        </div>
      ))}
    </dl>
  )
}
