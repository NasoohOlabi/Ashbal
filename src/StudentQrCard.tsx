import { Dialog } from '@base-ui/react/dialog'
import { QrCode, X } from 'lucide-react'
import QRCode from 'qrcode'
import { useRef, useState } from 'react'
import { z } from 'zod'
import { request } from './neon'
import { brandAsset } from './brand/assets'
import { qrCardTitle } from './qrCardPdf'

const responseSchema = z.object({
  cards: z.array(
    z.object({
      studentId: z.string(),
      name: z.string(),
      qr: z.string().regex(/^ABQ1\.[A-Za-z0-9_-]{22}$/),
    }),
  ),
})

type CardState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'ready'; name: string; qr: string }

export function StudentQrCard({
  studentId,
  userId,
  ar,
}: {
  studentId: string
  userId: string
  ar: boolean
}) {
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<CardState>({ kind: 'idle' })
  const sequence = useRef(0)
  const label = ar ? 'بطاقة رمز الطالب' : 'Student QR card'

  async function load() {
    const current = ++sequence.current
    setState({ kind: 'loading' })
    try {
      const response = responseSchema.parse(
        await request('/api/admin/qr-cards/export', userId, { studentIds: [studentId] }),
      )
      const card = response.cards.length === 1 ? response.cards[0] : undefined
      if (!card || card.studentId !== studentId) throw new Error('Student unavailable')
      if (current === sequence.current) setState({ kind: 'ready', name: card.name, qr: card.qr })
    } catch {
      if (current === sequence.current) setState({ kind: 'error' })
    }
  }

  const matrix =
    state.kind === 'ready' ? QRCode.create(state.qr, { errorCorrectionLevel: 'M' }).modules : null

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) void load()
        else {
          sequence.current++
          setState({ kind: 'idle' })
        }
      }}
    >
      <Dialog.Trigger className="icon-button" aria-label={label} title={label}>
        <QrCode size={20} aria-hidden="true" />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Popup
          className="fixed left-1/2 top-1/2 z-50 max-h-[90dvh] w-[min(90vw,24rem)] -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-xl bg-white p-6 text-slate-900 shadow-xl"
          dir={ar ? 'rtl' : 'ltr'}
        >
          <div className="flex items-center justify-between gap-4">
            <Dialog.Title className="text-xl font-semibold">{label}</Dialog.Title>
            <Dialog.Close
              className="icon-button"
              aria-label={ar ? 'إغلاق' : 'Close'}
              title={ar ? 'إغلاق' : 'Close'}
            >
              <X size={20} aria-hidden="true" />
            </Dialog.Close>
          </div>
          {state.kind === 'loading' && <p role="status">{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>}
          {state.kind === 'error' && (
            <div role="alert">
              <p>{ar ? 'تعذر تحميل البطاقة.' : 'Could not load the card.'}</p>
              <button type="button" onClick={() => void load()}>
                {ar ? 'إعادة المحاولة' : 'Retry'}
              </button>
            </div>
          )}
          {state.kind === 'ready' && matrix && (
            <div className="flex flex-col items-center gap-3 py-4">
              <img src={brandAsset('mark-light.png')} alt="" className="h-14 w-14 object-contain" />
              <p lang="ar" dir="rtl">
                {qrCardTitle}
              </p>
              <p className="font-semibold">{state.name}</p>
              <svg
                role="img"
                aria-label={label}
                viewBox={`0 0 ${matrix.size + 8} ${matrix.size + 8}`}
                className="h-56 w-56 max-w-full bg-white"
                shapeRendering="crispEdges"
              >
                <rect width="100%" height="100%" fill="white" />
                {Array.from({ length: matrix.size * matrix.size }, (_, index) => {
                  const x = index % matrix.size
                  const y = Math.floor(index / matrix.size)
                  return matrix.get(y, x) ? (
                    <rect key={index} x={x + 4} y={y + 4} width="1" height="1" fill="black" />
                  ) : null
                })}
              </svg>
            </div>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
