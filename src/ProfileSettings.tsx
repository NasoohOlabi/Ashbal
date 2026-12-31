import { StudentAchievements } from './StudentAchievements'
import { WorkspaceBackButton } from './WorkspaceBackButton'
import { useEffect, useRef, useState } from 'react'
import { Camera, ImagePlus, Pencil, Trash2, UserRound } from 'lucide-react'
import type { ChangeEvent } from 'react'
import { useLanguage } from './useLanguage'
import { returnToParent } from './queryState'
import type { Profile } from './ProfileMenu'
import { WorkspaceNavigation } from './WorkspaceNavigation'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import { InvitationProfileForm } from './InvitationProfile'
import { ProfilePhotoEditor } from './ProfilePhotoEditor'
import { decodeProfilePhotoFile } from './profilePhoto'

async function decodeCurrentPhoto(url: string, signal: AbortSignal) {
  const image = new Image()
  image.crossOrigin = 'anonymous'
  const releaseImage = () => image.removeAttribute('src')
  signal.addEventListener('abort', releaseImage, { once: true })
  try {
    image.src = url
    await image.decode()
    return await createImageBitmap(image)
  } finally {
    signal.removeEventListener('abort', releaseImage)
    releaseImage()
  }
}

export function ProfileSettings({
  profile,
  signOut,
  role,
  studentUserId,
  guardian = false,
  offline = false,
}: {
  profile: Profile
  signOut: () => void
  studentUserId?: string
  guardian?: boolean
  offline?: boolean
  role: 'administrator' | 'teacher' | 'student'
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const [nameDraft, setName] = useState<{ value: string; previousName: string }>()
  const [imageDraft, setImage] = useState<string | null>()
  const name = nameDraft?.value ?? profile.name
  const image = imageDraft === undefined ? profile.image : imageDraft
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [failedImage, setFailedImage] = useState<string | null>(null)
  const [editorPhoto, setEditorPhoto] = useState<{ id: number; bitmap: ImageBitmap } | null>(null)
  const photoSequence = useRef(0)
  const photoRequest = useRef<AbortController | null>(null)
  const photoSource = useRef<ImageBitmap | null>(null)
  const photoTrigger = useRef<HTMLElement | null>(null)
  useEffect(
    () => () => {
      photoRequest.current?.abort()
      photoSource.current?.close()
    },
    [],
  )
  function closeEditor() {
    photoSource.current?.close()
    photoSource.current = null
    setEditorPhoto(null)
  }
  async function openEditor(source: File | string, trigger: HTMLElement) {
    photoRequest.current?.abort()
    const request = new AbortController()
    photoRequest.current = request
    photoTrigger.current = trigger
    closeEditor()
    setError('')
    setPreparing(true)
    try {
      const bitmap =
        typeof source === 'string'
          ? await decodeCurrentPhoto(source, request.signal)
          : await decodeProfilePhotoFile(source)
      if (request.signal.aborted) {
        bitmap.close()
        return
      }
      photoSource.current = bitmap
      setEditorPhoto({ id: ++photoSequence.current, bitmap })
    } catch {
      if (!request.signal.aborted) {
        setError(
          typeof source === 'string'
            ? ar
              ? 'تعذر تعديل هذه الصورة. اختر صورة جديدة أو التقطها.'
              : 'This photo could not be edited. Choose or take a new photo.'
            : ar
              ? 'اختر صورة PNG أو JPEG أو WebP بحجم لا يتجاوز ٨ ميغابايت.'
              : 'Choose a PNG, JPEG or WebP image up to 8 MB.',
        )
      }
    } finally {
      if (!request.signal.aborted) {
        photoRequest.current = null
        setPreparing(false)
      }
    }
  }
  function selectImage({ currentTarget }: ChangeEvent<HTMLInputElement>) {
    const file = currentTarget.files?.[0]
    currentTarget.value = ''
    if (file && !busy) void openEditor(file, currentTarget)
  }
  const editLabel = ar ? 'تعديل الصورة' : 'Edit photo'
  const form = (
    <div className="profile-settings">
      <form
        className="panel"
        aria-labelledby="profile-appearance-title"
        onSubmit={async (event) => {
          event.preventDefault()
          if (busy || preparing || editorPhoto) return
          setBusy(true)
          setError('')
          setSaved(false)
          try {
            await profile.update(
              name.trim(),
              image === profile.image ? undefined : image,
              nameDraft?.previousName,
            )
            setImage(undefined)
            setName(undefined)
            setSaved(true)
          } catch {
            setError(
              ar
                ? 'تعذر حفظ الملف الشخصي. حاول مرة أخرى.'
                : 'Could not save your profile. Please try again.',
            )
          } finally {
            setBusy(false)
          }
        }}
      >
        <h2 id="profile-appearance-title">
          {offline ? (ar ? 'اسم العرض' : 'Display name') : ar ? 'الاسم والصورة' : 'Name and photo'}
        </h2>
        {!offline && (
          <div className="profile-photo-row">
            <div className="profile-photo">
              {image && image !== failedImage ? (
                <img src={image} alt="" onError={() => setFailedImage(image)} />
              ) : (
                <UserRound size={36} aria-hidden="true" />
              )}
            </div>
            <div>
              <label
                className="secondary profile-upload"
                title={ar ? 'اختيار صورة' : 'Choose photo'}
              >
                <ImagePlus size={20} aria-hidden="true" />
                {role === 'student' && <span>{ar ? 'اختيار صورة' : 'Choose photo'}</span>}
                <input
                  aria-label={ar ? 'اختيار صورة' : 'Choose photo'}
                  disabled={busy}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={selectImage}
                />
              </label>
              <label className="secondary profile-upload" title={ar ? 'التقاط صورة' : 'Take photo'}>
                <Camera size={20} aria-hidden="true" />
                {role === 'student' && <span>{ar ? 'التقاط صورة' : 'Take photo'}</span>}
                <input
                  aria-label={ar ? 'التقاط صورة' : 'Take photo'}
                  disabled={busy}
                  type="file"
                  accept="image/*"
                  capture="user"
                  onChange={selectImage}
                />
              </label>
              {image && (
                <button
                  type="button"
                  className="secondary profile-photo-action"
                  aria-label={editLabel}
                  title={editLabel}
                  disabled={busy}
                  onClick={(event) => void openEditor(image, event.currentTarget)}
                >
                  <Pencil size={20} aria-hidden="true" />
                </button>
              )}
              {(image || preparing) && (
                <button
                  type="button"
                  className="secondary profile-photo-action"
                  aria-label={ar ? 'إزالة الصورة' : 'Remove photo'}
                  title={ar ? 'إزالة الصورة' : 'Remove photo'}
                  disabled={busy}
                  onClick={() => {
                    photoRequest.current?.abort()
                    photoRequest.current = null
                    closeEditor()
                    setPreparing(false)
                    setImage(null)
                    setError('')
                    setSaved(false)
                  }}
                >
                  <Trash2 size={20} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        )}
        <label>
          {t('Name')}
          <input
            placeholder={ar ? 'أدخل اسمك' : 'Enter your name'}
            disabled={busy}
            required
            maxLength={120}
            autoComplete="name"
            dir="auto"
            value={name}
            onChange={(event) => {
              setName({
                value: event.target.value,
                previousName: nameDraft?.previousName ?? profile.name,
              })
              setSaved(false)
            }}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        {profile.reviewName && profile.openChanges && (
          <div role="alert">
            <p>{ar ? 'تعذّر مزامنة اسم الملف الشخصي.' : 'The profile name could not be synced.'}</p>
            <button type="button" className="secondary min-h-11" onClick={profile.openChanges}>
              {ar ? 'مراجعة التغييرات' : 'Review changes'}
            </button>
          </div>
        )}
        {saved && !profile.reviewName && (
          <p role="status">
            {profile.pendingName
              ? ar
                ? 'تم حفظ الملف الشخصي على هذا الجهاز بانتظار المزامنة.'
                : 'Profile saved on this device. Waiting to sync.'
              : ar
                ? 'تم حفظ الملف الشخصي.'
                : 'Profile saved.'}
          </p>
        )}
        <button
          type="submit"
          className="primary"
          disabled={busy || preparing || !!editorPhoto || !name.trim()}
        >
          {busy || preparing ? t('Please wait…') : t('Save changes')}
        </button>
      </form>
      {studentUserId && (
        <StudentAchievements key={studentUserId} userId={studentUserId} offline={offline} />
      )}
      {profile.invitation && profile.updateInvitation && (
        <InvitationProfileForm invitation={profile.invitation} update={profile.updateInvitation} />
      )}
    </div>
  )
  const back = {
    label: guardian
      ? ar
        ? 'العودة إلى أبنائي'
        : 'Back to my children'
      : role === 'student'
        ? ar
          ? 'العودة إلى حضوري'
          : 'Back to my attendance'
        : ar
          ? 'العودة إلى مساحة العمل'
          : 'Back to workspace',
    onClick: () => returnToParent({ view: 'notebook' }),
  }
  return (
    <div className="workspace">
      <WorkspaceNavigation
        administrator={role === 'administrator'}
        guardian={guardian}
        student={role === 'student'}
        profile={profile}
        offline={offline}
        leave={signOut}
        back={back}
      />
      <main id="main-content" tabIndex={-1} className="workspace-main">
        <WorkspacePageHeader
          title={ar ? 'إعدادات الملف الشخصي' : 'Profile settings'}
          parent={<WorkspaceBackButton label={back.label} onClick={back.onClick} />}
        />
        {form}
        <ProfilePhotoEditor
          photo={editorPhoto}
          ar={ar}
          title={editLabel}
          finalFocus={photoTrigger}
          onCancel={closeEditor}
          onApply={(crop) => {
            setImage(crop)
            setSaved(false)
            closeEditor()
          }}
        />
      </main>
    </div>
  )
}
