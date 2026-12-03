import { Button } from '@base-ui/react/button'
import { Switch } from '@base-ui/react/switch'
import { Check, Pencil, Plus, QrCode, Trash2, X } from 'lucide-react'
import QRCode from 'qrcode'
import { useEffect, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import { accountFetch } from './accountRequest'

const sessionsPath = '/api/attendance/qr/sessions'
const stationSchema = z.object({
  sessionId: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  paired: z.boolean(),
  expiresAt: z.string(),
})
const listSchema = z.object({ stations: z.array(stationSchema) })
const setupSchema = stationSchema.extend({
  pairingCode: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{10}$/),
  pairingExpiresAt: z.iso.datetime({ offset: true }),
})
const stationNameSchema = z
  .string()
  .trim()
  .min(1)
  .refine((value) => [...value].length <= 60 && !/\p{Cc}/u.test(value))
const stationActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('rename'), name: stationNameSchema }),
  z.object({ action: z.literal('set_enabled'), enabled: z.boolean() }),
  z.object({ action: z.literal('new_code') }),
])

type Station = z.infer<typeof stationSchema> & {
  setup?: { code: string; expiresAt: number }
}
type StationAction = z.infer<typeof stationActionSchema>
type StationChange =
  | { kind: 'add' }
  | { kind: 'update'; sessionId: string; action: StationAction }
  | { kind: 'end'; sessionId: string }

const iconButton = 'icon-button size-11 shrink-0'

function readSetup(data: unknown): Station {
  const { pairingCode, pairingExpiresAt, ...station } = setupSchema.parse(data)
  return { ...station, setup: { code: pairingCode, expiresAt: Date.parse(pairingExpiresAt) } }
}

function keepSetup(station: Station, previous?: Station): Station {
  const setup = station.setup ?? previous?.setup
  return !station.paired && setup && setup.expiresAt > Date.now() ? { ...station, setup } : station
}

function StationSetupQr({ code, ar }: { code: string; ar: boolean }) {
  const { size, path } = useMemo(() => {
    const url = new URL('/attendance-station', window.location.origin)
    url.hash = new URLSearchParams({ code }).toString()
    const matrix = QRCode.create(url.href, { errorCorrectionLevel: 'M' }).modules
    let path = ''
    for (let y = 0; y < matrix.size; y += 1) {
      for (let x = 0; x < matrix.size; x += 1) {
        if (matrix.get(y, x)) path += `M${x + 4} ${y + 4}h1v1h-1z`
      }
    }
    return { size: matrix.size + 8, path }
  }, [code])

  return (
    <div className="grid justify-items-center gap-2 text-center">
      <p>{ar ? 'امسح الرمز بكاميرا جهاز المحطة.' : 'Scan this QR with the station device.'}</p>
      <svg
        role="img"
        aria-label={ar ? 'رمز QR لإعداد المحطة' : 'Station setup QR'}
        viewBox={`0 0 ${size} ${size}`}
        className="aspect-square w-44 max-w-full"
        shapeRendering="crispEdges"
      >
        <rect width="100%" height="100%" fill="white" />
        <path d={path} fill="black" />
      </svg>
      <p>
        {ar ? 'رمز الإعداد' : 'Setup code'} <bdi className="font-semibold">{code}</bdi>
      </p>
    </div>
  )
}

function StationRow({
  station,
  ar,
  busy,
  change,
}: {
  station: Station
  ar: boolean
  busy: boolean
  change: (change: StationChange) => Promise<boolean>
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const isEditing = editing !== null
  useEffect(() => {
    if (isEditing) nameInput.current?.focus()
  }, [isEditing])

  const name = stationNameSchema.safeParse(editing)
  const renameLabel = ar ? 'إعادة تسمية المحطة' : 'Rename station'
  const saveLabel = ar ? 'حفظ الاسم' : 'Save name'
  const cancelLabel = ar ? 'إلغاء' : 'Cancel'
  const switchLabel = ar ? 'تشغيل المحطة' : 'Station enabled'
  const setupLabel = ar ? 'رمز إعداد جديد' : 'New setup QR'
  const deleteLabel = ar ? 'حذف المحطة' : 'Delete station'
  const status = station.enabled
    ? station.paired
      ? ar
        ? 'المحطة متصلة'
        : 'Station connected'
      : ar
        ? 'بانتظار الاقتران'
        : 'Waiting to pair'
    : ar
      ? 'متوقفة'
      : 'Off'

  function update(action: StationAction) {
    return change({ kind: 'update', sessionId: station.sessionId, action })
  }

  return (
    <li
      aria-label={station.name}
      className="grid min-w-0 gap-3 rounded-xl border border-[var(--dark-border,#d8d1b8)] p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <div className="min-w-0 flex-1 basis-24">
          <strong className="block">
            <bdi>{station.name}</bdi>
          </strong>
          <p className="text-sm" role="status">
            {status}
          </p>
        </div>
        <div className="flex flex-wrap items-center">
          <Switch.Root
            checked={station.enabled}
            className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-lg data-disabled:cursor-wait data-disabled:opacity-50"
            aria-label={switchLabel}
            title={switchLabel}
            disabled={busy}
            onCheckedChange={(enabled) => void update({ action: 'set_enabled', enabled })}
          >
            <span
              className={`flex h-5 w-9 items-center rounded-full p-0.5 ${station.enabled ? 'justify-end bg-[#625d30]' : 'justify-start bg-[#868169]'}`}
            >
              <Switch.Thumb className="size-4 rounded-full bg-white" />
            </span>
          </Switch.Root>
          <Button
            className={iconButton}
            aria-label={renameLabel}
            title={renameLabel}
            disabled={busy || isEditing}
            onClick={() => setEditing(station.name)}
          >
            <Pencil size={18} aria-hidden="true" />
          </Button>
          {station.enabled && !station.paired && (
            <Button
              className={iconButton}
              aria-label={setupLabel}
              title={setupLabel}
              disabled={busy}
              onClick={() => void update({ action: 'new_code' })}
            >
              <QrCode size={18} aria-hidden="true" />
            </Button>
          )}
          <Button
            className={iconButton}
            aria-label={deleteLabel}
            title={deleteLabel}
            disabled={busy}
            onClick={() => void change({ kind: 'end', sessionId: station.sessionId })}
          >
            <Trash2 size={18} aria-hidden="true" />
          </Button>
        </div>
      </div>
      {editing !== null && (
        <form
          className="flex flex-wrap items-end gap-x-1 gap-y-2"
          onSubmit={async (event) => {
            event.preventDefault()
            if (name.success && (await update({ action: 'rename', name: name.data })))
              setEditing(null)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setEditing(null)
          }}
        >
          <label className="min-w-0 flex-1">
            {ar ? 'اسم المحطة' : 'Station name'}
            <input
              ref={nameInput}
              value={editing}
              dir="auto"
              onChange={(event) => setEditing(event.target.value)}
              aria-invalid={!name.success}
              disabled={busy}
            />
          </label>
          <Button
            className={iconButton}
            type="submit"
            aria-label={saveLabel}
            title={saveLabel}
            disabled={busy || !name.success}
          >
            <Check size={18} aria-hidden="true" />
          </Button>
          <Button
            className={iconButton}
            aria-label={cancelLabel}
            title={cancelLabel}
            disabled={busy}
            onClick={() => setEditing(null)}
          >
            <X size={18} aria-hidden="true" />
          </Button>
          {!name.success && (
            <p className="basis-full text-sm" role="status">
              {ar ? 'أدخل اسمًا من ١ إلى ٦٠ حرفًا.' : 'Enter a name of 1–60 characters.'}
            </p>
          )}
        </form>
      )}
      {station.enabled && station.setup && <StationSetupQr code={station.setup.code} ar={ar} />}
    </li>
  )
}

export function QrStationList({
  courseId,
  date,
  userId,
  ar,
}: {
  courseId: string
  date: string
  userId: string
  ar: boolean
}) {
  const [stations, setStations] = useState<Station[] | null>(null)
  const [error, setError] = useState<'load' | 'save' | null>(null)
  const [busy, setBusy] = useState(false)
  const mutation = useRef<AbortController | null>(null)
  const revision = useRef(0)
  const listPath = `${sessionsPath}?${new URLSearchParams({ courseId, date })}`

  useEffect(() => {
    const controller = new AbortController()
    let reading = false
    async function refresh() {
      if (reading || mutation.current || document.hidden) return
      reading = true
      const currentRevision = revision.current
      try {
        const response = await accountFetch(
          listPath,
          userId,
          undefined,
          undefined,
          undefined,
          controller.signal,
        )
        if (currentRevision !== revision.current || controller.signal.aborted) return
        if (response.status === 401 || response.status === 403) setStations([])
        if (!response.ok) throw new Error('Station list unavailable')
        const list = listSchema.parse(await response.json()).stations
        if (currentRevision !== revision.current || controller.signal.aborted) return
        setStations((previous) => {
          const known = new Map(previous?.map((station) => [station.sessionId, station]))
          return list.map((station) => keepSetup(station, known.get(station.sessionId)))
        })
        setError((current) => (current === 'load' ? null : current))
      } catch {
        if (!controller.signal.aborted && currentRevision === revision.current) {
          setStations((previous) => previous?.map(({ setup: _setup, ...station }) => station) ?? [])
          setError('load')
        }
      } finally {
        reading = false
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, 5000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      controller.abort()
      mutation.current?.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [listPath, userId])

  async function change(input: StationChange) {
    if (mutation.current) return false
    const controller = new AbortController()
    mutation.current = controller
    revision.current += 1
    setBusy(true)
    setError(null)
    const path =
      input.kind === 'add'
        ? sessionsPath
        : `${sessionsPath}/${encodeURIComponent(input.sessionId)}/${input.kind === 'end' ? 'end' : 'station'}`
    const body =
      input.kind === 'add'
        ? { courseId, date, mode: 'mounted' }
        : input.kind === 'end'
          ? {}
          : input.action
    try {
      const response = await accountFetch(
        path,
        userId,
        body,
        undefined,
        undefined,
        controller.signal,
      )
      if (controller.signal.aborted) return false
      if (response.status === 401 || response.status === 403) setStations([])
      if (!response.ok) throw new Error('Station change failed')
      if (input.kind === 'end') {
        setStations(
          (current) => current?.filter(({ sessionId }) => sessionId !== input.sessionId) ?? [],
        )
      } else {
        const data: unknown = await response.json()
        if (controller.signal.aborted) return false
        const station =
          input.kind === 'add' || input.action.action === 'new_code'
            ? readSetup(data)
            : stationSchema.parse(data)
        setStations((current) => {
          const previous = current ?? []
          if (!previous.some(({ sessionId }) => sessionId === station.sessionId))
            return [station, ...previous]
          return previous.map((entry) =>
            entry.sessionId === station.sessionId ? keepSetup(station, entry) : entry,
          )
        })
      }
      return true
    } catch {
      if (!controller.signal.aborted) setError('save')
      return false
    } finally {
      mutation.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  const heading = ar ? 'المحطات' : 'Stations'
  const addLabel = ar ? 'إضافة محطة' : 'Add station'

  return (
    <section aria-label={heading} className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{heading}</h2>
        <Button
          className={`${iconButton} primary`}
          aria-label={addLabel}
          title={addLabel}
          disabled={busy || stations === null}
          onClick={() => void change({ kind: 'add' })}
        >
          <Plus size={20} aria-hidden="true" />
        </Button>
      </div>
      {stations === null && <p role="status">{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>}
      {error && (
        <p role="alert">
          {error === 'load'
            ? ar
              ? 'تعذر تحميل المحطات.'
              : 'Could not load stations.'
            : ar
              ? 'تعذر تحديث المحطة.'
              : 'Could not update the station.'}
        </p>
      )}
      {stations && (
        <ul className="grid min-w-0 gap-2 sm:grid-cols-2">
          {stations.map((station) => (
            <StationRow
              key={station.sessionId}
              station={station}
              ar={ar}
              busy={busy}
              change={change}
            />
          ))}
        </ul>
      )}
    </section>
  )
}
