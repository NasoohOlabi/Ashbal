import { Dialog } from '@base-ui/react/dialog'
import { Plus, Power, RadioTower, Smartphone, Unplug, X } from 'lucide-react'
import { useId, useRef } from 'react'
import { TestAction, TestPairing } from '../hotspot/TestPairing'
import { stationActivityTime } from '../qrStationTime'
import { useLanguage, type Language } from '../useLanguage'
import type { Change } from './changes'
import { noExpiry } from './identity'
import type { PeerActions, PeerView, ScanTotal } from './model'
import { maxPeers } from './transport'
import '../hotspot/hotspot.css'
import './peers.css'

const roles = {
  administrator: { en: 'Administrator', ar: 'مسؤول' },
  teacher: { en: 'Teacher', ar: 'معلّم' },
  student: { en: 'Student', ar: 'طالب' },
  station: { en: 'Station', ar: 'محطة' },
} satisfies Record<PeerView['role'], Record<Language, string>>

const phases = {
  pairing: { en: 'Pairing', ar: 'جارٍ الاقتران' },
  connected: { en: 'Connected', ar: 'متصل' },
  failed: { en: 'Disconnected', ar: 'غير متصل' },
}

const issues = {
  authorization: {
    en: 'Network access was denied. Check your access while online and try again.',
    ar: 'رُفض الوصول إلى الشبكة. تحقّق من صلاحية الوصول أثناء الاتصال بالإنترنت ثم حاول مجددًا.',
  },
  unavailable: {
    en: 'Could not prepare this device. Use a current browser and try again while online.',
    ar: 'تعذّر تجهيز هذا الجهاز. استخدم متصفحًا حديثًا وحاول مجددًا أثناء الاتصال بالإنترنت.',
  },
  pairing: {
    en: 'Could not pair. Check that both devices are on the same hotspot and try again.',
    ar: 'تعذّر الاقتران. تأكّد من اتصال الجهازين بنقطة الاتصال نفسها وحاول مجددًا.',
  },
  expired: {
    en: 'Network access expired. Reconnect the affected device to the internet to prepare it again.',
    ar: 'انتهت صلاحية الوصول إلى الشبكة. وصّل الجهاز المعني بالإنترنت لتجهيزه مجددًا.',
  },
  notebook: {
    en: 'The offline notebook is unavailable. Open it while online, then try again.',
    ar: 'دفتر العمل دون اتصال غير متاح. افتحه أثناء الاتصال بالإنترنت ثم حاول مجددًا.',
  },
} satisfies Record<NonNullable<PeerView['issue']>, Record<Language, string>>

const kinds = {
  attendance: { en: 'Attendance', ar: 'الحضور' },
  note: { en: 'Note', ar: 'ملاحظة' },
  profile: { en: 'Student information', ar: 'بيانات الطالب' },
  grade: { en: 'Grades', ar: 'الدرجات' },
}

type ProfileField = keyof Extract<Change, { kind: 'profile' }>['changes']
type GradeField = keyof Extract<Change, { kind: 'grade' }>['changes']

const fieldLabels = {
  firstName: { en: 'First name', ar: 'الاسم الأول' },
  lastName: { en: 'Last name', ar: 'اسم العائلة' },
  location: { en: 'Location', ar: 'مكان السكن' },
  birthYear: { en: 'Birth year', ar: 'سنة الميلاد' },
  whatsapp: { en: 'WhatsApp number', ar: 'رقم واتساب' },
  personalPhone: { en: 'Personal phone', ar: 'الهاتف الشخصي' },
  fatherPhone: { en: 'Father’s phone', ar: 'هاتف الأب' },
  motherPhone: { en: 'Mother’s phone', ar: 'هاتف الأم' },
  otherPhone: { en: 'Other phone', ar: 'هاتف آخر' },
  otherPhoneLabel: { en: 'Other phone label', ar: 'وصف الهاتف الآخر' },
  practical: { en: 'Practical', ar: 'عملي' },
  theory: { en: 'Theory', ar: 'نظري' },
  notes: { en: 'Grade notes', ar: 'ملاحظات الدرجات' },
} satisfies Record<ProfileField | GradeField, Record<Language, string>>

type Update = PeerView['updates'][number]
type PatchValue = string | number | null

function patchEntries(changes: Partial<Record<ProfileField | GradeField, PatchValue>>) {
  return Object.entries(changes) as [ProfileField | GradeField, PatchValue][]
}

function editTargets(change: Change): [target: string, value: PatchValue][] {
  switch (change.kind) {
    case 'attendance':
      return [[JSON.stringify([change.kind, change.enrollmentId, change.date]), change.status]]
    case 'note':
      return []
    case 'profile':
    case 'grade': {
      const record = change.kind === 'profile' ? change.studentId : change.enrollmentId
      return patchEntries(change.changes).map(([field, value]) => [
        JSON.stringify([change.kind, record, field]),
        value,
      ])
    }
  }
}

function competingTargets(updates: Update[]) {
  const targets = new Map<string, { authors: Set<string>; values: Set<PatchValue> }>()
  for (const { author, change } of updates) {
    for (const [target, value] of editTargets(change)) {
      let entry = targets.get(target)
      if (!entry) {
        entry = { authors: new Set(), values: new Set() }
        targets.set(target, entry)
      }
      entry.authors.add(author)
      entry.values.add(value)
    }
  }
  return new Set(
    [...targets]
      .filter(([, entry]) => entry.authors.size > 1 && entry.values.size > 1)
      .map(([key]) => key),
  )
}

const dayFormats = {
  en: new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' }),
  ar: new Intl.DateTimeFormat('ar-SY', { dateStyle: 'medium', timeZone: 'UTC' }),
}

function SessionDate({ date, language }: { date: string; language: Language }) {
  return <time dateTime={date}>{dayFormats[language].format(new Date(date))}</time>
}

function ChangeFields({ change, roster }: { change: Change; roster: PeerView['roster'] }) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const course =
    'enrollmentId' in change ? roster?.enrollments.get(change.enrollmentId)?.course : undefined
  const formatValue = (value: PatchValue) =>
    value === null || value === ''
      ? ar
        ? 'تمت الإزالة'
        : 'Cleared'
      : typeof value === 'number'
        ? value.toLocaleString(language)
        : value

  return (
    <dl className="peer-panel-fields">
      {course && (
        <div>
          <dt>{ar ? 'الدورة' : 'Course'}</dt>
          <dd>
            <bdi>{course}</bdi>
          </dd>
        </div>
      )}
      {'date' in change && (
        <div>
          <dt>{t('Date')}</dt>
          <dd>
            <SessionDate date={change.date} language={language} />
          </dd>
        </div>
      )}
      {change.kind === 'attendance' && (
        <div>
          <dt>{ar ? 'حالة الحضور' : 'Attendance status'}</dt>
          <dd>{t(change.status ?? 'Not marked')}</dd>
        </div>
      )}
      {change.kind === 'note' && (
        <>
          <div>
            <dt>{ar ? 'الوسوم' : 'Tags'}</dt>
            <dd>
              {change.tags.map((tag, index) => (
                <span key={index}>
                  {index > 0 && (ar ? '، ' : ', ')}
                  <bdi>{tag}</bdi>
                </span>
              ))}
            </dd>
          </div>
          <div className="peer-panel-field-wide">
            <dt>{t('Note')}</dt>
            <dd className="peer-panel-field-text" dir="auto">
              {change.text}
            </dd>
          </div>
        </>
      )}
      {(change.kind === 'profile' || change.kind === 'grade') &&
        patchEntries(change.changes).map(([field, value]) => (
          <div className={field === 'notes' ? 'peer-panel-field-wide' : undefined} key={field}>
            <dt>{fieldLabels[field][language]}</dt>
            <dd className="peer-panel-field-text" dir="auto">
              {formatValue(value)}
            </dd>
          </div>
        ))}
    </dl>
  )
}

function PendingUpdates({ updates, roster }: Pick<PeerView, 'updates' | 'roster'>) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const heading = useId()
  const conflicts = competingTargets(updates)
  // Author keys identify devices in the protocol. Display local numbers in their place.
  const authors = new Map(
    [...new Set(updates.map(({ author }) => author))].map((author, index) => [author, index + 1]),
  )

  return (
    <section className="peer-panel-section" aria-labelledby={heading}>
      <h3 id={heading}>
        {ar ? 'تغييرات معلّقة على أجهزة أخرى' : 'Pending changes from other devices'}
      </h3>
      <p className="muted">
        {ar
          ? 'هذه معاينة مؤقتة. يرفع كل جهاز تغييراته عند عودة الاتصال بالإنترنت.'
          : 'This is a live preview. Each device uploads its own changes when it reconnects to the internet.'}
      </p>
      {updates.length === 0 ? (
        <p className="muted">{ar ? 'لا توجد تغييرات واردة بعد.' : 'No incoming changes yet.'}</p>
      ) : (
        <ul className="peer-panel-updates">
          {updates.map(({ author, role, change }) => {
            const student = roster?.students.get(change.studentId)
            const device = authors.get(author)?.toLocaleString(language)
            const competing = editTargets(change).some(([target]) => conflicts.has(target))
            return (
              <li key={JSON.stringify([author, change.id])}>
                <div className="peer-panel-update-heading">
                  <strong>
                    <bdi>{student ?? (ar ? 'طالب غير معروف' : 'Unknown student')}</bdi>
                  </strong>
                  <span>{kinds[change.kind][language]}</span>
                </div>
                <div className="peer-panel-update-meta muted">
                  <span>
                    {ar ? `الجهاز المرسِل ${device}` : `Source device ${device}`} (
                    {roles[role][language]})
                  </span>
                  {change.review && (
                    <span className="peer-panel-review">
                      {ar ? 'يحتاج إلى مراجعة' : 'Needs review'}
                    </span>
                  )}
                  {competing && (
                    <span className="peer-panel-review">
                      {ar ? 'تعديلات متعارضة' : 'Competing edits'}
                    </span>
                  )}
                </div>
                <ChangeFields change={change} roster={roster} />
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

function ScanTotals({ totals, courses }: { totals: ScanTotal[]; courses?: Map<string, string> }) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const heading = useId()

  return (
    <section className="peer-panel-section peer-panel-totals" aria-labelledby={heading}>
      <h3 id={heading}>{ar ? 'إجمالي عمليات المسح المباشر' : 'Live scan totals'}</h3>
      {totals.length === 0 ? (
        <p className="muted">{ar ? 'لا توجد عمليات مسح بعد.' : 'No scans yet.'}</p>
      ) : (
        <table aria-labelledby={heading}>
          <thead>
            <tr>
              <th scope="col">{ar ? 'الدورة' : 'Course'}</th>
              <th scope="col" className="peer-panel-total-date">
                {ar ? 'التاريخ' : 'Date'}
              </th>
              <th scope="col">{ar ? 'فريدة' : 'Unique'}</th>
              <th scope="col">{ar ? 'مكرّرة' : 'Repeats'}</th>
            </tr>
          </thead>
          <tbody>
            {totals.map(({ courseId, date, unique, repeats }) => (
              <tr key={JSON.stringify([courseId, date])}>
                <th scope="row">
                  <bdi>
                    {courses?.get(courseId) ??
                      (courses ? courseId.slice(0, 8) : ar ? 'الدورة الحالية' : 'Current course')}
                  </bdi>
                  <span className="peer-panel-total-compact-date muted">
                    <SessionDate date={date} language={language} />
                  </span>
                </th>
                <td className="peer-panel-total-date">
                  <SessionDate date={date} language={language} />
                </td>
                <td>{unique.toLocaleString(language)}</td>
                <td>{repeats.toLocaleString(language)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}

function PeerDevices({ view, actions }: { view: PeerView; actions: PeerActions }) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const heading = useId()
  const hosting = view.mode === 'host'
  const occupied = view.devices.filter(({ phase }) => phase !== 'failed').length
  const full = occupied >= maxPeers
  const limit = maxPeers.toLocaleString(language)
  const add = ar ? 'إضافة جهاز' : 'Add device'

  return (
    <section className="peer-panel-section peer-panel-devices" aria-labelledby={heading}>
      <div className="peer-panel-section-heading">
        <h3 id={heading}>{ar ? 'الأجهزة' : 'Devices'}</h3>
        {hosting && (
          <TestAction
            icon={Plus}
            label={add}
            onClick={actions.add}
            disabled={view.busy || !!view.pairing || full}
          />
        )}
      </div>
      {hosting && (
        <p className="muted">
          {full
            ? ar
              ? `بلغت الشبكة حدّها الأقصى وهو ${limit} جهازًا. أزل جهازًا لإضافة آخر.`
              : `The ${limit}-device limit is reached. Remove a device to add another.`
            : view.devices.length === 0
              ? ar
                ? 'أضف جهازًا لإنشاء رمز الاقتران الأول.'
                : 'Add a device to create the first pairing code.'
              : ar
                ? `${occupied.toLocaleString(language)} من ${limit} أجهزة متصلة أو قيد الاقتران`
                : `${occupied} of ${limit} devices connected or pairing`}
        </p>
      )}
      {view.devices.length > 0 && (
        <ul className="hotspot-peer-list">
          {view.devices.map(({ slot, role, phase }) => {
            const number = slot.toLocaleString(language)
            const name = hosting
              ? ar
                ? `الجهاز ${number}`
                : `Device ${number}`
              : ar
                ? 'المضيف'
                : 'Host'
            return (
              <li key={slot}>
                <span>
                  {name}
                  {phase === 'connected' && role && (
                    <span className="peer-panel-device-role muted">{roles[role][language]}</span>
                  )}
                </span>
                <span className="hotspot-phase" data-phase={phase} role="status">
                  {phases[phase][language]}
                </span>
                {hosting && view.pairing?.slot !== slot && (
                  <TestAction
                    icon={Unplug}
                    label={ar ? `إزالة الجهاز ${number}` : `Remove device ${number}`}
                    onClick={() => actions.remove(slot)}
                  />
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

function PeerPairing({ view, actions }: { view: PeerView; actions: PeerActions }) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const { mode, pairing, busy } = view
  if (!pairing) return null

  if (mode === 'host') {
    return (
      <TestPairing
        key={pairing.slot}
        ar={ar}
        title={
          ar
            ? `إقران الجهاز ${pairing.slot.toLocaleString(language)}`
            : `Pair device ${pairing.slot}`
        }
        instruction={
          busy && pairing.code
            ? ar
              ? 'جارٍ التحقق من الجهاز الآخر…'
              : 'Verifying the other device…'
            : pairing.code
              ? ar
                ? 'على الجهاز الآخر، اختر الانضمام إلى الشبكة وامسح هذا الرمز. ثم امسح رمز الرد هنا.'
                : 'On the other device, choose Join network and scan this code. Then scan its reply here.'
              : ar
                ? 'جارٍ إنشاء رمز الاقتران…'
                : 'Creating pairing code…'
        }
        code={pairing.code}
        receive={pairing.code && !busy ? actions.receive : undefined}
        onCancel={() => actions.remove(pairing.slot)}
      />
    )
  }

  return (
    <TestPairing
      key={pairing.slot}
      ar={ar}
      title={ar ? 'الاقتران بالمضيف' : 'Pair with the host'}
      instruction={
        pairing.code
          ? ar
            ? 'اعرض رمز الرد على المضيف وانتظر تأكيد الاتصال.'
            : 'Show this reply code to the host and wait for confirmation.'
          : busy
            ? ar
              ? 'جارٍ إنشاء رمز الرد…'
              : 'Creating the reply code…'
            : ar
              ? 'امسح رمز الاقتران على جهاز المضيف أو الصقه هنا.'
              : 'Scan the pairing code on the host device or paste it here.'
      }
      code={pairing.code}
      receive={pairing.slot === 0 && !busy ? actions.receive : undefined}
      onCancel={actions.end}
    />
  )
}

export default function PeerPanel({
  view,
  actions,
  onClose,
}: {
  view: PeerView
  actions: PeerActions
  onClose: () => void
}) {
  const { language } = useLanguage()
  const closeButton = useRef<HTMLButtonElement>(null)
  const ar = language === 'ar'
  const hosting = view.mode === 'host'
  const active = view.mode !== 'idle'
  const staff = view.role === 'administrator' || view.role === 'teacher'
  const showTotals = view.role !== 'student'
  const hostLabel = ar ? 'استضافة الشبكة' : 'Host network'
  const joinLabel = ar ? 'الانضمام إلى الشبكة' : 'Join network'
  const closeLabel = ar ? 'إغلاق لوحة الشبكة' : 'Close network panel'
  const endLabel = hosting
    ? ar
      ? 'إنهاء الشبكة'
      : 'End network'
    : ar
      ? 'مغادرة الشبكة'
      : 'Leave network'

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="peer-panel-backdrop" />
        <Dialog.Popup
          className="panel peer-panel"
          dir={ar ? 'rtl' : 'ltr'}
          lang={language}
          initialFocus={closeButton}
        >
          <header className="peer-panel-header">
            <Dialog.Title className="peer-panel-title">
              {ar ? 'الشبكة المحلية' : 'Local network'}
            </Dialog.Title>
            <div className="hotspot-actions">
              {active && (
                <TestAction
                  icon={hosting ? Power : Unplug}
                  label={endLabel}
                  onClick={actions.end}
                />
              )}
              <Dialog.Close
                ref={closeButton}
                className="icon-button"
                aria-label={closeLabel}
                title={closeLabel}
              >
                <X size={20} aria-hidden />
              </Dialog.Close>
            </div>
          </header>
          <div className="peer-panel-body">
            {view.busy && !view.pairing && (
              <p className="muted" role="status">
                {ar ? 'جارٍ تجهيز هذا الجهاز…' : 'Preparing this device…'}
              </p>
            )}
            {view.issue && (
              <p className="hotspot-problem" role="alert">
                {issues[view.issue][language]}
              </p>
            )}
            {!active ? (
              <>
                <Dialog.Description className="muted">
                  {ar
                    ? view.role === 'student'
                      ? 'امسح رمز المضيف للانضمام.'
                      : 'تتصل أجهزة الموظفين المخوّلين والمحطات المرتبطة تلقائيًا عند فتحها على الشبكة نفسها بوجود الإنترنت. استخدم الرمز إذا تعذّر الاتصال التلقائي.'
                    : view.role === 'student'
                      ? 'Scan the host code to join.'
                      : 'Authorized staff and linked stations connect automatically when opened online on the same network. Use a code if automatic connection is unavailable.'}
                </Dialog.Description>
                <p className="muted">
                  {staff
                    ? ar
                      ? 'يحتفظ الموظفون المخوّلون بنسخ مؤقتة من الحضور والملاحظات وتعديلات بيانات الطلاب المعلّقة ويتبادلونها. الدرجات للمسؤولين فقط.'
                      : 'Authorized staff can temporarily store and relay pending attendance, notes and student profile edits. Only administrators share grades.'
                    : view.role === 'station'
                      ? ar
                        ? 'تشارك المحطة مؤشرات مشفّرة للمسح وتتلقى إجمالي الدورة فقط.'
                        : 'Stations send coded scan references and receive only their course totals.'
                      : ar
                        ? 'يتلقى هذا الجهاز إشعارات التحديث فقط.'
                        : 'This device receives refresh notifications only.'}
                </p>
                <ul className="peer-panel-choices">
                  {staff && (
                    <li>
                      <TestAction
                        icon={RadioTower}
                        label={hostLabel}
                        onClick={() => actions.start('host')}
                        disabled={view.busy}
                      />
                      <span aria-hidden>{hostLabel}</span>
                    </li>
                  )}
                  <li>
                    <TestAction
                      icon={Smartphone}
                      label={joinLabel}
                      onClick={() => actions.start('join')}
                      disabled={view.busy}
                    />
                    <span aria-hidden>{joinLabel}</span>
                  </li>
                </ul>
              </>
            ) : (
              <>
                <Dialog.Description className="muted">
                  {ar
                    ? 'وصّل الأجهزة بنقطة الاتصال نفسها. يمكنك إغلاق اللوحة مع إبقاء الشبكة متصلة.'
                    : 'Connect all devices to the same hotspot. You can close this panel and keep the network running.'}
                </Dialog.Description>
                {view.expiresAt === noExpiry ? (
                  <p className="muted">
                    {ar
                      ? 'هذا المتصفح موثوق دون اتصال. تُراجع الصلاحيات عند عودة الإنترنت.'
                      : 'This browser is trusted offline. Permissions are checked when the internet returns.'}
                  </p>
                ) : (
                  view.expiresAt !== undefined && (
                    <p className="muted">
                      {ar ? 'ينتهي إذن الشبكة في' : 'Network access expires'}{' '}
                      <time dateTime={new Date(view.expiresAt).toISOString()}>
                        {stationActivityTime[language].format(view.expiresAt)}
                      </time>
                    </p>
                  )
                )}
                <div className="peer-panel-network">
                  {(hosting || view.devices.length > 0) && (
                    <PeerDevices view={view} actions={actions} />
                  )}
                  {view.automatic && view.pairing ? (
                    <p role="status">{ar ? 'جارٍ الاتصال تلقائيًا…' : 'Connecting automatically…'}</p>
                  ) : (
                    <PeerPairing view={view} actions={actions} />
                  )}
                  {showTotals && (view.totals.length > 0 || !view.pairing) && (
                    <ScanTotals totals={view.totals} courses={view.roster?.courses} />
                  )}
                </div>
                {staff && <PendingUpdates updates={view.updates} roster={view.roster} />}
                {view.role === 'student' && (
                  <p className="muted">
                    {ar
                      ? 'عند عودة الاتصال بالإنترنت، افتح صفحة حضورك واضغط تحديث لعرض السجلات المحفوظة.'
                      : 'When internet access returns, open My attendance and select Refresh to see saved records.'}
                  </p>
                )}
              </>
            )}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
