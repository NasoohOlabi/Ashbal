import { Check, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

type CameraProps = {
  active: boolean
  facing: 'user' | 'environment'
  allowCardChanges?: boolean
  feedback?: { kind: 'accepted' | 'problem'; text: string }
  onCode: (code: string) => void
  onClear: () => void
  onError: (message: string) => void
  onPause: () => void
}

// Frames and decoded values stay in memory and are never sent to a service.
export function QrCamera({
  active,
  facing,
  allowCardChanges = false,
  feedback,
  onCode,
  onClear,
  onError,
  onPause,
}: CameraProps) {
  const video = useRef<HTMLVideoElement>(null)
  const opening = useRef(Promise.resolve())
  const callbacks = useRef({ onCode, onClear, onError, onPause })
  useEffect(() => {
    callbacks.current = { onCode, onClear, onError, onPause }
  }, [onCode, onClear, onError, onPause])
  const [actual, setActual] = useState('')
  const [mirror, setMirror] = useState(false)

  useEffect(() => {
    if (!active) return
    let cancelled = false
    let stream: MediaStream | undefined
    let timer = 0
    let held: string | null = null
    let absentFrames = 0
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d', { willReadFrequently: true })
    const stop = () => {
      cancelled = true
      window.clearTimeout(timer)
      stream?.getTracks().forEach((track) => track.stop())
      if (video.current) video.current.srcObject = null
    }
    const visibility = () => {
      if (document.hidden) {
        stop()
        callbacks.current.onPause()
      }
    }
    document.addEventListener('visibilitychange', visibility)
    async function start() {
      try {
        if (!context || !navigator.mediaDevices?.getUserMedia) throw new Error('camera')
        const decoder = (await import('jsqr')).default
        if (cancelled) return
        const next = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: facing } },
        })
        if (cancelled) {
          next.getTracks().forEach((track) => track.stop())
          return
        }
        stream = next
        const track = next.getVideoTracks()[0]
        setActual(track?.label || '')
        setMirror((track?.getSettings().facingMode ?? facing) === 'user')
        track?.addEventListener('ended', () => {
          if (!cancelled) callbacks.current.onPause()
        })
        const element = video.current
        if (!element) return
        element.srcObject = next
        await element.play()
        const scan = () => {
          if (cancelled) return
          if (element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
            const side = Math.min(element.videoWidth, element.videoHeight)
            if (side > 0) {
              const size = Math.min(side, 640)
              canvas.width = size
              canvas.height = size
              context?.drawImage(
                element,
                (element.videoWidth - side) / 2,
                (element.videoHeight - side) / 2,
                side,
                side,
                0,
                0,
                size,
                size,
              )
              const frame = context?.getImageData(0, 0, size, size)
              const code =
                frame && decoder(frame.data, size, size, { inversionAttempts: 'dontInvert' })
              if (code) {
                absentFrames = 0
                if (held === null || (allowCardChanges && code.data !== held)) {
                  held = code.data
                  callbacks.current.onCode(code.data)
                }
              } else if (++absentFrames >= 4 && held !== null) {
                held = null
                callbacks.current.onClear()
              }
            }
          }
          timer = window.setTimeout(scan, 150)
        }
        scan()
      } catch {
        if (!cancelled) callbacks.current.onError('camera')
      }
    }
    // Let a superseded request release its stream before opening another camera.
    opening.current = opening.current.then(start)
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      stop()
    }
  }, [active, facing, allowCardChanges])

  return (
    <div className="qr-camera-preview">
      <div className="qr-camera">
        <video
          ref={video}
          autoPlay
          muted
          playsInline
          className={mirror ? 'qr-camera-mirrored' : undefined}
        />
        <span className="qr-camera-guide" aria-hidden="true" />
        {actual && <small>{actual}</small>}
      </div>
      {feedback && (
        <div className={`qr-camera-feedback ${feedback.kind}`} aria-hidden="true">
          <span>{feedback.kind === 'accepted' ? <Check /> : <X />}</span>
          <strong>{feedback.text}</strong>
        </div>
      )}
    </div>
  )
}
