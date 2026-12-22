import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import type { Enrollment, neonAdminBoardSchema } from '../shared/neon'
import { request } from './neon'
import { communityDiff } from './communityDiff'
import { internationalPhone } from './phoneFormat'

const group = z.object({
  id: z.string(),
  name: z.string(),
  phones: z.array(z.string()),
  hidden: z.number(),
  code: z
    .string()
    .regex(/^[\w-]{10,64}$/)
    .optional(),
})
const state = z.object({
  phase: z.enum(['off', 'pending', 'error', 'ready', 'expired', 'other']),
  generation: z.number().optional(),
  owner: z.boolean().optional(),
  fresh: z.boolean().optional(),
  updated: z.string().nullish(),
  mapping: z.record(z.string(), z.string()).optional(),
  qr: z.string().startsWith('data:image/png;base64,').nullish(),
  pairCode: z
    .string()
    .regex(/^[A-Za-z0-9]{8}$/)
    .nullish(),
  snapshot: z.object({ groups: z.array(group), unavailable: z.number().optional() }).nullish(),
})
type Props = {
  ar: boolean
  courseId: string
  userId: string
  students: z.infer<typeof neonAdminBoardSchema>['students']
  entries: Enrollment[]
  catalog: Map<string, string>
}
export function Community(props: Props) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="secondary" onClick={() => setOpen(true)}>
        {props.ar ? 'واتساب' : 'WhatsApp'}
      </button>
      {open && <Comparison {...props} close={() => setOpen(false)} />}
    </>
  )
}

function Comparison({
  ar,
  courseId,
  userId,
  students,
  entries,
  catalog,
  close,
}: Props & { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [data, setData] = useState<z.infer<typeof state>>()
  const [selected, select] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [byNumber, setByNumber] = useState(false)
  const [phone, setPhone] = useState('')
  const t = (en: string, arabic: string) => (ar ? arabic : en)
  const groups = data?.snapshot?.groups ?? []
  const current = groups.find((g) => g.id === selected) ?? groups[0]
  const mapping = current
    ? (data?.mapping?.[current.id] ?? (current === groups[0] ? 'all' : ''))
    : ''
  const expected = new Set(
    entries
      .filter((e) => e.active && (mapping === 'all' || e.groupId === mapping))
      .map((e) => e.studentId),
  )
  const diff = communityDiff(students, expected, current?.phones ?? [])
  const pending = data?.phase === 'pending'
  const failed = t(
    'Unable to update. Check the connection and reopen.',
    'تعذر التحديث. تحقق من الاتصال وأعد الفتح.',
  )
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  const polling = !data || pending
  useEffect(() => {
    if (!polling) return
    let cancelled = false
    let timer: number
    async function poll() {
      try {
        const result = state.parse(
          await request('/api/admin/whatsapp', userId, { courseId, action: 'status' }),
        )
        if (cancelled) return
        setData(result)
        if (result.phase === 'pending') timer = window.setTimeout(poll, 4000)
      } catch {
        if (!cancelled) {
          setData((previous) => (previous ? { ...previous, qr: null, pairCode: null } : previous))
          setNotice(failed)
        }
      }
    }
    void poll()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [courseId, userId, failed, polling])
  async function act(action: string, roster?: string) {
    const number = action === 'pair-code' ? internationalPhone(phone) : null
    if (action === 'pair-code' && !number) {
      setNotice(
        t(
          'Enter a mobile number with its country code or a Syrian 09 number.',
          'أدخل الرقم مع رمز الدولة أو رقماً سورياً يبدأ بـ 09.',
        ),
      )
      return
    }
    setBusy(true)
    setNotice('')
    try {
      setData(
        state.parse(
          await request('/api/admin/whatsapp', userId, {
            courseId,
            action,
            generation: data?.generation,
            group: current?.id,
            roster,
            phone: number?.slice(1),
          }),
        ),
      )
      setPhone('')
    } catch {
      setNotice(failed)
    } finally {
      setBusy(false)
    }
  }
  async function copy(name: string) {
    const url = 'https://chat.whatsapp.com/' + current.code
    try {
      await navigator.clipboard.writeText(
        t(
          'Hello ' + name + ', please join ' + current.name + ' on WhatsApp.',
          'السلام عليكم ورحمة الله وبركاته\nأهلاً وسهلاً بكم، نرجو انضمام ' +
            name +
            ' إلى ' +
            current.name +
            ' على واتساب.',
        ) +
          '\n' +
          url,
      )
      setNotice(t('Invitation copied', 'تم نسخ الدعوة'))
    } catch {
      setNotice(t('Clipboard unavailable', 'تعذر النسخ'))
    }
  }
  return (
    <dialog
      ref={ref}
      onCancel={close}
      className="grade-dialog m-auto w-[min(96vw,62rem)] max-w-full rounded-xl p-4 [overflow-wrap:anywhere]"
    >
      <div className="flex items-center justify-between gap-3">
        <h2>{t('WhatsApp membership', 'عضوية واتساب')}</h2>
        <button className="secondary" type="button" onClick={close}>
          {t('Close', 'إغلاق')}
        </button>
      </div>
      <p role="status">{notice || (!data ? t('Loading…', 'جار التحميل…') : '')}</p>
      {data?.phase === 'other' && <p>{t('Linked to another course', 'مرتبط بدورة أخرى')}</p>}
      {data?.phase === 'off' && (
        <>
          <p>
            {t(
              'Unofficial linked device. Account restrictions are possible. Only link an authorized number.',
              'جهاز مرتبط غير رسمي. قد يتعرض الحساب للتقييد. اربط رقماً مصرحاً به فقط.',
            )}
          </p>
          {byNumber ? (
            <form
              className="grid gap-3"
              onSubmit={(event) => {
                event.preventDefault()
                void act('pair-code')
              }}
            >
              <label>
                {t('WhatsApp phone number', 'رقم هاتف واتساب')}
                <input
                  dir="ltr"
                  type="tel"
                  inputMode="tel"
                  autoComplete="off"
                  maxLength={40}
                  required
                  value={phone}
                  placeholder="+963 9XX XXX XXX"
                  onChange={(event) => setPhone(event.target.value)}
                />
              </label>
              <button type="submit" disabled={busy}>
                {t('Get pairing code', 'طلب رمز الربط')}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => {
                  setByNumber(false)
                  setPhone('')
                  setNotice('')
                }}
              >
                {t('Back', 'رجوع')}
              </button>
            </form>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => setByNumber(true)}>
                {t('Link with phone number', 'الربط برقم الهاتف')}
              </button>
              <button
                disabled={busy}
                className="secondary"
                type="button"
                onClick={() => void act('pair')}
              >
                {t('Scan QR code', 'مسح رمز QR')}
              </button>
            </div>
          )}
        </>
      )}
      {data?.pairCode && (
        <div>
          <p dir="ltr" className="my-4 text-center font-mono text-3xl font-bold tracking-widest">
            {data.pairCode.slice(0, 4)}–{data.pairCode.slice(4)}
          </p>
          <p>
            {t(
              'In WhatsApp, open Linked devices → Link a device → Link with phone number instead. Enter this code there. Never share it.',
              'في واتساب افتح الأجهزة المرتبطة ← ربط جهاز ← الربط برقم الهاتف بدلاً من ذلك. أدخل الرمز هناك ولا تشاركه مع أحد.',
            )}
          </p>
        </div>
      )}
      {pending && !data?.pairCode && !data?.qr && (
        <p>{t('Waiting for worker or cooldown…', 'بانتظار الاتصال أو انتهاء مهلة الطلبات…')}</p>
      )}
      {data?.qr && (
        <img
          className="mx-auto max-w-full"
          src={data.qr}
          alt={t('Scan in WhatsApp Linked devices', 'امسح الرمز من الأجهزة المرتبطة في واتساب')}
        />
      )}
      {data?.phase === 'ready' && !data.snapshot && (
        <p>
          {t(
            'Phone linked. Refresh membership to load your Community.',
            'تم ربط الهاتف. اضغط على تحديث العضوية لتحميل المجتمع.',
          )}
        </p>
      )}
      {(data?.phase === 'error' || data?.phase === 'expired') && (
        <p>
          {t(
            'Read or pairing failed. Check access or disconnect and pair again.',
            'تعذرت القراءة أو الربط. تحقق من الصلاحيات أو أعد الربط.',
          )}
        </p>
      )}
      {data?.updated && (
        <p>
          {t('Last checked', 'آخر تحقق')} ·{' '}
          {new Date(data.updated).toLocaleString(ar ? 'ar' : 'en')}{' '}
          {!data.fresh && t('· Outdated', '· قديم')}
        </p>
      )}
      {data?.owner && data.phase !== 'off' && (
        <div className="flex flex-wrap gap-2">
          {!pending && !data.fresh && data.phase !== 'expired' && (
            <button type="button" disabled={busy} onClick={() => void act('sync')}>
              {t('Refresh membership', 'تحديث العضوية')}
            </button>
          )}
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  t(
                    'Clear cached members and links? Also unlink the device on your phone.',
                    'مسح الأعضاء والروابط المخزنة؟ ألغِ ارتباط الجهاز من هاتفك أيضاً.',
                  ),
                )
              )
                void act('disconnect')
            }}
          >
            {t('Disconnect / switch phone', 'فصل أو تغيير الهاتف')}
          </button>
        </div>
      )}
      {!!data?.snapshot?.unavailable && (
        <p>
          {t('Groups without accessible membership', 'مجموعات تعذر الوصول إلى أعضائها')} ·{' '}
          {data.snapshot.unavailable}
        </p>
      )}
      {current && (
        <>
          <div className="my-4 grid gap-3 sm:grid-cols-2">
            <label>
              {t('WhatsApp group', 'مجموعة واتساب')}
              <select
                className="w-full"
                value={current.id}
                onChange={(e) => {
                  select(e.target.value)
                  setNotice('')
                }}
              >
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('Compare with', 'المقارنة مع')}
              <select
                className="w-full"
                disabled={busy || pending || !data?.owner || current === groups[0]}
                value={mapping}
                onChange={(e) => void act('map', e.target.value)}
              >
                <option disabled value="">
                  {t('Choose a halaqa', 'اختر حلقة')}
                </option>
                <option value="all">{t('Entire course', 'كل الدورة')}</option>
                {[...catalog].map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {current.hidden > 0 && (
            <p>
              {t(
                'Hidden participants. Missing matches are uncertain.',
                'أعضاء مخفيون، نتائج المطابقة غير مؤكدة.',
              )}{' '}
              ({current.hidden})
            </p>
          )}
          {mapping && (mapping === 'all' || catalog.has(mapping)) && (
            <>
              <p>
                {t('Matched contacts', 'جهات اتصال مطابقة')} · {diff.matched.length} /{' '}
                {expected.size}
              </p>
              {data?.owner && data.fresh && !current.code && (
                <button
                  type="button"
                  className="secondary"
                  disabled={pending || busy}
                  onClick={() => void act('invite')}
                >
                  {t('Fetch current invite link', 'جلب رابط الدعوة الحالي')}
                </button>
              )}
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <section>
                  <h3>
                    {t('No WhatsApp match', 'بلا تطابق في واتساب')} · {diff.missing.length}
                  </h3>
                  {diff.missing.map((s) => (
                    <div
                      key={s.studentId}
                      className="flex flex-wrap items-center justify-between gap-2 border-b py-2"
                    >
                      {s.name}
                      {current.code && data?.fresh && (
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => void copy(s.name)}
                        >
                          {t('Copy invitation', 'نسخ الدعوة')}
                        </button>
                      )}
                    </div>
                  ))}
                </section>
                <section>
                  <h3>
                    {t('Outside this roster', 'خارج هذه القائمة')} · {diff.extra.length}
                  </h3>
                  {diff.extra.map((item) => (
                    <div key={item.number} className="border-b py-2">
                      <bdi dir="ltr">{item.number}</bdi> ·{' '}
                      {item.names.join('، ') || t('Unknown number', 'رقم غير مسجل')}
                    </div>
                  ))}
                </section>
              </div>
              <details className="my-4">
                <summary>
                  {t('Shared or missing numbers', 'أرقام مشتركة أو مفقودة')} · {diff.review.length}
                </summary>
                {diff.review.map((s) => (
                  <p key={s.studentId}>{s.name}</p>
                ))}
              </details>
            </>
          )}
        </>
      )}
    </dialog>
  )
}
