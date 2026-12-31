import { Button } from '@base-ui/react/button'
import { Dialog } from '@base-ui/react/dialog'
import { Copy, History, Link2, RefreshCw, RotateCcw, X, type LucideIcon } from 'lucide-react'
import QRCode from 'qrcode'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { z } from 'zod'
import { accountFetch } from './accountRequest'
import { writeClipboard } from './clipboard'
import { stationAddress, stationLinkCodeSchema } from './qrStationCredentials'
import { stationActivityTime } from './qrStationTime'

export const stationSessionsPath = '/api/attendance/qr/sessions'
export const stationIconButton = 'icon-button size-11 shrink-0'

export type StationDialogProps = {
  stationId: string
  name: string
  userId: string
  ar: boolean
}

export function StationDialog({
  ar,
  name,
  label,
  icon: Icon,
  disabled,
  children,
}: {
  ar: boolean
  name: string
  label: string
  icon: LucideIcon
  disabled?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const close = ar ? 'إغلاق' : 'Close'
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        className={stationIconButton}
        aria-label={label}
        title={label}
        disabled={disabled}
      >
        <Icon size={18} aria-hidden="true" />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Popup
          className="qr-station-dialog fixed top-1/2 left-1/2 z-50 grid max-h-[90dvh] w-[min(94vw,28rem)] -translate-x-1/2 -translate-y-1/2 gap-3 overflow-auto rounded-xl p-4 shadow-xl"
          dir={ar ? 'rtl' : 'ltr'}
        >
          <div className="sticky top-0 z-10 -mx-4 -mt-4 flex items-start justify-between gap-2 bg-inherit px-4 pt-4 pb-2">
            <div className="min-w-0">
              <Dialog.Title className="text-xl font-semibold">{label}</Dialog.Title>
              <Dialog.Description className="break-all">
                <bdi>{name}</bdi>
              </Dialog.Description>
            </div>
            <Dialog.Close className={stationIconButton} aria-label={close} title={close}>
              <X size={20} aria-hidden="true" />
            </Dialog.Close>
          </div>
          {open && children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function StationQr({ address, label }: { address: string; label: string }) {
  const { size, path } = useMemo(() => {
    const matrix = QRCode.create(address, { errorCorrectionLevel: 'M' }).modules
    let path = ''
    for (let y = 0; y < matrix.size; y += 1) {
      for (let x = 0; x < matrix.size; x += 1) {
        if (matrix.get(y, x)) path += `M${x + 4} ${y + 4}h1v1h-1z`
      }
    }
    return { size: matrix.size + 8, path }
  }, [address])

  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      className="aspect-square w-44 max-w-full"
      shapeRendering="crispEdges"
    >
      <rect width="100%" height="100%" fill="white" />
      <path d={path} fill="black" />
    </svg>
  )
}

const linkResponseSchema = z.object({ magicCode: stationLinkCodeSchema })
type LinkState = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; address: string }

export function StationLink(props: StationDialogProps & { busy: boolean; onReset: () => void }) {
  return (
    <StationDialog
      ar={props.ar}
      name={props.name}
      label={props.ar ? 'رابط المحطة' : 'Station link'}
      icon={Link2}
      disabled={props.busy}
    >
      <LinkContent {...props} />
    </StationDialog>
  )
}

function LinkContent({
  stationId,
  userId,
  ar,
  onReset,
}: StationDialogProps & { onReset: () => void }) {
  const [state, setState] = useState<LinkState>({ kind: 'loading' })
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'manual'>('idle')
  const [confirm, setConfirm] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const writing = useRef(false)
  const path = `${stationSessionsPath}/${encodeURIComponent(stationId)}/station`
  const load = useCallback(
    async (action: 'get_link' | 'rotate_link') => {
      if (controller.current) return false
      const current = new AbortController()
      controller.current = current
      try {
        const response = await accountFetch(
          path,
          userId,
          { action },
          undefined,
          undefined,
          current.signal,
        )
        if (!response.ok) throw new Error('Station link unavailable')
        const { magicCode } = linkResponseSchema.parse(await response.json())
        if (current.signal.aborted) return false
        setState({ kind: 'ready', address: stationAddress({ kind: 'link', code: magicCode }) })
        return true
      } catch {
        if (!current.signal.aborted) setState({ kind: 'error' })
        return false
      } finally {
        if (controller.current === current) controller.current = null
      }
    },
    [path, userId],
  )
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- Publish the asynchronous link response.
    void load('get_link')
    return () => {
      controller.current?.abort()
      controller.current = null
    }
  }, [load])
  useEffect(() => {
    if (copyState === 'manual') {
      field.current?.focus()
      field.current?.select()
    }
  }, [copyState])

  async function copy(address: string) {
    if (writing.current) return
    writing.current = true
    try {
      await writeClipboard(address)
      setCopyState('copied')
    } catch {
      setCopyState('manual')
    } finally {
      writing.current = false
    }
  }
  function retry() {
    setState({ kind: 'loading' })
    void load('get_link')
  }
  async function reset() {
    setConfirm(false)
    setCopyState('idle')
    setState({ kind: 'loading' })
    if (await load('rotate_link')) onReset()
  }
  const copyLabel = ar ? 'نسخ رابط المحطة' : 'Copy station link'
  const resetLabel = ar ? 'إعادة تعيين رابط المحطة' : 'Reset station link'
  if (state.kind === 'loading') return <p role="status">{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>
  if (state.kind === 'error')
    return (
      <div>
        <p role="alert">{ar ? 'تعذر تحميل رابط المحطة.' : 'Could not load the station link.'}</p>
        <Button className="min-h-11" onClick={retry}>
          {ar ? 'إعادة المحاولة' : 'Retry'}
        </Button>
      </div>
    )
  return (
    <div className="grid min-w-0 justify-items-center gap-2 text-center">
      <StationQr address={state.address} label={ar ? 'رمز QR لرابط المحطة' : 'Station link QR'} />
      <p className="text-sm">
        {ar
          ? 'امسح الرمز أو افتح الرابط على جهاز المحطة.'
          : 'Scan the QR or open the link on the station device.'}
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button
          className={stationIconButton}
          aria-label={copyLabel}
          title={copyLabel}
          onClick={() => void copy(state.address)}
        >
          <Copy size={18} aria-hidden="true" />
        </Button>
        <Button
          className={stationIconButton}
          aria-label={resetLabel}
          title={resetLabel}
          aria-expanded={confirm}
          onClick={() => setConfirm((current) => !current)}
        >
          <RotateCcw size={18} aria-hidden="true" />
        </Button>
      </div>
      {copyState === 'copied' && <p role="status">{ar ? 'تم نسخ الرابط' : 'Link copied'}</p>}
      {copyState === 'manual' && (
        <input
          ref={field}
          className="min-h-11 w-full min-w-0"
          dir="ltr"
          aria-label={ar ? 'عنوان رابط المحطة' : 'Station link address'}
          value={state.address}
          readOnly
        />
      )}
      {confirm && (
        <div className="grid justify-items-center gap-2 rounded-lg border p-3">
          <p>
            {ar
              ? 'سيتوقف الرابط الحالي وسيُفصل الجهاز المتصل.'
              : 'The current link will stop working and the connected device will be disconnected.'}
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button className="min-h-11 primary" onClick={() => void reset()}>
              {ar ? 'إعادة تعيين الرابط' : 'Reset link'}
            </Button>
            <Button className="min-h-11" onClick={() => setConfirm(false)}>
              {ar ? 'إلغاء' : 'Cancel'}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

const activityKinds = z.enum([
  'connected',
  'saved',
  'already_present',
  'already_marked',
  'unavailable',
  'enabled',
  'disabled',
  'link_rotated',
  'deleted',
  'pending',
  'approved',
  'rejected',
  'review_skipped',
])
const activityPageSchema = z.object({
  entries: z.array(
    z.object({
      id: z.string(),
      at: z.iso.datetime({ offset: true }),
      date: z.iso.date(),
      kind: activityKinds,
      autoApproved: z.literal(true).optional(),
      studentName: z.string().nullable(),
    }),
  ),
  nextBefore: z.string().nullable(),
})
type ActivityPage = z.infer<typeof activityPageSchema>
const activityLabels: Record<z.infer<typeof activityKinds>, { en: string; ar: string }> = {
  connected: { en: 'Device connected', ar: 'تم توصيل الجهاز' },
  saved: { en: 'Present saved', ar: 'تم تسجيل الحضور' },
  already_present: { en: 'Already present', ar: 'الحضور مسجل مسبقًا' },
  already_marked: { en: 'Attendance already marked', ar: 'تم تسجيل حالة الحضور مسبقًا' },
  unavailable: { en: 'Card unavailable', ar: 'البطاقة غير متاحة' },
  enabled: { en: 'Station enabled', ar: 'تم تشغيل المحطة' },
  disabled: { en: 'Station paused', ar: 'تم إيقاف المحطة مؤقتًا' },
  link_rotated: { en: 'Link reset', ar: 'تمت إعادة تعيين الرابط' },
  deleted: { en: 'Station deleted', ar: 'تم حذف المحطة' },
  pending: { en: 'Pending approval', ar: 'قيد الموافقة' },
  approved: { en: 'Attendance approved', ar: 'تمت الموافقة على الحضور' },
  rejected: { en: 'Attendance rejected', ar: 'تم رفض الحضور' },
  review_skipped: { en: 'Approval skipped', ar: 'تم تخطي الموافقة' },
}
const autoApprovedLabel = { en: 'Attendance auto-approved', ar: 'تم اعتماد الحضور تلقائيًا' }

export function StationActivity(props: StationDialogProps) {
  return (
    <StationDialog
      ar={props.ar}
      name={props.name}
      label={props.ar ? 'نشاط المحطة' : 'Station activity'}
      icon={History}
    >
      <ActivityContent {...props} />
    </StationDialog>
  )
}

function ActivityContent({ stationId, userId, ar }: StationDialogProps) {
  const [page, setPage] = useState<ActivityPage | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const load = useCallback(
    async (before?: string) => {
      if (controller.current) return
      const current = new AbortController()
      controller.current = current
      const query = before ? `?${new URLSearchParams({ before })}` : ''
      try {
        const response = await accountFetch(
          `${stationSessionsPath}/${encodeURIComponent(stationId)}/activity${query}`,
          userId,
          undefined,
          undefined,
          undefined,
          current.signal,
        )
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) setPage(null)
          throw new Error('Station activity unavailable')
        }
        const next = activityPageSchema.parse(await response.json())
        if (!current.signal.aborted)
          setPage((previous) =>
            before && previous
              ? { ...next, entries: [...previous.entries, ...next.entries] }
              : next,
          )
      } catch {
        if (!current.signal.aborted) setError(true)
      } finally {
        if (controller.current === current) controller.current = null
        if (!current.signal.aborted) setLoading(false)
      }
    },
    [stationId, userId],
  )
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- Publish the asynchronous activity page.
    void load()
    return () => {
      controller.current?.abort()
      controller.current = null
    }
  }, [load])
  function refresh(before?: string) {
    setError(false)
    setLoading(true)
    void load(before)
  }
  const refreshLabel = ar ? 'تحديث النشاط' : 'Refresh activity'
  const language = ar ? 'ar' : 'en'
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm">{ar ? 'توقيت دمشق' : 'Damascus time'}</span>
        <Button
          className={stationIconButton}
          aria-label={refreshLabel}
          title={refreshLabel}
          disabled={loading}
          onClick={() => refresh()}
        >
          <RefreshCw size={18} aria-hidden="true" />
        </Button>
      </div>
      {loading && <p role="status">{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>}
      {error && (
        <p role="alert">{ar ? 'تعذر تحميل نشاط المحطة.' : 'Could not load station activity.'}</p>
      )}
      {page?.entries.length === 0 && <p>{ar ? 'لا يوجد نشاط بعد.' : 'No activity yet.'}</p>}
      {page && page.entries.length > 0 && (
        <ol className="grid divide-y divide-[var(--dark-border,#d8d1b8)]">
          {page.entries.map((entry) => (
            <li
              key={entry.id}
              className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2"
            >
              <div className="min-w-0 break-words">
                <strong>
                  {entry.kind === 'saved' && entry.autoApproved
                    ? autoApprovedLabel[language]
                    : activityLabels[entry.kind][language]}
                </strong>
                {entry.studentName && (
                  <span className="block">
                    <bdi>{entry.studentName}</bdi>
                  </span>
                )}
              </div>
              <time className="text-sm" dateTime={entry.at}>
                {stationActivityTime[language].format(new Date(entry.at))}
              </time>
            </li>
          ))}
        </ol>
      )}
      {page?.nextBefore && (
        <Button
          className="min-h-11 justify-self-start"
          disabled={loading}
          onClick={() => refresh(page.nextBefore ?? undefined)}
        >
          {ar ? 'نشاط أقدم' : 'Older activity'}
        </Button>
      )}
    </div>
  )
}
