import { Button } from '@base-ui/react/button'
import { Collapsible } from '@base-ui/react/collapsible'
import { Switch } from '@base-ui/react/switch'
import { Check, Pencil, Plus, QrCode, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import {
  StationActivity,
  StationLink,
  StationQr,
  stationIconButton as iconButton,
  stationSessionsPath as sessionsPath,
} from './QrStationDialog'
import { StationReview } from './QrStationReview'
import { accountFetch } from './accountRequest'
import { StationCompetitionChart } from './StationCompetitionChart'
import { attendanceToday } from './queryState'
import {
  stationAddress,
  stationLinkCodeSchema,
  stationSetupCodeSchema,
} from './qrStationCredentials'

const stationSchema = z.object({
  sessionId: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  autoApprove: z.boolean(),
  paired: z.boolean(),
  expiresAt: z.string(),
  ended: z.boolean().default(false),
})
const listSchema = z.object({ stations: z.array(stationSchema) })
const setupSchema = stationSchema.extend({
  pairingCode: stationSetupCodeSchema,
  pairingExpiresAt: z.iso.datetime({ offset: true }),
  magicCode: stationLinkCodeSchema.optional(),
})
const stationNameSchema = z
  .string()
  .trim()
  .min(1)
  .refine((value) => [...value].length <= 60 && !/\p{Cc}/u.test(value))
const stationActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('rename'), name: stationNameSchema }),
  z.object({
    action: z.literal('set_enabled'),
    enabled: z.boolean(),
    date: z.iso.date().optional(),
  }),
  z.object({ action: z.literal('set_auto_approve'), autoApprove: z.boolean() }),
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

const switchClass =
  'group inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-lg data-disabled:cursor-wait data-disabled:opacity-50'
const switchTrack =
  'flex h-5 w-9 shrink-0 items-center justify-start rounded-full bg-[#868169] p-0.5 group-data-checked:justify-end group-data-checked:bg-[#625d30]'

function readSetup(data: unknown): Station {
  const { pairingCode, pairingExpiresAt, magicCode, ...station } = setupSchema.parse(data)
  return magicCode
    ? station
    : { ...station, setup: { code: pairingCode, expiresAt: Date.parse(pairingExpiresAt) } }
}

function keepSetup(station: Station, previous?: Station): Station {
  const setup = station.setup ?? previous?.setup
  return !station.ended && !station.paired && setup && setup.expiresAt > Date.now()
    ? { ...station, setup }
    : station
}

function StationSetupQr({ code, ar }: { code: string; ar: boolean }) {
  return (
    <div className="grid justify-items-center gap-2 text-center">
      <p>{ar ? 'امسح الرمز بكاميرا جهاز المحطة.' : 'Scan this QR with the station device.'}</p>
      <StationQr
        address={stationAddress({ kind: 'code', code })}
        label={ar ? 'رمز QR لإعداد المحطة' : 'Station setup QR'}
      />
      <p>
        {ar ? 'رمز الإعداد' : 'Setup code'} <bdi className="font-semibold">{code}</bdi>
      </p>
    </div>
  )
}

function StationRow({
  station,
  date,
  userId,
  ar,
  busy,
  currentDate,
  change,
  clearSetup,
}: {
  station: Station
  date: string
  userId: string
  ar: boolean
  busy: boolean
  currentDate: boolean
  change: (change: StationChange) => Promise<boolean>
  clearSetup: (sessionId: string) => void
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
  const autoApproveLabel = ar ? 'اعتماد المسح تلقائيًا' : 'Auto-approve scans'
  const setupLabel = ar ? 'رمز إعداد جديد' : 'New setup QR'
  const deleteLabel = ar ? 'حذف المحطة' : 'Delete station'
  const dialogProps = { stationId: station.sessionId, name: station.name, ar, userId }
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
          <strong className="block break-words">
            <bdi>{station.name}</bdi>
          </strong>
          <p className="text-sm" role="status">
            {status}
          </p>
        </div>
        <div className="flex flex-wrap items-center">
          <StationReview {...dialogProps} />
          <Switch.Root
            checked={station.enabled}
            className={switchClass}
            aria-label={switchLabel}
            title={switchLabel}
            disabled={busy || !currentDate}
            onCheckedChange={(enabled) =>
              void update({ action: 'set_enabled', enabled, ...(enabled ? { date } : {}) })
            }
          >
            <span className={switchTrack}>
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
          <StationLink {...dialogProps} busy={busy} onReset={() => clearSetup(station.sessionId)} />
          <StationActivity {...dialogProps} />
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
        <Switch.Root
          checked={station.autoApprove}
          className={`${switchClass} max-w-full gap-2 text-start text-sm`}
          aria-label={autoApproveLabel}
          title={autoApproveLabel}
          disabled={busy}
          onCheckedChange={(autoApprove) =>
            void update({ action: 'set_auto_approve', autoApprove })
          }
        >
          <span className={switchTrack}>
            <Switch.Thumb className="size-4 rounded-full bg-white" />
          </span>
          <span>{autoApproveLabel}</span>
        </Switch.Root>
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
              placeholder={ar ? 'مثلاً المدخل الرئيسي' : 'e.g. Main entrance'}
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
  const [refreshTick, setRefreshTick] = useState(0)
  const [error, setError] = useState<'load' | 'save' | null>(null)
  const [busy, setBusy] = useState(false)
  const [today, setToday] = useState(attendanceToday)
  const mutation = useRef<AbortController | null>(null)
  const revision = useRef(0)
  const listPath = `${sessionsPath}?${new URLSearchParams({ courseId, date })}`

  function clearSetup(sessionId: string) {
    revision.current += 1
    setStations(
      (current) =>
        current?.map(({ setup, ...station }) =>
          station.sessionId === sessionId ? { ...station, paired: false } : { ...station, setup },
        ) ?? [],
    )
  }

  useEffect(() => {
    const controller = new AbortController()
    let reading = false
    async function refresh() {
      if (reading || mutation.current || document.hidden) return
      setToday(attendanceToday())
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
        setRefreshTick((tick) => tick + 1)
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
          (current) =>
            current?.map((station) =>
              station.sessionId === input.sessionId
                ? { ...station, ended: true, setup: undefined }
                : station,
            ) ?? [],
        )
      } else {
        const data: unknown = await response.json()
        if (controller.signal.aborted) return false
        const station =
          input.kind === 'add' || input.action.action === 'new_code'
            ? readSetup(data)
            : stationSchema.parse(data)
        const autoApproveChanged =
          input.kind === 'update' && input.action.action === 'set_auto_approve'
        setStations((current) => {
          const previous = current ?? []
          if (!previous.some(({ sessionId }) => sessionId === station.sessionId))
            return [station, ...previous]
          return previous.map((entry) => {
            if (entry.sessionId !== station.sessionId) return entry
            return autoApproveChanged
              ? { ...entry, autoApprove: station.autoApprove }
              : keepSetup(station, entry)
          })
        })
      }
      setRefreshTick((tick) => tick + 1)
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
  const currentDate = date === today
  const active = stations?.filter(({ ended }) => !ended)
  const archived = stations?.filter(({ ended }) => ended)

  return (
    <section aria-label={heading} className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{heading}</h2>
        <Button
          className={`${iconButton} primary`}
          aria-label={addLabel}
          title={addLabel}
          disabled={busy || stations === null || !currentDate}
          onClick={() => void change({ kind: 'add' })}
        >
          <Plus size={20} aria-hidden="true" />
        </Button>
      </div>
      {!currentDate && (
        <p className="text-sm">
          {ar
            ? 'لإضافة المحطات أو تشغيلها، اختر تاريخ اليوم في دمشق'
            : 'To add or enable stations, choose today’s date in Damascus'}{' '}
          <bdi>{today}</bdi>
        </p>
      )}
      {stations === null && <p role="status">{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>}
      {stations?.length === 0 && !error && (
        <p>{ar ? 'لا توجد محطات حضور بعد.' : 'No attendance stations yet.'}</p>
      )}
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
      {active && (
        <ul className="grid min-w-0 gap-2 sm:grid-cols-2">
          {active.map((station) => (
            <StationRow
              key={station.sessionId}
              station={station}
              date={date}
              userId={userId}
              ar={ar}
              busy={busy}
              currentDate={currentDate}
              change={change}
              clearSetup={clearSetup}
            />
          ))}
        </ul>
      )}
      <p className="text-sm">
        {ar
          ? 'يمكن لأي مشرف تشغيل هذه المحطات أو إيقافها. تُنسب عمليات المسح إلى المشرف الذي شغّل المحطة.'
          : 'Any administrator can turn these stations on or off. Scans are attributed to the administrator who turned the station on.'}
      </p>
      <StationCompetitionChart
        courseId={courseId}
        userId={userId}
        ar={ar}
        defaultMode="today"
        refreshKey={refreshTick}
        framed
      />
      {archived && archived.length > 0 && (
        <Collapsible.Root>
          <Collapsible.Trigger className="min-h-11">
            {ar ? 'المحطات المحذوفة' : 'Archived stations'}
          </Collapsible.Trigger>
          <Collapsible.Panel>
            <ul className="grid min-w-0 gap-2 sm:grid-cols-2">
              {archived.map(({ sessionId, name }) => (
                <li
                  key={sessionId}
                  aria-label={name}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--dark-border,#d8d1b8)] p-3"
                >
                  <strong className="min-w-0 break-words">
                    <bdi>{name}</bdi>
                  </strong>
                  <div className="flex flex-wrap items-center">
                    <StationReview stationId={sessionId} name={name} ar={ar} userId={userId} />
                    <StationActivity stationId={sessionId} name={name} ar={ar} userId={userId} />
                  </div>
                </li>
              ))}
            </ul>
          </Collapsible.Panel>
        </Collapsible.Root>
      )}
    </section>
  )
}
