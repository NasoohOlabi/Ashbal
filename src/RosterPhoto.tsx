import { Dialog } from '@base-ui/react/dialog'
import { DirectionProvider } from '@base-ui/react/direction-provider'
import { Camera, ImagePlus, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { ProfilePhotoCrop } from './ProfilePhotoEditor'
import { decodeProfilePhotoFile } from './profilePhoto'
import { saveRosterPhoto, useRosterPhoto, type RosterPhotoKind } from './rosterPhotos'
import './roster-photo.css'

type PortraitSize = 'thumbnail' | 'detail' | 'preview'

export function RosterPortrait({
  image,
  size = 'detail',
  label = '',
}: {
  image: string | null | undefined
  size?: PortraitSize
  label?: string
}) {
  return image ? <PortraitImage key={image} image={image} size={size} label={label} /> : null
}

function PortraitImage({
  image,
  size,
  label,
}: {
  image: string
  size: PortraitSize
  label: string
}) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  if (status === 'failed') return null
  return (
    <img
      alt={label}
      className={`roster-portrait roster-portrait-${size}`}
      decoding="async"
      hidden={status !== 'ready'}
      src={image}
      onLoad={() => setStatus('ready')}
      onError={() => setStatus('failed')}
    />
  )
}

export function RosterPhotoThumbnail({
  userId,
  kind,
  id,
  refresh,
}: {
  userId: string
  kind: RosterPhotoKind
  id: string
  refresh?: number
}) {
  const anchor = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined')
  const { image } = useRosterPhoto(kind, id, visible ? userId : undefined, refresh)
  useEffect(() => {
    if (visible) return
    const cell = anchor.current?.parentElement
    if (!cell) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setVisible(true)
      },
      { rootMargin: '96px' },
    )
    observer.observe(cell)
    return () => observer.disconnect()
  }, [visible])
  if (!visible) return <span ref={anchor} hidden />
  return <RosterPortrait image={image} size="thumbnail" />
}

type PhotoActionProps = {
  userId: string
  kind: RosterPhotoKind
  id: string
  name: string
  ar: boolean
  photo: ReturnType<typeof useRosterPhoto>
}

export function RosterPhotoAction(props: PhotoActionProps) {
  const { ar } = props
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const label = ar ? 'الصورة الشخصية' : 'Profile photo'
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!saving) setOpen(next)
      }}
      disablePointerDismissal={saving}
    >
      <Dialog.Trigger className="icon-button roster-photo-action" aria-label={label} title={label}>
        {props.kind === 'student' && <RosterPortrait image={props.photo.image} />}
        <Camera size={20} aria-hidden="true" />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="profile-photo-editor-backdrop" />
        <Dialog.Viewport className="profile-photo-editor-viewport">
          <Dialog.Popup
            className="profile-photo-editor roster-photo-dialog panel"
            dir={ar ? 'rtl' : 'ltr'}
          >
            <header className="roster-photo-heading">
              <Dialog.Title className="profile-photo-editor-title">{label}</Dialog.Title>
              <bdi>{props.name}</bdi>
            </header>
            <RosterPhotoDialogContent
              {...props}
              saving={saving}
              setSaving={setSaving}
              close={() => setOpen(false)}
            />
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function RosterPhotoDialogContent({
  userId,
  kind,
  id,
  ar,
  photo,
  saving,
  setSaving,
  close,
}: PhotoActionProps & { saving: boolean; setSaving: (value: boolean) => void; close: () => void }) {
  const camera = useRef<HTMLInputElement>(null)
  const upload = useRef<HTMLInputElement>(null)
  const preview = useRef<HTMLCanvasElement>(null)
  const saveButton = useRef<HTMLButtonElement>(null)
  const bitmap = useRef<ImageBitmap | null>(null)
  const task = useRef<AbortController | null>(null)
  const [crop, setCrop] = useState<{ bitmap: ImageBitmap; id: number } | null>(null)
  const cropId = useRef(0)
  const [preparing, setPreparing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState<'decode' | 'save' | null>(null)
  const t = (en: string, arabic: string) => (ar ? arabic : en)
  const busy = preparing || saving
  const saveLabel = t('Save photo', 'حفظ الصورة')

  useEffect(
    () => () => {
      task.current?.abort()
      bitmap.current?.close()
    },
    [],
  )
  useEffect(() => {
    if (crop) preview.current?.focus({ preventScroll: true })
  }, [crop])
  useEffect(() => {
    if (removing) saveButton.current?.focus({ preventScroll: true })
  }, [removing])

  async function select({ currentTarget }: ChangeEvent<HTMLInputElement>) {
    const file = currentTarget.files?.[0]
    currentTarget.value = ''
    if (!file || task.current) return
    const controller = new AbortController()
    task.current = controller
    setPreparing(true)
    setError(null)
    try {
      const next = await decodeProfilePhotoFile(file)
      if (controller.signal.aborted) {
        next.close()
        return
      }
      bitmap.current?.close()
      bitmap.current = next
      setCrop({ bitmap: next, id: ++cropId.current })
      setRemoving(false)
    } catch {
      if (!controller.signal.aborted) setError('decode')
    } finally {
      if (!controller.signal.aborted) {
        task.current = null
        setPreparing(false)
      }
    }
  }

  function remove() {
    bitmap.current?.close()
    bitmap.current = null
    setCrop(null)
    setRemoving(true)
    setError(null)
  }

  async function save(image: string | null) {
    if (task.current) return
    const controller = new AbortController()
    task.current = controller
    setSaving(true)
    setError(null)
    try {
      await saveRosterPhoto(userId, kind, id, image, controller.signal)
      if (!controller.signal.aborted) {
        photo.replace(image)
        close()
      }
    } catch {
      if (!controller.signal.aborted) setError('save')
    } finally {
      if (!controller.signal.aborted) {
        task.current = null
        setSaving(false)
      }
    }
  }

  return (
    <>
      {!crop && !removing && (
        <RosterPortrait
          image={photo.image}
          size="preview"
          label={t('Photo preview', 'معاينة الصورة')}
        />
      )}
      <div className="roster-photo-sources">
        <input
          ref={camera}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={select}
        />
        <input
          ref={upload}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          hidden
          onChange={select}
        />
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => camera.current?.click()}
        >
          <Camera size={18} aria-hidden="true" />
          {t('Take photo', 'التقاط صورة')}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => upload.current?.click()}
        >
          <ImagePlus size={18} aria-hidden="true" />
          {t('Choose photo', 'اختيار صورة')}
        </button>
        {photo.image && !removing && (
          <button
            type="button"
            className="secondary roster-photo-remove"
            disabled={busy}
            onClick={remove}
          >
            <Trash2 size={18} aria-hidden="true" />
            {t('Remove photo', 'إزالة الصورة')}
          </button>
        )}
      </div>
      {photo.loading && !busy && (
        <p role="status" className="muted">
          {t('Loading photo…', 'جارٍ تحميل الصورة…')}
        </p>
      )}
      {photo.failed && (
        <div className="roster-photo-read-error">
          <p role="alert">{t('Could not load the photo.', 'تعذر تحميل الصورة.')}</p>
          <button type="button" className="secondary" disabled={busy} onClick={photo.retry}>
            {t('Retry', 'إعادة المحاولة')}
          </button>
        </div>
      )}
      {removing && (
        <p role="status" className="muted">
          {t('The photo will be removed when you save.', 'ستُزال الصورة عند الحفظ.')}
        </p>
      )}
      {busy && (
        <p role="status" className="muted">
          {saving
            ? t('Saving photo…', 'جارٍ حفظ الصورة…')
            : t('Preparing photo…', 'جارٍ تجهيز الصورة…')}
        </p>
      )}
      {error && (
        <p role="alert">
          {error === 'decode'
            ? t(
                'Choose a PNG, JPEG or WebP image up to 8 MB.',
                'اختر صورة PNG أو JPEG أو WebP بحجم لا يتجاوز ٨ ميغابايت.',
              )
            : t(
                'Could not save the photo. Try saving again.',
                'تعذر حفظ الصورة. حاول الحفظ مرة أخرى.',
              )}
        </p>
      )}
      {crop ? (
        <DirectionProvider direction={ar ? 'rtl' : 'ltr'}>
          <ProfilePhotoCrop
            key={crop.id}
            photo={crop.bitmap}
            ar={ar}
            preview={preview}
            disabled={busy}
            applyLabel={saveLabel}
            onApply={(image) => void save(image)}
          />
        </DirectionProvider>
      ) : (
        <div className="profile-photo-editor-actions">
          <Dialog.Close className="secondary" disabled={saving}>
            {t('Cancel', 'إلغاء')}
          </Dialog.Close>
          {removing && (
            <button
              ref={saveButton}
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => void save(null)}
            >
              {saveLabel}
            </button>
          )}
        </div>
      )}
    </>
  )
}
