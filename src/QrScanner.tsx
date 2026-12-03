import { DirectionProvider } from '@base-ui/react/direction-provider'
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import {
  Check,
  Monitor,
  Power,
  QrCode,
  RotateCcw,
  ScanLine,
  Square,
  SwitchCamera,
  Video,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { QrCamera } from './QrCamera'
import { QrStationList } from './QrStationList'
import { accountFetch } from './accountRequest'
import type { StationConnection } from './qrStationCredentials'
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
type PendingScan = { sequence: number; qr: string; date?: string }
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
function isAcceptedScan(outcome: Result['outcome']) {
  return outcome === 'saved' || outcome === 'submitted' || outcome === 'already_present'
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
  courseId,
  courseName,
  date,
}: {
  userId: string
  courseId: string
  courseName: string
  date: string
}) {
  return <Scanner userId={userId} course={{ courseId, courseName, date }} />
}
export function QrStation({ connection }: { connection?: StationConnection }) {
  return <Scanner connection={connection} />
}

function ScannerAction({
  icon: Icon,
  label,
  onClick,
  primary,
  pressed,
}: {
  icon: LucideIcon
  label: string
  onClick: () => void
  primary?: boolean
  pressed?: boolean
}) {
  return (
    <button
      type="button"
      className={`icon-button size-11 shrink-0 ${primary ? 'primary' : ''}`}
      aria-label={label}
      aria-pressed={pressed}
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
  course?: { courseId: string; courseName: string; date: string }
  userId?: string
  connection?: StationConnection
}) {
  const { language, setLanguage } = useLanguage()
  const ar = language === 'ar'
  const cameraLabel = ar ? 'الكاميرا' : 'Camera'
  const station = !course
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
  const [session, setSession] = useState('')
  const [showStations, setShowStations] = useState(false)
  const [code, setCode] = useState(connection?.kind === 'code' ? connection.code : '')
  const [magicCode, setMagicCode] = useState(connection?.kind === 'link' ? connection.code : '')
  const [pairingRequested, setPairingRequested] = useState(Boolean(connection))
  const [pairing, setPairing] = useState(false)
  const [info, setInfo] = useState<Status | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [message, setMessage] = useState('')
  const [retryAvailable, setRetryAvailable] = useState(false)
  const paused = station && info?.enabled === false
  const cameraActive = active && !paused
  const sequence = useRef(1)
  const pending = useRef<PendingScan | null>(null)
  const stationDate = useRef<string | undefined>(undefined)
  const pairingInFlight = useRef(false)
  const pairRevision = useRef(0)
  const inFlight = useRef(false)
  const nextAllowed = useRef(0)
  const paired = useRef(false)
  const cardRemoved = useRef(false)
  const endpoint = station ? '/attendance-station' : `/api/attendance/qr/sessions/${session}`
  const audio = useRef<AudioContext | null>(null)
  const openSession = useRef('')
  useEffect(() => {
    return () => {
      void audio.current?.close().catch(() => {})
      audio.current = null
      const id = openSession.current
      if (userId && id) {
        void request(`/api/attendance/qr/sessions/${id}/end`, {}, userId).catch(() => {})
      }
    }
  }, [userId])
  const showStatus = useCallback(
    (next: Status) => {
      if (station && stationDate.current !== next.date) {
        stationDate.current = next.date
        pending.current = null
        setRetryAvailable(false)
        setResult(null)
      }
      paired.current = true
      setInfo(next)
      setMessage('')
      if (next.enabled === false) setResult(null)
      if (!pending.current) sequence.current = Math.max(sequence.current, next.nextSequence)
    },
    [station],
  )
  const getStatus = useCallback(async () => {
    return statusSchema.parse(
      await request(station ? `${endpoint}/status` : endpoint, undefined, userId),
    )
  }, [endpoint, station, userId])
  useEffect(() => {
    if (pairingRequested || (!station && !session)) return
    let cancelled = false
    let checking = false
    const poll = async () => {
      if (document.hidden || checking || pairingInFlight.current) return
      checking = true
      const currentPair = pairRevision.current
      try {
        const next = await getStatus()
        if (!cancelled && currentPair === pairRevision.current) showStatus(next)
      } catch (error) {
        if (currentPair !== pairRevision.current) return
        if (station && error instanceof RequestError && error.status === 401 && !paired.current)
          return
        if (!cancelled) {
          setActive(false)
          if (error instanceof RequestError && [401, 403, 410].includes(error.status)) {
            setInfo(null)
            setResult(null)
            pending.current = null
            stationDate.current = undefined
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
  }, [station, session, getStatus, showStatus, ar, pairingRequested])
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
      .catch(() =>
        setMessage(ar ? 'أبقِ الشاشة نشطة أثناء المسح.' : 'Keep the screen awake while scanning.'),
      )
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
      if (station && stationDate.current !== item.date) return
      pending.current = null
      setRetryAvailable(false)
      sequence.current = item.sequence + 1
      setResult(next)
      if (station && isAcceptedScan(next.outcome)) {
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
      } else if (!station) vibrateSavedPresent(next.outcome)
      // Time is read only after a scan response, never while rendering.
      // oxlint-disable-next-line react/purity
      nextAllowed.current = Date.now() + 1200
      const deadline = nextAllowed.current
      window.setTimeout(() => {
        if (cardRemoved.current && nextAllowed.current === deadline) setResult(null)
      }, 1200)
      setMessage('')
    } catch (error) {
      if (station && stationDate.current !== item.date) return
      if (station && error instanceof RequestError && error.status === 409) {
        try {
          showStatus(await getStatus())
        } catch {
          // Keep the original operation available while the station's date is unknown.
        }
        if (stationDate.current !== item.date) return
      }
      if (station && error instanceof RequestError && error.status === 423) {
        if (!retry) pending.current = null
        else setActive(false)
        setRetryAvailable(retry)
        setInfo((current) => current && { ...current, enabled: false })
        setResult(null)
        return
      }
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
      inFlight.current = false
    }
  }
  const scan = (qr: string) => {
    if (pending.current || inFlight.current || Date.now() < nextAllowed.current) return
    cardRemoved.current = false
    const item = {
      sequence: sequence.current,
      qr,
      ...(station ? { date: stationDate.current } : {}),
    }
    pending.current = item
    void send(item)
  }
  async function start() {
    if (!course) return
    try {
      const next = createSchema.parse(
        await request(
          '/api/attendance/qr/sessions',
          { courseId: course.courseId, date: course.date, mode: 'handheld' },
          userId,
        ),
      )
      setShowStations(false)
      openSession.current = next.sessionId
      setSession(next.sessionId)
      setInfo({
        courseName: course.courseName,
        date: course.date,
        expiresAt: next.expiresAt,
        nextSequence: 1,
      })
      sequence.current = 1
      setActive(true)
      setMessage('')
    } catch {
      setMessage(ar ? 'تعذر بدء الجلسة.' : 'Could not start session.')
    }
  }
  async function pair() {
    const submitted = magicCode || code.trim()
    if (!submitted || pairingInFlight.current) return
    pairingInFlight.current = true
    pairRevision.current += 1
    setPairing(true)
    try {
      const next = statusSchema.parse(
        await request('/attendance-station/pair', { code: submitted }),
      )
      sequence.current = 1
      stationDate.current = undefined
      showStatus(next)
      setCode('')
      setMagicCode('')
      setPairingRequested(false)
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
    try {
      showStatus(await getStatus())
      setResult(null)
      setActive(true)
    } catch {
      setMessage(ar ? 'تعذر استئناف الجلسة.' : 'Could not resume the session.')
    }
  }
  async function end() {
    setActive(false)
    if (session) {
      try {
        await request(`${endpoint}/end`, {}, userId)
      } catch {
        setMessage(ar ? 'تعذر إنهاء المحطة.' : 'Could not end station.')
        return
      }
    }
    openSession.current = ''
    setSession('')
    setInfo(null)
    setResult(null)
    pending.current = null
  }
  const text =
    result?.outcome === 'submitted'
      ? ar
        ? 'أُرسل للمراجعة'
        : 'Submitted for review'
      : result?.outcome === 'saved'
        ? ar
          ? 'تم تسجيل الحضور'
          : 'Present saved'
        : result?.outcome === 'already_present'
          ? ar
            ? 'الحضور مسجل مسبقاً'
            : 'Already present'
          : result?.outcome === 'already_marked'
            ? ar
              ? `الحضور مسجل: ${result.status ?? ''}`
              : `Attendance already marked: ${result.status ?? ''}`
            : ar
              ? 'اطلب المساعدة من المشرف'
              : 'Ask staff for help'
  const stop = () => {
    setActive(false)
    setResult(null)
  }
  const stopLabel = ar ? 'إيقاف' : 'Stop'
  const resumeLabel = ar ? 'تشغيل الكاميرا' : 'Start camera'
  const retryLabel = ar ? 'إعادة المحاولة' : 'Retry'
  const camera = cameraActive ? (
    <QrCamera
      active
      facing={facing}
      onCode={scan}
      onClear={() => {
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
  const accepted = result && isAcceptedScan(result.outcome)
  if (station) {
    return (
      <main id="main-content" className="qr-scanner qr-station" dir={ar ? 'rtl' : 'ltr'}>
        <header className="qr-station-header">
          <h1>{ar ? 'الحضور الذاتي' : 'Self check-in'}</h1>
          {!cameraActive && (
            <button
              type="button"
              lang={ar ? 'en' : 'ar'}
              onClick={() => setLanguage(ar ? 'en' : 'ar')}
            >
              {ar ? 'English' : 'العربية'}
            </button>
          )}
        </header>
        <div className="qr-station-layout">
          <div className="qr-station-view">
            {camera ? (
              <div className="qr-station-camera">
                {camera}
                {result && !message && (
                  <div
                    className={`qr-station-feedback ${accepted ? 'accepted' : 'problem'}`}
                    aria-hidden="true"
                  >
                    <span>{accepted ? <Check /> : <X />}</span>
                    <strong>{text}</strong>
                  </div>
                )}
              </div>
            ) : (
              <>
                <h2>{ar ? 'الكاميرا متوقفة' : 'Camera off'}</h2>
                {!info && !magicCode && (
                  <p>
                    {ar ? 'اربط الجهاز لتشغيل الكاميرا.' : 'Pair this device to enable the camera.'}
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
            {cameraActive && !result && (
              <h2>{ar ? 'اعرض رمز البطاقة أمام الكاميرا' : 'Show your QR code'}</h2>
            )}
            <p
              className={`qr-station-status ${cameraActive && result && !message ? 'sr-only' : ''}`}
              role="status"
              aria-live="polite"
            >
              {(paused && (ar ? 'المحطة متوقفة مؤقتًا' : 'Station paused')) ||
                message ||
                (result ? text : '')}
            </p>
            {info && !paused && (
              <>
                {active ? (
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
                {retryAvailable && (
                  <ScannerAction
                    icon={RotateCcw}
                    label={retryLabel}
                    onClick={() => pending.current && void send(pending.current, true)}
                  />
                )}
              </>
            )}
          </div>
        </div>
      </main>
    )
  }
  const context = info ?? course
  return (
    <section className="qr-scanner" dir={ar ? 'rtl' : 'ltr'}>
      <header className="qr-toolbar">
        <h1 className="sr-only">{ar ? 'ماسح الحضور' : 'Attendance scanner'}</h1>
        {context && (
          <p className="qr-session-context">
            <strong>{context.courseName}</strong> <bdi>{context.date}</bdi>
          </p>
        )}
        <div className="qr-toolbar-actions">
          {!session && (
            <>
              <ScannerAction
                primary
                icon={ScanLine}
                label={ar ? 'بدء المسح' : 'Start scanning'}
                onClick={() => void start()}
              />
              <ScannerAction
                icon={Monitor}
                label={ar ? 'إعداد التسجيل الذاتي' : 'Set up self-checkout'}
                pressed={showStations}
                onClick={() => setShowStations((current) => !current)}
              />
            </>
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
                    onClick={() => void resume()}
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
      <p role="status" aria-live="polite">
        {message ||
          (result ? `${text}${result.studentName ? ` · ${result.studentName}` : ''}` : '')}
      </p>
    </section>
  )
}
