import { Button } from '@base-ui/react/button'
import { Plus, Power, RadioTower, RotateCcw, Smartphone, Unplug } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { LanguageSwitch } from '../i18n'
import { useLanguage } from '../useLanguage'
import { WorkspacePageHeader } from '../WorkspacePageHeader'
import { createHost, createStation, type Card, type Phase, type Slot, type Snapshot } from './peer'
import { TestAction, TestPairing } from './TestPairing'
import './hotspot.css'

const slots: Slot[] = [1, 2, 3]
const cards: Card[] = ['A', 'B', 'C']
const empty: Snapshot = {
  peers: { 1: 'idle', 2: 'idle', 3: 'idle' },
  cards: [],
  repeats: 0,
  last: null,
}

type Role = 'host' | 'station'
type Session =
  | { role: 'host'; peer: ReturnType<typeof createHost> }
  | { role: 'station'; peer: ReturnType<typeof createStation> }
type Pairing =
  | { kind: 'offering' | 'connecting'; slot: Slot }
  | { kind: 'offer' | 'response'; slot: Slot; code: string }
  | { kind: 'joining' }
type Problem = 'offer' | 'answer' | 'join'

const phases: Record<Phase, { en: string; ar: string }> = {
  idle: { en: 'Available', ar: 'متاحة' },
  pairing: { en: 'Pairing', ar: 'جارٍ الاقتران' },
  connected: { en: 'Connected', ar: 'متصلة' },
  failed: { en: 'Connection failed', ar: 'تعذّر الاتصال' },
}

const problems: Record<Problem, { en: string; ar: string }> = {
  offer: {
    en: 'Could not create a pairing code. Check that the hotspot is on and retry.',
    ar: 'تعذّر إنشاء رمز الاقتران. تحقق من تشغيل نقطة الاتصال ثم أعد المحاولة.',
  },
  answer: {
    en: 'Could not use that reply. Use the reply from this station or start pairing again.',
    ar: 'تعذّر استخدام هذا الرد. استخدم رد هذه المحطة أو ابدأ الاقتران مجددًا.',
  },
  join: {
    en: 'Could not join with that code. Use the latest code from the host.',
    ar: 'تعذّر الانضمام بهذا الرمز. استخدم أحدث رمز من الجهاز المضيف.',
  },
}

function TestPhase({ phase, ar }: { phase: Phase; ar: boolean }) {
  return (
    <span className="hotspot-phase" data-phase={phase} role="status">
      {phases[phase][ar ? 'ar' : 'en']}
    </span>
  )
}

function TestResults({ snapshot, ar }: { snapshot: Snapshot; ar: boolean }) {
  const { last } = snapshot
  const unique = ar ? 'البطاقات المختلفة' : 'Unique cards'
  const repeats = ar ? 'المسحات المكررة' : 'Repeat scans'
  return (
    <section
      className="panel hotspot-panel hotspot-results"
      aria-labelledby="hotspot-results-title"
    >
      <h2 id="hotspot-results-title">{ar ? 'النتائج المشتركة' : 'Shared results'}</h2>
      <div className="hotspot-metrics">
        <div>
          <output aria-label={unique}>{snapshot.cards.length}</output>
          <span>{unique}</span>
        </div>
        <div>
          <output aria-label={repeats}>{snapshot.repeats}</output>
          <span>{repeats}</span>
        </div>
      </div>
      <p className="muted" role="status">
        {last ? (
          <>
            {ar ? 'آخر بطاقة' : 'Last card'} <bdi>{last.card}</bdi>
            {' · '}
            {ar ? `المحطة ${last.slot}` : `Station ${last.slot}`}
            {' · '}
            {last.duplicate ? (ar ? 'مكررة' : 'Duplicate') : ar ? 'جديدة' : 'New'}
          </>
        ) : ar ? (
          'لم تُرسل أي بطاقة بعد.'
        ) : (
          'No cards sent yet.'
        )}
      </p>
    </section>
  )
}

export default function HotspotTest() {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const [role, setRole] = useState<Role | null>(null)
  const [snapshot, setSnapshot] = useState(empty)
  const [pairing, setPairing] = useState<Pairing | null>(null)
  const [stationSlot, setStationSlot] = useState<Slot | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  const session = useRef<Session | null>(null)
  const generation = useRef(0)
  const attempt = useRef(0)
  const heading = useRef<HTMLSpanElement>(null)
  const supported =
    typeof RTCPeerConnection === 'function' && typeof globalThis.crypto?.randomUUID === 'function'

  const dispose = useCallback(() => {
    generation.current++
    attempt.current++
    const active = session.current
    session.current = null
    active?.peer.close()
  }, [])

  const reset = useCallback(() => {
    dispose()
    setSnapshot(empty)
    setPairing(null)
    setStationSlot(null)
    setProblem(null)
  }, [dispose])

  const end = useCallback(() => {
    reset()
    setRole(null)
  }, [reset])

  useEffect(() => {
    const clear = () => flushSync(end)
    window.addEventListener('pagehide', clear)
    return () => {
      window.removeEventListener('pagehide', clear)
      dispose()
    }
  }, [dispose, end])

  function start(next: Role) {
    setRole(next)
    setProblem(null)
    heading.current?.focus()
  }

  function openSession(next: Role) {
    const current = ++generation.current
    const update = (state: Snapshot) => {
      if (current !== generation.current) return
      setSnapshot(state)
      setPairing((pair) => {
        if (!pair || !('slot' in pair)) return pair
        const phase = state.peers[pair.slot]
        return phase === 'connected' || phase === 'failed' ? null : pair
      })
    }
    const active: Session =
      next === 'host'
        ? { role: 'host', peer: createHost(update) }
        : { role: 'station', peer: createStation(update) }
    session.current = active
    return active
  }

  async function offer(slot: Slot) {
    const current = ++attempt.current
    setProblem(null)
    setPairing({ kind: 'offering', slot })
    try {
      const active = session.current ?? openSession('host')
      if (active.role !== 'host') return
      const code = await active.peer.offer(slot)
      if (current === attempt.current) {
        setPairing((phase) => (phase?.kind === 'offering' ? { kind: 'offer', slot, code } : phase))
      }
    } catch {
      if (current !== attempt.current) return
      setPairing(null)
      setProblem('offer')
    }
  }

  async function answer(slot: Slot, offerCode: string, response: string) {
    const active = session.current
    if (active?.role !== 'host') return
    const current = ++attempt.current
    setProblem(null)
    setPairing({ kind: 'connecting', slot })
    try {
      await active.peer.answer(slot, response)
    } catch {
      if (current !== attempt.current) return
      setPairing((phase) =>
        phase?.kind === 'connecting' ? { kind: 'offer', slot, code: offerCode } : phase,
      )
      setProblem('answer')
    }
  }

  async function join(code: string) {
    const current = ++attempt.current
    setProblem(null)
    setPairing({ kind: 'joining' })
    try {
      const active = session.current ?? openSession('station')
      if (active.role !== 'station') return
      const response = await active.peer.join(code)
      if (current !== attempt.current) return
      setStationSlot(response.slot)
      setPairing({ kind: 'response', ...response })
    } catch {
      if (current !== attempt.current) return
      reset()
      setProblem('join')
    }
  }

  function remove(slot: Slot) {
    if (session.current?.role !== 'host') return
    if (pairing && 'slot' in pairing && pairing.slot === slot) {
      attempt.current++
      setPairing(null)
    }
    setProblem(null)
    session.current.peer.remove(slot)
  }

  function send(card: Card) {
    if (session.current?.role === 'station') session.current.peer.send(card)
  }

  const stationPhase = stationSlot === null ? 'idle' : snapshot.peers[stationSlot]

  return (
    <main className="hotspot-test" lang={language} dir={ar ? 'rtl' : 'ltr'}>
      <WorkspacePageHeader
        title={
          <span ref={heading} tabIndex={-1}>
            {ar ? 'اختبار نقطة الاتصال' : 'Hotspot test'}
          </span>
        }
        actions={
          <div className="header-actions">
            {role && (
              <TestAction
                icon={Power}
                label={ar ? 'إنهاء الاختبار' : 'End test'}
                onClick={() => {
                  end()
                  heading.current?.focus()
                }}
              />
            )}
            <LanguageSwitch />
          </div>
        }
      >
        <p className="muted">
          {ar
            ? 'وصّل الأجهزة بنقطة الاتصال نفسها. البطاقات تجريبية ولا يُسجَّل أي حضور.'
            : 'Connect all devices to the same hotspot. Sample cards only. No attendance is recorded.'}
        </p>
      </WorkspacePageHeader>
      {!supported ? (
        <p className="panel hotspot-problem" role="alert">
          {ar
            ? 'هذا المتصفح لا يدعم الاتصال المباشر بين الأجهزة. استخدم متصفحًا حديثًا.'
            : 'This browser cannot connect devices directly. Use a current browser.'}
        </p>
      ) : !role ? (
        <section
          className="panel hotspot-panel hotspot-choice"
          aria-labelledby="hotspot-choice-title"
        >
          <h2 id="hotspot-choice-title">
            {ar ? 'اختر دور هذا الجهاز' : 'Choose this device’s role'}
          </h2>
          <div className="hotspot-roles">
            <div>
              <Button className="secondary" onClick={() => start('host')}>
                <RadioTower size={20} aria-hidden />
                {ar ? 'استضافة الاختبار' : 'Host test'}
              </Button>
              <p className="muted">
                {ar ? 'اربط ما يصل إلى ثلاث محطات.' : 'Pair up to three stations.'}
              </p>
            </div>
            <div>
              <Button className="secondary" onClick={() => start('station')}>
                <Smartphone size={20} aria-hidden />
                {ar ? 'الانضمام إلى الاختبار' : 'Join test'}
              </Button>
              <p className="muted">
                {ar
                  ? 'اتصل بالمضيف وأرسل بطاقات تجريبية.'
                  : 'Connect to the host and send sample cards.'}
              </p>
            </div>
          </div>
        </section>
      ) : (
        <>
          {problem && (
            <p className="hotspot-problem" role="alert">
              {problems[problem][language]}
            </p>
          )}
          <div className="hotspot-layout">
            {role === 'host' && (
              <>
                <section
                  className="panel hotspot-panel hotspot-peers"
                  aria-labelledby="hotspot-peers-title"
                >
                  <h2 id="hotspot-peers-title">{ar ? 'المحطات' : 'Stations'}</h2>
                  <ul className="hotspot-peer-list">
                    {slots.map((slot) => {
                      const phase = snapshot.peers[slot]
                      const active = pairing && 'slot' in pairing && pairing.slot === slot
                      return (
                        <li key={slot} data-active={active || undefined}>
                          <span>{ar ? `المحطة ${slot}` : `Station ${slot}`}</span>
                          <TestPhase phase={active ? 'pairing' : phase} ar={ar} />
                          {phase === 'connected' ? (
                            <TestAction
                              icon={Unplug}
                              label={ar ? `فصل المحطة ${slot}` : `Disconnect station ${slot}`}
                              onClick={() => remove(slot)}
                            />
                          ) : (
                            <TestAction
                              icon={phase === 'failed' ? RotateCcw : Plus}
                              label={ar ? `إقران المحطة ${slot}` : `Pair station ${slot}`}
                              onClick={() => void offer(slot)}
                              disabled={pairing !== null}
                            />
                          )}
                        </li>
                      )
                    })}
                  </ul>
                </section>
                {pairing && 'slot' in pairing && (
                  <TestPairing
                    key={pairing.kind}
                    ar={ar}
                    title={ar ? `إقران المحطة ${pairing.slot}` : `Pair station ${pairing.slot}`}
                    instruction={
                      pairing.kind === 'offer'
                        ? ar
                          ? 'اختر الانضمام على جهاز المحطة وامسح هذا الرمز هناك. ثم امسح رد المحطة هنا.'
                          : 'Choose Join test on the station and scan this code there. Then scan its reply here.'
                        : pairing.kind === 'offering'
                          ? ar
                            ? 'جارٍ إنشاء رمز الاقتران…'
                            : 'Creating pairing code…'
                          : ar
                            ? 'جارٍ الاتصال بالمحطة…'
                            : 'Connecting to the station…'
                    }
                    code={pairing.kind === 'offer' ? pairing.code : undefined}
                    receive={
                      pairing.kind === 'offer'
                        ? (code) => void answer(pairing.slot, pairing.code, code)
                        : undefined
                    }
                    onCancel={() => remove(pairing.slot)}
                  />
                )}
              </>
            )}
            {role === 'station' &&
              (stationPhase === 'connected' || stationPhase === 'failed' ? (
                <section
                  className="panel hotspot-panel hotspot-peers"
                  aria-labelledby="hotspot-station-title"
                >
                  <div className="hotspot-panel-heading">
                    <h2 id="hotspot-station-title">
                      {ar ? `المحطة ${stationSlot}` : `Station ${stationSlot}`}
                    </h2>
                    <TestPhase phase={stationPhase} ar={ar} />
                    <TestAction
                      icon={stationPhase === 'failed' ? RotateCcw : Unplug}
                      label={
                        stationPhase === 'failed'
                          ? ar
                            ? 'إعادة الاقتران'
                            : 'Retry pairing'
                          : ar
                            ? 'فصل المحطة'
                            : 'Disconnect station'
                      }
                      onClick={reset}
                    />
                  </div>
                  {stationPhase === 'connected' ? (
                    <>
                      <p className="muted">
                        {ar
                          ? 'أرسل البطاقة نفسها مرتين لاختبار التكرار.'
                          : 'Send the same card twice to test repeats.'}
                      </p>
                      <div className="hotspot-card-buttons">
                        {cards.map((card) => {
                          const label = ar ? `إرسال البطاقة ${card}` : `Send card ${card}`
                          return (
                            <Button
                              className="secondary"
                              key={card}
                              aria-label={label}
                              title={label}
                              onClick={() => send(card)}
                            >
                              <bdi>{card}</bdi>
                            </Button>
                          )
                        })}
                      </div>
                    </>
                  ) : (
                    <p className="muted">
                      {ar
                        ? 'ابدأ اقترانًا جديدًا على المضيف ثم أعد المحاولة.'
                        : 'Start a new pairing on the host, then retry here.'}
                    </p>
                  )}
                </section>
              ) : (
                <TestPairing
                  key={pairing?.kind ?? 'receive'}
                  ar={ar}
                  title={ar ? 'الاتصال بالمضيف' : 'Connect to the host'}
                  instruction={
                    pairing?.kind === 'response'
                      ? ar
                        ? 'امسح رمز الرد هذا على المضيف لإتمام الاقتران.'
                        : 'Scan this reply on the host to finish pairing.'
                      : pairing?.kind === 'joining'
                        ? ar
                          ? 'جارٍ إنشاء رمز الرد…'
                          : 'Creating reply code…'
                        : ar
                          ? 'اختر الاستضافة واقرن محطة على المضيف، ثم امسح رمزه هنا.'
                          : 'Choose Host test and pair a station on the host, then scan its code here.'
                  }
                  code={pairing?.kind === 'response' ? pairing.code : undefined}
                  receive={pairing ? undefined : (code) => void join(code)}
                  onCancel={pairing ? reset : undefined}
                />
              ))}
            <TestResults snapshot={snapshot} ar={ar} />
          </div>
        </>
      )}
    </main>
  )
}
