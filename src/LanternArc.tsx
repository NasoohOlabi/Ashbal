import { useEffect, useId, useRef } from 'react'
import type { DawnArtwork } from './dawnCalloutArt'

const watermarks = {
  tower:
    'M49 126V64h22v62M46 64h28L60 43ZM60 43v-7M54 82h12m-12 5h12m-7 12v15M289 126V64h22v62m-25-62h28l-14-21Zm14-21v-7m-6 46h12m-12 5h12m-7 12v15M80 126v-18h22m156 0h22v18',
  arch: 'M79 126V85c0-26 35-56 101-83 66 27 101 57 101 83v41M62 126h34m168 0h34',
  gate: 'M102 126l41-15V63l-41 23m156 40-41-15V63l41 23M114 122V85m11 33V79m10 35V74m111 48V85m-11 33V79m-10 35V74',
}

function WeakLanternLight({
  paused,
  haloFill,
  haloRadius,
}: {
  paused: boolean
  haloFill: string
  haloRadius: number
}) {
  const light = useRef<SVGGElement>(null)

  useEffect(() => {
    const wick = light.current
    if (!wick || paused) return

    const motion = window.matchMedia('(prefers-reduced-motion: no-preference)')
    let timer: number | undefined
    const clearBurst = () => {
      window.clearTimeout(timer)
      wick.removeAttribute('data-lantern-burst')
    }
    const sputter = () => {
      const chance = Math.random()
      const burst = chance < 0.2 ? 'single' : chance < 0.85 ? 'double' : 'triple'
      const duration = burst === 'single' ? 65 + Math.random() * 35 : 180 + Math.random() * 70
      wick.style.setProperty('--lantern-burst-duration', `${duration}ms`)
      wick.setAttribute('data-lantern-burst', burst)
      timer = window.setTimeout(() => {
        wick.removeAttribute('data-lantern-burst')
        wait()
      }, duration)
    }
    function wait() {
      timer = window.setTimeout(sputter, 280 + Math.random() * 240)
    }
    function syncMotion() {
      clearBurst()
      if (motion.matches && !document.hidden) wait()
    }
    syncMotion()
    motion.addEventListener('change', syncMotion)
    document.addEventListener('visibilitychange', syncMotion)

    return () => {
      clearBurst()
      motion.removeEventListener('change', syncMotion)
      document.removeEventListener('visibilitychange', syncMotion)
    }
  }, [paused])

  return (
    <g className="lantern-light" ref={light}>
      <circle cy="24" r={haloRadius} fill={haloFill} opacity="0.62" />
      <LanternGlass fill="#ffe1a0" core="#fffbea" />
    </g>
  )
}

function LanternGlass({ fill, core }: { fill: string; core: string }) {
  return (
    <>
      <path className="lantern-glass" fill={fill} d="M-10 14h20L7 34H-7Z" />
      <path
        className="lantern-core"
        fill={core}
        d="M0 19c.6 3.6 3.4 4.9 3.4 7.6a3.4 3.4 0 0 1-6.8 0c0-2.7 2.8-4 3.4-7.6Z"
      />
    </>
  )
}

export function LanternArc({
  litCount,
  total,
  tier,
  paused,
}: {
  litCount: number
  total: number
  tier: DawnArtwork
  paused: boolean
}) {
  const id = useId()
  const missed = total - litCount
  const archCount = Math.ceil(total / 14)
  const layered = archCount > 1
  const archGap = 55
  const artworkHeight = layered ? 96 + (archCount - 1) * archGap : 148
  const archRise = layered ? 20 : (38 * 148) / 128
  const haloRadius = layered ? 18 : 34
  const lampHalfWidth = layered ? 19 : 36

  return (
    <svg className="dawn-lantern-arc" height={artworkHeight} aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id={`${id}-halo`}>
          <stop offset="0" stopColor="#ffce66" stopOpacity="0.45" />
          <stop offset="0.42" stopColor="#ffce66" stopOpacity="0.22" />
          <stop offset="1" stopColor="#ffce66" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}-glass`} cx="50%" cy="46%" r="58%">
          <stop offset="0" stopColor="#ffda79" />
          <stop offset="1" stopColor="#cb701b" />
        </radialGradient>
        <g id={`${id}-frame`} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <circle cy="2.5" r="2.3" fill="none" />
          <path
            d="M0 5v2m-11 7h22c-2.1-1.6-2.4-3.3-5-4.9C4 8 1.8 7.9 0 6.7c-1.8 1.2-4 1.3-6 2.4-2.6 1.6-2.9 3.3-5 4.9Zm3.2 20.4h15.6l-4.6 4.4H-3.2L-7.8 34.4ZM0 39v3.8l1.7-1.7L0 39l-1.7 2.1Z"
            fill="currentColor"
            fillOpacity="0.4"
          />
          <path d="M-10 14h20L7 34H-7Z" fill="none" />
          <path
            d="M-5.2 15.2l1.6 17.5m8.8-17.5L3.6 32.7M-9.2 18h18.4m-16.5 13h14.6"
            stroke="#713b0c"
            strokeOpacity="0.62"
            strokeWidth="0.9"
            fill="none"
          />
        </g>
      </defs>
      <svg y={artworkHeight - 148} width="100%" height="148" viewBox="0 0 360 128">
        <g
          className="lantern-watermark"
          stroke="currentColor"
          fill="none"
          strokeWidth="1.15"
          strokeLinejoin="round"
        >
          <path d="M102 126V88c0-23 27-48 78-72 51 24 78 49 78 72v38M91 126h178" />
          <path d={watermarks[tier]} />
        </g>
      </svg>
      {Array.from({ length: archCount }, (_, archIndex) => {
        const start = Math.round((total * archIndex) / archCount)
        const end = Math.round((total * (archIndex + 1)) / archCount)
        const lampCount = end - start
        const archInset = layered ? 30 + 18 * (1 - archIndex / (archCount - 1)) : 30
        const archTop = layered ? 13 + archIndex * archGap : (34 * 148) / 128
        const archWidth = 360 - 2 * archInset
        const lampScale = layered ? 0.75 : Math.min(1, 10 / lampCount)
        // Fit the painted area at the ends. On short arches only the soft halos can blend.
        const spacing = lampCount === 1 ? 360 : archWidth / (lampCount - 1)
        const edge = lampCount === 1 ? 180 : archInset
        const spacingWidth = layered ? spacing : (spacing * lampHalfWidth) / 12
        const lampWidth = Math.min(2 * edge, 0.94 * spacingWidth)
        const guideCenter = archTop - archRise + 1.5
        const guideEnd = archTop + archRise + 1.5
        return (
          <g key={archIndex}>
            <svg
              width="100%"
              height={artworkHeight}
              viewBox={`0 0 360 ${artworkHeight}`}
              preserveAspectRatio="none"
            >
              <path
                className="lantern-guide"
                stroke="currentColor"
                strokeDasharray="1.5 3.5"
                strokeLinecap="round"
                d={`M${archInset} ${guideEnd}Q180 ${guideCenter} ${360 - archInset} ${guideEnd}`}
                fill="none"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            {Array.from({ length: lampCount }, (_, lampIndex) => {
              const index = start + lampIndex
              const progress = lampCount === 1 ? 0.5 : lampIndex / (lampCount - 1)
              const x = 360 - archInset - archWidth * progress
              const y = archTop + archRise * (2 * progress - 1) ** 2
              const off = index < Math.floor(missed / 2) || index >= total - Math.ceil(missed / 2)
              return (
                <svg
                  key={index}
                  data-dawn-lamp={off ? 'off' : 'lit'}
                  x={`${((x - lampWidth / 2) / 360) * 100}%`}
                  y={y}
                  width={`${(lampWidth / 360) * 100}%`}
                  height={44 * lampScale}
                  viewBox={`${-lampHalfWidth} 0 ${2 * lampHalfWidth} 44`}
                  preserveAspectRatio="xMidYMin meet"
                  overflow="visible"
                >
                  {off ? (
                    <WeakLanternLight
                      paused={paused}
                      haloFill={`url(#${id}-halo)`}
                      haloRadius={Math.min(20, haloRadius)}
                    />
                  ) : (
                    <g className="lantern-glow" style={{ animationDelay: `${-0.39 * index}s` }}>
                      <circle
                        className="lantern-halo"
                        cy="24"
                        r={haloRadius}
                        fill={`url(#${id}-halo)`}
                      />
                      <g className="lantern-light">
                        <LanternGlass fill={`url(#${id}-glass)`} core="#fffef0" />
                      </g>
                    </g>
                  )}
                  <use
                    className="lantern-frame"
                    href={`#${id}-frame`}
                    color={off ? '#5a676a' : '#ffda80'}
                    stroke="currentColor"
                    opacity={off ? 0.45 : 1}
                  />
                </svg>
              )
            })}
          </g>
        )
      })}
    </svg>
  )
}
