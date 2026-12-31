import { DirectionProvider } from '@base-ui/react/direction-provider'
import { StationNetwork } from './peers/PeerAccess'
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import {
  Check,
  Power,
  QrCode,
  RotateCcw,
  ScanLine,
  Square,
  SwitchCamera,
  Video,
  type LucideIcon,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { InstallApp } from './InstallApp'
import { usePwaRegistration } from './pwa'
import { QrCamera } from './QrCamera'
import { QrStationList } from './QrStationList'
import { QrStationProgress } from './QrStationProgress'
import { WorkspaceSections } from './WorkspaceSections'
import { accountFetch } from './accountRequest'
import { isStandalone } from './installPrompt'
import { attendanceToday } from './queryState'
import type { StationConnection } from './qrStationCredentials'
import { useQrStationQueue } from './qrStationQueue'
import { useLanguage } from './useLanguage'
import './qr-scanner.css'

const statusSchema = z.object({
  courseName: z.string(),
  date: z.string(),
  expiresAt: z.string(),
  nextSequence: z.number().int().positive(),
  name: z.string().optional(),
  enabled: z.boolean().optional(),
})
const createSchema = z.object({
  sessionId: z.string(),
  expiresAt: z.string(),
})
const resultSchema = z.object({
  outcome: z.enum([
    'saved',
    'submitted',
    'already_present',
    'already_marked',
    'unavailable',
    'ask_staff',
  ]),
  studentName: z.string().optional(),
  status: z.string().optional(),
})

type Status = z.infer<typeof statusSchema>
type Result = z.infer<typeof resultSchema>
type PendingScan = { sequence: number; qr: string }
class RequestError extends Error {
  constructor(readonly status: number) {
    super(String(status))
  }
}
async function request(url: string, body?: object, userId?: string): Promise<unknown> {
  const response = userId
    ? await accountFetch(url, userId, body)
    : await fetch(url, {
        ...(body !== undefined
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            }
          : {}),
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      })
  if (!response.ok) throw new RequestError(response.status)
  return response.json()
}
function vibrateSavedPresent(outcome: Result['outcome']) {
  if (outcome !== 'saved' || typeof navigator.vibrate !== 'function') return
  try {
    navigator.vibrate(500)
  } catch {
    // A blocked haptic must not retry or replace the saved confirmation.
  }
}
export function QrScanner({
  userId,
  administrator,
  courseId,
  courseName,
  date,
  confirmDate,
}: {
  userId: string
  administrator: boolean
  courseId: string
  courseName: string
  date: string
  confirmDate: (action: () => void) => void
}) {
  return (
    <Scanner userId={userId} course={{ courseId, courseName, date, confirmDate, administrator }} />
  )
}
export function QrStation({ connection }: { connection?: StationConnection }) {
  usePwaRegistration()
  return <Scanner connection={connection} />
}

function ScannerAction({
  icon: Icon,
  label,
  onClick,
  primary,
}: {
  icon: LucideIcon
  label: string
  onClick: () => void
  primary?: boolean
}) {
  return (
    <button
      type="button"
      className={`icon-button size-11 shrink-0 ${primary ? 'primary' : ''}`}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <Icon size={20} aria-hidden="true" focusable="false" />
    </button>
  )
}

function Scanner({
  course,
  userId,
  connection,
}: {
  course?: {
    courseId: string
    courseName: string
    date: string
    confirmDate: (action: () => void) => void
    administrator: boolean
  }
  userId?: string
  connection?: StationConnection
}) {
  const { language, setLanguage } = useLanguage()
  const ar = language === 'ar'
  const cameraLabel = ar ? 'الكاميرا' : 'Camera'
  const station = !course
  const administrator = course?.administrator === true
  const [facing, setFacing] = useState<'user' | 'environment'>(station ? 'user' : 'environment')
  const flipCameraLabel =
    facing === 'environment'
      ? ar
        ? 'التبديل إلى الكاميرا الأمامية'
        : 'Switch to front camera'
      : ar
        ? 'التبديل إلى الكاميرا الخلفية'
        : 'Switch to rear camera'
  const [active, setActive] = useState(false)
  const handheldDate = course?.date
  const handheldVisibility = useRef(0)
  const handheldStartedOn = useRef('')
  useEffect(() => {
    if (!handheldDate) return
    function pauseOtherDate() {
      if (handheldDate === attendanceToday()) return
      handheldVisibility.current++
      setActive(false)
    }
    document.addEventListener('visibilitychange', pauseOtherDate)
    return () => document.removeEventListener('visibilitychange', pauseOtherDate)
  }, [handheldDate])
  const [session, setSession] = useState('')
  const [showStations, setShowStations] = useState(administrator)
  const [code, setCode] = useState(connection?.kind === 'code' ? connection.code : '')
  const [magicCode, setMagicCode] = useState(connection?.kind === 'link' ? connection.code : '')
  const [pairingRequested, setPairingRequested] = useState(Boolean(connection))
  const [pairing, setPairing] = useState(false)
  const [handheldInfo, setInfo] = useState<Status | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [message, setMessage] = useState('')
  const [retryAvailable, setRetryAvailable] = useState(false)
  const mounted = useQrStationQueue(station, pairingRequested)
  const [activeScope, setActiveScope] = useState('')
  const mountedInfo = pairingRequested ? null : mounted.station
  const info = station ? mountedInfo : handheldInfo
  const scope = mountedInfo ? `${mountedInfo.pairingId}:${mountedInfo.date}` : ''
  const paused = station && mounted.paused && Boolean(mountedInfo)
  const cameraActive = active && (!station || (Boolean(scope) && activeScope === scope && !paused))
  const sequence = useRef(1)
  const pending = useRef<PendingScan | null>(null)
  const pairingInFlight = useRef(false)
  const inFlight = useRef(false)
  const nextAllowed = useRef(0)
  const cardRemoved = useRef(false)
  const endpoint = `/api/attendance/qr/sessions/${session}`
  const audio = useRef<AudioContext | null>(null)
  const stationFeedback = mounted.feedback
  const stationReceipt =
    cameraActive && stationFeedback?.outcome !== 'queued' ? stationFeedback : null
  const stationAccepted =
    stationReceipt?.outcome === 'submitted' ||
    stationReceipt?.outcome === 'saved' ||
    stationReceipt?.outcome === 'already_present'
  const handheldReceipt =
    result?.outcome === 'saved' || result?.outcome === 'already_present' ? result : null
  const receipt = station ? stationReceipt : handheldReceipt
  const [dismissedReceipt, setDismissedReceipt] = useState<typeof receipt>(null)
  useEffect(() => {
    if (!receipt) return
    if (station && stationAccepted) {
      try {
        navigator.vibrate?.([400, 100, 400, 100, 300])
      } catch {
        // Feedback is optional and must never affect the scan.
      }
      try {
        const context = audio.current
        if (context?.state === 'running') {
          const oscillator = context.createOscillator()
          const gain = context.createGain()
          oscillator.frequency.value = 660
          gain.gain.setValueAtTime(0.025, context.currentTime)
          gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.1)
          oscillator.connect(gain).connect(context.destination)
          oscillator.start()
          oscillator.stop(context.currentTime + 0.1)
        }
      } catch {
        // Audio may be blocked or unavailable.
      }
    }
    const timer = window.setTimeout(() => setDismissedReceipt(receipt), 1600)
    return () => window.clearTimeout(timer)
  }, [receipt, station, stationAccepted])
  const openSession = useRef('')
  const starting = useRef<symbol | null>(null)
  useEffect(() => {
    return () => {
      starting.current = null
      void audio.current?.close().catch(() => {})
      audio.current = null
      const id = openSession.current
      openSession.current = ''
      if (userId && id) {
        void request(`/api/attendance/qr/sessions/${id}/end`, {}, userId).catch(() => {})
      }
    }
  }, [userId])
  const showStatus = useCallback((next: Status) => {
    setInfo(next)
    setMessage('')
    if (!pending.current) sequence.current = Math.max(sequence.current, next.nextSequence)
  }, [])
  const getStatus = useCallback(async () => {
    return statusSchema.parse(await request(endpoint, undefined, userId))
  }, [endpoint, userId])
  useEffect(() => {
    if (station || !session) return
    let cancelled = false
    let checking = false
    const poll = async () => {
      if (document.hidden || checking) return
      checking = true
      try {
        const next = await getStatus()
        if (!cancelled) showStatus(next)
      } catch (error) {
        if (!cancelled) {
          setActive(false)
          if (error instanceof RequestError && [401, 403, 410].includes(error.status)) {
            setInfo(null)
            setResult(null)
            pending.current = null
            setRetryAvailable(false)
          }
          setMessage(
            ar
              ? 'انتهت الجلسة أو انقطع الاتصال. اطلب المساعدة.'
              : 'Session unavailable or connection lost. Ask staff.',
          )
        }
      } finally {
        checking = false
      }
    }
    void poll()
    const timer = window.setInterval(poll, 15000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [station, session, getStatus, showStatus, ar])
  useEffect(() => {
    if (!station || !cameraActive || !('wakeLock' in navigator)) return
    let released = false
    let lock: WakeLockSentinel | undefined
    void navigator.wakeLock
      .request('screen')
      .then((next) => {
        if (released) {
          void next.release()
          return
        }
        lock = next
        next.addEventListener('release', () => {
          if (!released)
            setMessage(
              ar
                ? 'أبقِ الشاشة نشطة ثم استأنف الكاميرا.'
                : 'Keep the screen awake and resume the camera.',
            )
        })
      })
      .catch(() => {
        if (!released)
          setMessage(ar ? 'أبقِ الشاشة نشطة أثناء المسح.' : 'Keep the screen awake while scanning.')
      })
    return () => {
      released = true
      void lock?.release()
    }
  }, [station, cameraActive, ar])
  const send = async (item: PendingScan, retry = false) => {
    if (inFlight.current) return
    inFlight.current = true
    try {
      const next = resultSchema.parse(await request(`${endpoint}/scan`, item, userId))
      if (openSession.current !== session) return
      pending.current = null
      setRetryAvailable(false)
      sequence.current = item.sequence + 1
      setResult(next)
      vibrateSavedPresent(next.outcome)
      // Time is read only after a scan response, never while rendering.
      // oxlint-disable-next-line react/purity
      nextAllowed.current = Date.now() + 1200
      const deadline = nextAllowed.current
      window.setTimeout(() => {
        if (
          openSession.current === session &&
          cardRemoved.current &&
          nextAllowed.current === deadline
        )
          setResult(null)
      }, 1200)
      setMessage('')
    } catch {
      if (openSession.current !== session) return
      if (!retry) {
        inFlight.current = false
        return send(item, true)
      }
      setActive(false)
      setRetryAvailable(true)
      setMessage(
        ar
          ? 'انقطع الاتصال. اطلب المساعدة أو أعد المحاولة.'
          : 'Connection lost. Ask staff or retry.',
      )
    } finally {
      if (openSession.current === session) inFlight.current = false
    }
  }
  const scan = (qr: string) => {
    if (mountedInfo) {
      if (cameraActive) void mounted.capture(mountedInfo, qr)
      return
    }
    if (station) return
    if (handheldStartedOn.current !== attendanceToday()) {
      setActive(false)
      return
    }
    if (pending.current || inFlight.current || Date.now() < nextAllowed.current) return
    cardRemoved.current = false
    const item = {
      sequence: sequence.current,
      qr,
    }
    pending.current = item
    void send(item)
  }
  async function start() {
    if (!course || starting.current || openSession.current) return
    const attempt = Symbol()
    starting.current = attempt
    setShowStations(false)
    setMessage('')
    const visibility = handheldVisibility.current
    handheldStartedOn.current = attendanceToday()
    try {
      const next = createSchema.parse(
        await request(
          '/api/attendance/qr/sessions',
          { courseId: course.courseId, date: course.date, mode: 'handheld' },
          userId,
        ),
      )
      if (starting.current !== attempt) {
        void request(`/api/attendance/qr/sessions/${next.sessionId}/end`, {}, userId).catch(
          () => {},
        )
        return
      }
      openSession.current = next.sessionId
      setSession(next.sessionId)
      setInfo({
        courseName: course.courseName,
        date: course.date,
        expiresAt: next.expiresAt,
        nextSequence: 1,
      })
      sequence.current = 1
      setActive(visibility === handheldVisibility.current)
      setMessage('')
    } catch {
      if (starting.current === attempt)
        setMessage(ar ? 'تعذر بدء الجلسة.' : 'Could not start session.')
    } finally {
      if (starting.current === attempt) starting.current = null
    }
  }
  async function pair() {
    const submitted = magicCode || code.trim()
    if (!submitted || pairingInFlight.current) return
    pairingInFlight.current = true
    setPairing(true)
    try {
      await mounted.pair(submitted)
      setCode('')
      setMagicCode('')
      setPairingRequested(false)
      setMessage('')
    } catch {
      setMessage(
        magicCode
          ? ar
            ? 'تعذر الاتصال. اطلب رابط المحطة الحالي.'
            : 'Could not connect. Ask staff for the current station link.'
          : ar
            ? 'تعذر الاقتران. تحقق من الرمز.'
            : 'Pairing failed. Check the code.',
      )
    } finally {
      pairingInFlight.current = false
      setPairing(false)
    }
  }
  function armAudio() {
    if (!station) return
    try {
      audio.current ??= new AudioContext()
      void audio.current.resume().catch(() => {})
    } catch {
      // Audio may be blocked or unsupported.
    }
  }
  async function resume() {
    if (station) {
      if (!mountedInfo || paused) return
      mounted.clearFeedback()
      setActiveScope(scope)
      setActive(true)
      setMessage('')
      return
    }
    const visibility = handheldVisibility.current
    handheldStartedOn.current = attendanceToday()
    try {
      const next = await getStatus()
      if (openSession.current !== session) return
      showStatus(next)
      setResult(null)
      setActive(visibility === handheldVisibility.current)
    } catch {
      if (openSession.current === session)
        setMessage(ar ? 'تعذر استئناف الجلسة.' : 'Could not resume the session.')
    }
  }
  async function end(leaveScanner = false) {
    starting.current = null
    handheldVisibility.current++
    setActive(false)
    if (session) {
      const closing = request(`${endpoint}/end`, {}, userId)
      if (leaveScanner) {
        void closing.catch(() => {})
      } else {
        try {
          await closing
        } catch {
          if (openSession.current === session)
            setMessage(ar ? 'تعذر إنهاء الجلسة.' : 'Could not end session.')
          return
        }
        if (openSession.current !== session) return
      }
    }
    openSession.current = ''
    setSession('')
    setInfo(null)
    setResult(null)
    setMessage('')
    setRetryAvailable(false)
    inFlight.current = false
    pending.current = null
    nextAllowed.current = 0
    if (administrator) setShowStations(true)
  }
  const outcome = station ? stationFeedback?.outcome : result?.outcome
  const text =
    outcome === 'queued'
      ? ar
        ? 'حُفظت على هذا الجهاز. بانتظار الإرسال.'
        : 'Saved on this device. Waiting to send.'
      : outcome === 'submitted'
        ? ar
          ? 'أُرسل للمراجعة'
          : 'Submitted for review'
        : outcome === 'saved'
          ? ar
            ? 'تم تسجيل الحضور'
            : 'Present saved'
          : outcome === 'already_present'
            ? ar
              ? 'الحضور مسجل مسبقاً'
              : 'Already present'
            : outcome === 'already_marked'
              ? ar
                ? `الحضور مسجل: ${result?.status ?? ''}`
                : `Attendance already marked: ${result?.status ?? ''}`
              : ar
                ? 'اطلب المساعدة من المشرف'
                : 'Ask staff for help'
  const stop = () => {
    setActive(false)
    setResult(null)
    if (station) {
      mounted.clearFeedback()
      setMessage('')
    }
  }
  const stopLabel = ar ? 'إيقاف' : 'Stop'
  const resumeLabel = ar ? 'تشغيل الكاميرا' : 'Start camera'
  const retryLabel = ar ? 'إعادة المحاولة' : 'Retry'
  const stationIssue =
    mounted.issue === 'storage'
      ? ar
        ? 'تعذر حفظ المسح على هذا الجهاز. اطلب المساعدة من المشرف.'
        : 'Device storage unavailable. Ask staff for help.'
      : mounted.issue === 'conflict' && mounted.waiting
        ? ar
          ? 'تعذر إرسال بعض البطاقات. اطلب المساعدة من المشرف.'
          : 'Could not send scans. Ask staff for help.'
        : mounted.issue === 'revoked' && !mountedInfo
          ? ar
            ? 'انقطع الاقتران. اطلب رابط المحطة الحالي.'
            : 'Station disconnected. Ask staff for the current station link.'
          : ''
  const showReceipt =
    receipt !== null && receipt !== dismissedReceipt && (!station || !stationIssue)
  const camera = cameraActive ? (
    <QrCamera
      active
      facing={facing}
      allowCardChanges={station}
      feedback={
        showReceipt
          ? { kind: station && !stationAccepted ? 'problem' : 'accepted', text }
          : undefined
      }
      onCode={scan}
      onClear={() => {
        if (station) return
        cardRemoved.current = true
        if (Date.now() >= nextAllowed.current && !pending.current) setResult(null)
      }}
      onError={() => {
        setActive(false)
        setMessage(
          ar
            ? 'تعذر فتح الكاميرا. تحقق من الإذن.'
            : 'Camera unavailable. Check permission and try again.',
        )
      }}
      onPause={() => {
        setActive(false)
        setMessage(ar ? 'استأنف الكاميرا للمتابعة.' : 'Resume the camera to continue.')
      }}
    />
  ) : null
  if (station) {
    const count = new Intl.NumberFormat(ar ? 'ar-SY' : 'en')
    return (
      <main id="main-content" className="qr-scanner qr-station" dir={ar ? 'rtl' : 'ltr'}>
        <header className="qr-station-header">
          <h1>{ar ? 'الحضور الذاتي' : 'Self check-in'}</h1>
          <div className="ms-auto flex items-center gap-2">
            {!cameraActive && (
              <button
                type="button"
                lang={ar ? 'en' : 'ar'}
                onClick={() => setLanguage(ar ? 'en' : 'ar')}
              >
                {ar ? 'English' : 'العربية'}
              </button>
            )}
            {mountedInfo && !paused && (
              <StationNetwork
                key={scope}
                pairingId={mountedInfo.pairingId}
                date={mountedInfo.date}
                scanning={cameraActive}
              />
            )}
            {mountedInfo && <QrStationProgress key={mountedInfo.pairingId} ar={ar} />}
          </div>
        </header>
        <div className="qr-station-layout">
          <div className="qr-station-view">
            {camera ?? (
              <>
                <h2>{ar ? 'الكاميرا متوقفة' : 'Camera off'}</h2>
                {!info && !magicCode && (
                  <p>
                    {isStandalone()
                      ? ar
                        ? 'اطلب المساعدة ممن أرسل إليك رابط المحطة.'
                        : 'Ask the person who sent you the station link for help.'
                      : ar
                        ? 'اربط الجهاز لتشغيل الكاميرا.'
                        : 'Pair this device to enable the camera.'}
                  </p>
                )}
                <div className="qr-station-viewfinder" aria-hidden="true">
                  <span>
                    <QrCode size={28} />
                  </span>
                </div>
              </>
            )}
          </div>
          <div className="qr-station-actions">
            {info ? (
              <p className="qr-station-context">
                {info.name && (
                  <>
                    <strong>
                      <bdi>{info.name}</bdi>
                    </strong>{' '}
                    ·{' '}
                  </>
                )}
                <strong>
                  <bdi>{info.courseName}</bdi>
                </strong>{' '}
                · <bdi>{info.date}</bdi>
              </p>
            ) : magicCode ? (
              <button
                type="button"
                className="primary"
                disabled={pairing}
                onClick={() => void pair()}
              >
                {ar ? 'توصيل المحطة' : 'Connect station'}
              </button>
            ) : (
              <details className="qr-station-setup" open>
                <summary>{ar ? 'إعداد المحطة' : 'Station setup'}</summary>
                <form
                  onSubmit={(event) => {
                    event.preventDefault()
                    void pair()
                  }}
                >
                  <label>
                    {ar ? 'رمز الإعداد' : 'Setup code'}
                    <input
                      placeholder={ar ? 'أدخل رمز الإعداد' : 'Enter setup code'}
                      dir="ltr"
                      value={code}
                      onChange={(event) => setCode(event.target.value.toUpperCase())}
                      maxLength={10}
                      autoComplete="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                      required
                    />
                  </label>
                  <button type="submit" className="primary" disabled={pairing}>
                    {ar ? 'ربط الجهاز' : 'Pair device'}
                  </button>
                </form>
              </details>
            )}
            {cameraActive && !mounted.full && !showReceipt && (
              <h2>{ar ? 'اعرض رمز البطاقة أمام الكاميرا' : 'Show your QR code'}</h2>
            )}
            <p
              className={`qr-station-status ${showReceipt ? 'sr-only' : ''}`}
              role="status"
              aria-live="polite"
            >
              {(paused && (ar ? 'المحطة متوقفة مؤقتًا' : 'Station paused')) ||
                stationIssue ||
                (outcome ? text : '') ||
                message}
            </p>
            {mounted.waiting > 0 && (
              <p className="qr-station-context">
                {ar
                  ? `عدد البطاقات بانتظار الإرسال: ${count.format(mounted.waiting)}`
                  : `${count.format(mounted.waiting)} ${mounted.waiting === 1 ? 'scan waiting' : 'scans waiting'} to send`}
              </p>
            )}
            {mounted.full && (
              <p className="qr-station-context" aria-live="polite">
                {ar
                  ? 'قائمة الانتظار ممتلئة. انتظر إرسال البطاقات قبل مسح المزيد.'
                  : 'Queue full. Wait for scans to send before scanning more.'}
              </p>
            )}
            {mounted.needsReview > 0 && (
              <p className="qr-station-context">
                {ar
                  ? `عدد البطاقات التي تحتاج إلى مراجعة المشرف: ${count.format(mounted.needsReview)}`
                  : `Scans needing staff follow-up: ${count.format(mounted.needsReview)}`}
              </p>
            )}
            {info && !paused && (
              <>
                {cameraActive ? (
                  <ScannerAction icon={Square} label={stopLabel} onClick={stop} />
                ) : (
                  <>
                    <span className="qr-station-camera-label">{cameraLabel}</span>
                    <DirectionProvider direction={ar ? 'rtl' : 'ltr'}>
                      <ToggleGroup
                        className="qr-camera-options"
                        aria-label={cameraLabel}
                        value={[facing]}
                        onValueChange={([next]) => {
                          if (next === 'user' || next === 'environment') setFacing(next)
                        }}
                      >
                        <Toggle value="environment">
                          <Check size={16} aria-hidden="true" />
                          {ar ? 'خلفية' : 'Rear'}
                        </Toggle>
                        <Toggle value="user">
                          <Check size={16} aria-hidden="true" />
                          {ar ? 'أمامية' : 'Front'}
                        </Toggle>
                      </ToggleGroup>
                    </DirectionProvider>
                    <button
                      type="button"
                      className="primary"
                      onClick={() => {
                        armAudio()
                        void resume()
                      }}
                    >
                      {resumeLabel}
                    </button>
                  </>
                )}
              </>
            )}
            {info && !cameraActive && <InstallApp station />}
          </div>
        </div>
      </main>
    )
  }
  const context = info ?? course
  return (
    <section className="qr-scanner" dir={ar ? 'rtl' : 'ltr'}>
      <header className={`qr-toolbar${administrator ? ' qr-admin-toolbar' : ''}`}>
        <h1 className="sr-only">{ar ? 'الحضور بالرمز' : 'QR attendance'}</h1>
        {administrator && (
          <WorkspaceSections label={ar ? 'صفحات الحضور بالرمز' : 'QR attendance pages'}>
            <button
              type="button"
              aria-current={showStations ? 'page' : undefined}
              onClick={() => {
                if (!showStations) void end(true)
              }}
            >
              {ar ? 'محطات الحضور' : 'Attendance stations'}
            </button>
            <button
              type="button"
              aria-current={showStations ? undefined : 'page'}
              onClick={() => {
                if (showStations) course.confirmDate(() => void start())
              }}
            >
              {ar ? 'الماسح' : 'Scanner'}
            </button>
          </WorkspaceSections>
        )}
        {context && (
          <p className="qr-session-context">
            <strong>{context.courseName}</strong> <bdi>{context.date}</bdi>
          </p>
        )}
        {!showStations && (
          <div className="qr-toolbar-actions">
            {!session && (!administrator || message) && (
              <ScannerAction
                primary
                icon={ScanLine}
                label={ar ? 'بدء المسح' : 'Start scanning'}
                onClick={() => course?.confirmDate(() => void start())}
              />
            )}
            <ScannerAction
              icon={SwitchCamera}
              label={flipCameraLabel}
              onClick={() =>
                setFacing((current) => (current === 'environment' ? 'user' : 'environment'))
              }
            />
            {session && (
              <>
                {active ? (
                  <ScannerAction icon={Square} label={stopLabel} onClick={stop} />
                ) : (
                  info && (
                    <ScannerAction
                      primary
                      icon={Video}
                      label={resumeLabel}
                      onClick={() => course?.confirmDate(() => void resume())}
                    />
                  )
                )}
                {retryAvailable && !active && (
                  <ScannerAction
                    icon={RotateCcw}
                    label={retryLabel}
                    onClick={() => pending.current && void send(pending.current, true)}
                  />
                )}
                <ScannerAction
                  icon={Power}
                  label={ar ? 'إنهاء الجلسة' : 'End session'}
                  onClick={() => void end()}
                />
              </>
            )}
          </div>
        )}
      </header>
      {showStations && course && userId && (
        <QrStationList
          key={`${userId}:${course.courseId}:${course.date}`}
          courseId={course.courseId}
          date={course.date}
          userId={userId}
          ar={ar}
        />
      )}
      {camera}
      {!showStations && (
        <p className="qr-scan-status" role="status" aria-live="polite">
          {message ||
            (result && (
              <>
                {text}
                {result.studentName && (
                  <>
                    {' · '}
                    <bdi
                      className={result.outcome === 'saved' ? 'qr-scan-student-name' : undefined}
                    >
                      {result.studentName}
                    </bdi>
                  </>
                )}
              </>
            ))}
        </p>
      )}
    </section>
  )
}
