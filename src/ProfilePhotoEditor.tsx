import { Dialog } from '@base-ui/react/dialog'
import { DirectionProvider } from '@base-ui/react/direction-provider'
import { Slider } from '@base-ui/react/slider'
import { useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'

const previewSize = 256
const minimumZoom = 100

type Point = { x: number; y: number }
type Crop = Point & { zoom: number }

const arrowOffsets = new Map<string, Point>([
  ['ArrowLeft', { x: -1, y: 0 }],
  ['ArrowRight', { x: 1, y: 0 }],
  ['ArrowUp', { x: 0, y: -1 }],
  ['ArrowDown', { x: 0, y: 1 }],
])

function cropSize(photo: ImageBitmap, zoom: number) {
  return (Math.min(photo.width, photo.height) * minimumZoom) / zoom
}

function boundOffset(offset: number, dimension: number, size: number) {
  const limit = (dimension - size) / (size * 2)
  return Math.min(limit, Math.max(-limit, offset))
}

function boundCrop(photo: ImageBitmap, crop: Crop): Crop {
  const size = cropSize(photo, crop.zoom)
  return {
    zoom: crop.zoom,
    x: boundOffset(crop.x, photo.width, size),
    y: boundOffset(crop.y, photo.height, size),
  }
}

export function ProfilePhotoEditor({
  photo,
  ar,
  title,
  finalFocus,
  onCancel,
  onApply,
}: {
  photo: { id: number; bitmap: ImageBitmap } | null
  ar: boolean
  title: string
  finalFocus: RefObject<HTMLElement | null>
  onCancel: () => void
  onApply: (image: string) => void
}) {
  const preview = useRef<HTMLCanvasElement>(null)
  const direction = ar ? 'rtl' : 'ltr'
  return (
    <Dialog.Root open={photo !== null} onOpenChange={(open) => !open && onCancel()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="profile-photo-editor-backdrop" />
        <Dialog.Viewport className="profile-photo-editor-viewport">
          <Dialog.Popup
            className="profile-photo-editor panel"
            dir={direction}
            initialFocus={preview}
            finalFocus={finalFocus}
          >
            <Dialog.Title className="profile-photo-editor-title">{title}</Dialog.Title>
            {photo && (
              <DirectionProvider direction={direction}>
                <ProfilePhotoCrop
                  key={photo.id}
                  photo={photo.bitmap}
                  ar={ar}
                  preview={preview}
                  onApply={onApply}
                />
              </DirectionProvider>
            )}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function ProfilePhotoCrop({
  photo,
  ar,
  preview,
  onApply,
  applyLabel,
  disabled = false,
}: {
  photo: ImageBitmap
  ar: boolean
  preview: RefObject<HTMLCanvasElement | null>
  onApply: (image: string) => void
  applyLabel?: string
  disabled?: boolean
}) {
  const [crop, setCrop] = useState<Crop>({ zoom: minimumZoom, x: 0, y: 0 })
  const [error, setError] = useState(false)
  const drag = useRef<(Point & { pointerId: number }) | null>(null)

  useLayoutEffect(() => {
    const context = preview.current?.getContext('2d')
    if (!context) return
    const size = cropSize(photo, crop.zoom)
    // The matte also becomes the background of transparent uploads in the JPEG.
    context.fillStyle = '#fff'
    context.fillRect(0, 0, previewSize, previewSize)
    context.imageSmoothingQuality = 'high'
    context.drawImage(
      photo,
      (photo.width - size) / 2 - crop.x * size,
      (photo.height - size) / 2 - crop.y * size,
      size,
      size,
      0,
      0,
      previewSize,
      previewSize,
    )
  }, [crop, photo, preview])

  function move(x: number, y: number) {
    setCrop((current) => boundCrop(photo, { ...current, x: current.x + x, y: current.y + y }))
  }

  function zoomTo(zoom: number) {
    setCrop((current) => {
      const ratio = zoom / current.zoom
      return boundCrop(photo, { zoom, x: current.x * ratio, y: current.y * ratio })
    })
  }

  function apply() {
    if (disabled) return
    setError(false)
    try {
      const canvas = preview.current
      const image = canvas?.getContext('2d') && canvas.toDataURL('image/jpeg', 0.8)
      if (!image?.startsWith('data:image/jpeg;base64,') || image.length > 120_000) {
        setError(true)
        return
      }
      onApply(image)
    } catch {
      setError(true)
    }
  }

  return (
    <div className="profile-photo-editor-body">
      <canvas
        className="profile-photo-preview"
        ref={preview}
        width={previewSize}
        height={previewSize}
        role="img"
        aria-label={ar ? 'معاينة الصورة' : 'Photo preview'}
        aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
        tabIndex={disabled ? -1 : 0}
        onKeyDown={(event) => {
          if (disabled) return
          const offset = arrowOffsets.get(event.key)
          if (!offset) return
          event.preventDefault()
          move(offset.x / 32, offset.y / 32)
        }}
        onPointerDown={(event) => {
          if (disabled || event.button !== 0 || drag.current) return
          event.currentTarget.focus({ preventScroll: true })
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
        }}
        onPointerMove={(event) => {
          const last = drag.current
          if (disabled || !last || last.pointerId !== event.pointerId) return
          const size = event.currentTarget.getBoundingClientRect().width
          move((event.clientX - last.x) / size, (event.clientY - last.y) / size)
          drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
        }}
        onLostPointerCapture={(event) => {
          if (drag.current?.pointerId === event.pointerId) drag.current = null
        }}
      />
      <div className="profile-photo-editor-controls">
        <Dialog.Description className="muted">
          {ar
            ? 'اسحب الصورة أو استخدم مفاتيح الأسهم لتحريكها. كبّرها لزيادة مساحة الحركة.'
            : 'Drag the photo or use the arrow keys to move it. Zoom in to move it further.'}
        </Dialog.Description>
        <Slider.Root
          min={minimumZoom}
          max={400}
          step={5}
          value={crop.zoom}
          onValueChange={zoomTo}
          disabled={disabled}
        >
          <Slider.Label>{ar ? 'التكبير' : 'Zoom'}</Slider.Label>
          <Slider.Control className="profile-photo-zoom-control">
            <Slider.Track className="profile-photo-zoom-track">
              <Slider.Indicator className="profile-photo-zoom-indicator" />
              <Slider.Thumb className="profile-photo-zoom-thumb" />
            </Slider.Track>
          </Slider.Control>
        </Slider.Root>
        {error && (
          <p role="alert">
            {ar
              ? 'تعذر تطبيق التعديل. ألغِ التعديل واختر صورة جديدة أو التقطها.'
              : 'Could not apply the crop. Cancel and choose or take a new photo.'}
          </p>
        )}
        <div className="profile-photo-editor-actions">
          <Dialog.Close className="secondary" disabled={disabled}>
            {ar ? 'إلغاء' : 'Cancel'}
          </Dialog.Close>
          <button type="button" className="primary" onClick={apply} disabled={disabled}>
            {applyLabel ?? (ar ? 'تطبيق' : 'Apply')}
          </button>
        </div>
      </div>
    </div>
  )
}
