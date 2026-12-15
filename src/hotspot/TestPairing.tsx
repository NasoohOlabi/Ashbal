import { Button } from '@base-ui/react/button'
import { Check, Copy, ScanLine, Square, TextCursorInput, X } from 'lucide-react'
import QRCode from 'qrcode'
import { useEffect, useRef, useState, type ComponentType } from 'react'
import { writeClipboard } from '../clipboard'
import { QrCamera } from '../QrCamera'

export function TestAction({
  icon: Icon,
  label,
  onClick,
  disabled,
  expanded,
}: {
  icon: ComponentType<{ size?: number; 'aria-hidden'?: boolean }>
  label: string
  onClick: () => void
  disabled?: boolean
  expanded?: boolean
}) {
  return (
    <Button
      type="button"
      className="icon-button"
      aria-label={label}
      title={label}
      aria-expanded={expanded}
      onClick={onClick}
      disabled={disabled}
    >
      <Icon size={20} aria-hidden />
    </Button>
  )
}

function PairingQr({ code, ar }: { code: string; ar: boolean }) {
  const [image, setImage] = useState<{ code: string; url: string }>()
  useEffect(() => {
    let active = true
    void QRCode.toDataURL(code, {
      errorCorrectionLevel: 'L',
      margin: 4,
      scale: 6,
      color: { dark: '#000000', light: '#ffffff' },
    }).then(
      (url) => {
        if (active) setImage({ code, url })
      },
      () => {
        if (active) setImage({ code, url: '' })
      },
    )
    return () => {
      active = false
    }
  }, [code])

  if (image?.code !== code) return null
  if (!image.url)
    return (
      <p role="status">
        {ar
          ? 'تعذّر عرض رمز QR. استخدم نص الاقتران.'
          : 'Could not display the QR. Use pairing text.'}
      </p>
    )
  return (
    <img className="hotspot-qr" src={image.url} alt={ar ? 'رمز QR للاقتران' : 'Pairing QR code'} />
  )
}

export function TestPairing({
  ar,
  title,
  instruction,
  code,
  receive,
  onCancel,
}: {
  ar: boolean
  title: string
  instruction: string
  code?: string
  receive?: (code: string) => void
  onCancel?: () => void
}) {
  const [camera, setCamera] = useState(false)
  const [showText, setShowText] = useState(false)
  const [received, setReceived] = useState('')
  const [cameraError, setCameraError] = useState(false)
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'manual'>('idle')
  const field = useRef<HTMLInputElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    heading.current?.focus()
  }, [])

  function submitCode(value: string) {
    setCamera(false)
    setReceived('')
    setCameraError(false)
    receive?.(value.trim())
  }

  async function copyCode() {
    if (!code) return
    try {
      await writeClipboard(code)
      setCopyState('copied')
    } catch {
      field.current?.focus()
      field.current?.select()
      setCopyState('manual')
    }
  }

  function startCamera() {
    setCameraError(false)
    setShowText(false)
    setCopyState('idle')
    setReceived('')
    setCamera(true)
  }

  const textLabel = showText
    ? ar
      ? 'إخفاء نص الاقتران'
      : 'Hide pairing text'
    : ar
      ? 'إظهار نص الاقتران'
      : 'Show pairing text'

  return (
    <section className="panel hotspot-panel hotspot-pairing" aria-labelledby="hotspot-pair-title">
      <div className="hotspot-panel-heading">
        <h2 id="hotspot-pair-title" ref={heading} tabIndex={-1}>
          {title}
        </h2>
        <div className="hotspot-actions">
          {receive && (
            <TestAction
              icon={camera ? Square : ScanLine}
              label={
                camera ? (ar ? 'إيقاف الكاميرا' : 'Stop camera') : ar ? 'مسح الرمز' : 'Scan code'
              }
              onClick={camera ? () => setCamera(false) : startCamera}
            />
          )}
          {(receive || code) && (
            <TestAction
              icon={TextCursorInput}
              label={textLabel}
              expanded={showText}
              onClick={() => {
                setShowText(!showText)
                setCamera(false)
                setCopyState('idle')
                setReceived('')
              }}
            />
          )}
          {onCancel && (
            <TestAction
              icon={X}
              label={ar ? 'إلغاء الاقتران' : 'Cancel pairing'}
              onClick={onCancel}
            />
          )}
        </div>
      </div>
      <p className="muted" role="status">
        {instruction}
      </p>
      {cameraError && (
        <p className="hotspot-problem" role="alert">
          {ar
            ? 'الكاميرا غير متاحة. استخدم نص الاقتران أو تحقق من أذونات الكاميرا.'
            : 'Camera unavailable. Use pairing text or check camera permissions.'}
        </p>
      )}
      {camera && receive ? (
        <QrCamera
          active
          facing="environment"
          onCode={submitCode}
          onClear={() => {}}
          onError={() => {
            setCamera(false)
            setCameraError(true)
          }}
          onPause={() => setCamera(false)}
        />
      ) : (
        code && !showText && <PairingQr code={code} ar={ar} />
      )}
      {showText && (
        <div className="hotspot-pair-text">
          <p className="muted">
            {ar
              ? 'شارك الرموز مع الجهاز الآخر فقط.'
              : 'Share codes only with the other test device.'}
          </p>
          {code && (
            <div className="hotspot-field-action">
              <label>
                {ar ? 'رمز الاقتران' : 'Pairing code'}
                <input ref={field} dir="ltr" spellCheck={false} readOnly value={code} />
              </label>
              <TestAction
                icon={copyState === 'copied' ? Check : Copy}
                label={ar ? 'نسخ رمز الاقتران' : 'Copy pairing code'}
                onClick={() => void copyCode()}
              />
            </div>
          )}
          {copyState !== 'idle' && (
            <p className="muted" role="status">
              {copyState === 'copied'
                ? ar
                  ? 'تم نسخ الرمز.'
                  : 'Code copied.'
                : ar
                  ? 'انسخ النص المحدد.'
                  : 'Copy the selected text.'}
            </p>
          )}
          {receive && (
            <form
              className="hotspot-field-action"
              onSubmit={(event) => {
                event.preventDefault()
                if (received.trim()) submitCode(received)
              }}
            >
              <label>
                {ar ? 'الرمز المستلَم' : 'Received code'}
                <input
                  dir="ltr"
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={received}
                  onChange={(event) => setReceived(event.target.value)}
                />
              </label>
              <Button
                className="icon-button"
                type="submit"
                disabled={!received.trim()}
                title={ar ? 'استخدام الرمز' : 'Use code'}
                aria-label={ar ? 'استخدام الرمز' : 'Use code'}
              >
                <Check size={20} aria-hidden />
              </Button>
            </form>
          )}
        </div>
      )}
    </section>
  )
}
