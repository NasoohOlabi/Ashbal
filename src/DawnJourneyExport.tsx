import { Dialog } from '@base-ui/react/dialog'
import { Download, X } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { accountFetch } from './accountRequest'
import {
  createDawnVideo,
  dawnVideoMaxDates,
  dawnVideoSchema,
  supportsDawnVideo,
} from './dawnJourneyVideo'
import type { Language } from './useLanguage'

const defaultDates = 5
const copy = {
  en: {
    title: 'Download attendance video',
    dates: 'Number of attendance dates',
    description: 'Choose how many of the latest attended dates to include, from 1 to 30.',
    invalid: 'Enter a whole number from 1 to 30.',
    create: 'Create video',
    download: 'Download video',
    cancel: 'Cancel',
    close: 'Close',
    loading: 'Loading attendance…',
    recording: 'Creating video… Keep this tab visible to finish.',
    cancelled: 'Video creation cancelled.',
    empty: 'No attendance dates are available.',
    unsupported: 'This browser cannot create attendance videos.',
    loadError: 'Could not load attendance. Try again.',
    recordError: 'Could not create the video. Try again.',
    ready: (count: number) =>
      `Video ready with ${count} attendance ${count === 1 ? 'date' : 'dates'}.`,
  },
  ar: {
    title: 'تنزيل فيديو الحضور',
    dates: 'عدد تواريخ الحضور',
    description: 'اختر عدد تواريخ الحضور الأخيرة التي تريد تضمينها، من ١ إلى ٣٠.',
    invalid: 'أدخل عددًا صحيحًا من ١ إلى ٣٠.',
    create: 'إنشاء الفيديو',
    download: 'تنزيل الفيديو',
    cancel: 'إلغاء',
    close: 'إغلاق',
    loading: 'جارٍ تحميل الحضور…',
    recording: 'جارٍ إنشاء الفيديو… أبقِ علامة التبويب هذه مفتوحة أمامك حتى يكتمل.',
    cancelled: 'أُلغي إنشاء الفيديو.',
    empty: 'لا توجد تواريخ حضور متاحة.',
    unsupported: 'لا يمكن لهذا المتصفح إنشاء فيديو الحضور.',
    loadError: 'تعذّر تحميل الحضور. حاول مرة أخرى.',
    recordError: 'تعذّر إنشاء الفيديو. حاول مرة أخرى.',
    ready: (count: number) =>
      `الفيديو جاهز. عدد تواريخ الحضور: ${new Intl.NumberFormat('ar-SY-u-nu-arab').format(count)}.`,
  },
}

type State =
  | {
      kind:
        | 'idle'
        | 'invalid'
        | 'loading'
        | 'recording'
        | 'cancelled'
        | 'empty'
        | 'unsupported'
        | 'loadError'
        | 'recordError'
    }
  | { kind: 'ready'; url: string; filename: string; dates: number }

const actionClass =
  'inline-flex min-h-11 items-center justify-center rounded-lg border border-[#aac3a4] px-4 font-semibold hover:bg-[#e8efd422] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ffda8f] disabled:opacity-50'

export function DawnJourneyExport({ userId, language }: { userId: string; language: Language }) {
  const c = copy[language]
  const fieldId = useId()
  const request = useRef<AbortController | null>(null)
  const objectUrl = useRef<string | null>(null)
  const [count, setCount] = useState(String(defaultDates))
  const [state, setState] = useState<State>({ kind: 'idle' })
  const busy = state.kind === 'loading' || state.kind === 'recording'
  const clear = useCallback(() => {
    request.current?.abort()
    request.current = null
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current)
    objectUrl.current = null
  }, [])
  useEffect(() => clear, [clear])

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (request.current || state.kind === 'ready') return
    const digits = count.trim().replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) % 16))
    const days = Number(digits)
    if (!/^\d+$/.test(digits) || days < 1 || days > dawnVideoMaxDates) {
      setState({ kind: 'invalid' })
      return
    }
    if (!supportsDawnVideo()) {
      setState({ kind: 'unsupported' })
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    request.current = controller
    setState({ kind: 'loading' })
    let failure: 'loadError' | 'recordError' = 'loadError'
    try {
      const response = await accountFetch(
        `/api/admin/dawn-attendance-journey?exportDays=${days}`,
        userId,
        undefined,
        undefined,
        undefined,
        signal,
      )
      if (!response.ok) throw new Error('Dawn attendance video data unavailable')
      const data = dawnVideoSchema.parse(await response.json())
      signal.throwIfAborted()
      const first = data.dates[0]
      const last = data.dates.at(-1)
      if (!first || !last) {
        setState({ kind: 'empty' })
        return
      }
      if (data.dates.length > days) throw new Error('Unexpected Dawn attendance dates')
      failure = 'recordError'
      setState({ kind: 'recording' })
      const video = await createDawnVideo({ data, language, signal })
      signal.throwIfAborted()
      const extension = video.type.startsWith('video/mp4') ? 'mp4' : 'webm'
      const url = URL.createObjectURL(video)
      objectUrl.current = url
      const range = first === last ? first : `${first}_to_${last}`
      setState({
        kind: 'ready',
        url,
        filename: `dawn-attendance-${range}.${extension}`,
        dates: data.dates.length,
      })
    } catch {
      if (!signal.aborted) setState({ kind: failure })
    } finally {
      if (request.current === controller) request.current = null
    }
  }

  const message =
    state.kind === 'ready' ? c.ready(state.dates) : state.kind === 'idle' ? '' : c[state.kind]
  const error =
    state.kind === 'invalid' ||
    state.kind === 'unsupported' ||
    state.kind === 'loadError' ||
    state.kind === 'recordError'

  return (
    <Dialog.Root
      onOpenChange={(open) => {
        if (open) return
        clear()
        setCount(String(defaultDates))
        setState({ kind: 'idle' })
      }}
    >
      <Dialog.Trigger className="dawn-journey-play" aria-label={c.title} title={c.title}>
        <Download size={19} aria-hidden="true" />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Popup
          className="dawn-journey-details max-w-96"
          dir={language === 'ar' ? 'rtl' : 'ltr'}
        >
          <div className="dawn-journey-details-header">
            <Dialog.Title>{c.title}</Dialog.Title>
            <Dialog.Close className="dawn-journey-close" aria-label={c.close} title={c.close}>
              <X size={20} aria-hidden="true" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="mb-4 text-sm">{c.description}</Dialog.Description>
          <form onSubmit={(event) => void create(event)}>
            <label htmlFor={fieldId} className="block text-sm font-semibold">
              {c.dates}
            </label>
            <input
              placeholder={String(defaultDates)}
              id={fieldId}
              className="mt-1 block min-h-11 w-full rounded-lg border border-[#aac3a4] bg-[#102720] px-3 text-inherit focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ffda8f]"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              aria-invalid={state.kind === 'invalid'}
              aria-describedby={state.kind === 'invalid' ? `${fieldId}-error` : undefined}
              readOnly={busy}
              value={count}
              onChange={(event) => {
                clear()
                setCount(event.target.value)
                setState({ kind: 'idle' })
              }}
            />
            <div className="mt-4 flex flex-wrap gap-2">
              {state.kind === 'ready' ? (
                <a className={actionClass} href={state.url} download={state.filename}>
                  {c.download}
                </a>
              ) : (
                <button className={actionClass} type="submit" disabled={busy}>
                  {c.create}
                </button>
              )}
              {busy && (
                <button
                  className={actionClass}
                  type="button"
                  onClick={() => {
                    clear()
                    setState({ kind: 'cancelled' })
                  }}
                >
                  {c.cancel}
                </button>
              )}
            </div>
            <div role="status" className="text-sm [&:not(:empty)]:mt-3">
              {error ? '' : message}
            </div>
            <div id={`${fieldId}-error`} role="alert" className="text-sm [&:not(:empty)]:mt-3">
              {error ? message : ''}
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
