import { Dialog } from '@base-ui/react/dialog'
import { ArrowLeft, ArrowRight, Check, Compass, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useLanguage } from '../useLanguage'
import { tours, type TourRole } from './catalog'
import './walkthrough.css'

function availableSteps(role: TourRole) {
  return Object.entries(tours[role]).flatMap(([id, copy]) => {
    const target = document.querySelector<HTMLElement>(`nav [data-tour="${id}"]`)
    if (!target?.getClientRects().length || target.matches(':disabled, [aria-disabled="true"]'))
      return []
    return [{ id, copy, target, title: target.ariaLabel || target.innerText }]
  })
}

// Keep the real control visible under the modal without enabling clicks on it.
function Spotlight({
  target,
  panel,
}: {
  target: HTMLElement
  panel: RefObject<HTMLDivElement | null>
}) {
  const ring = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = ring.current
    const nav = target.closest('nav')
    if (!element || !nav) return
    const place = () => {
      const bounds = nav.getBoundingClientRect()
      const bar = bounds.width > window.innerWidth / 2
      const railWidth = Math.min(bounds.left, window.innerWidth - bounds.right) + bounds.width
      panel.current?.style.setProperty('--tour-rail', bar ? '0px' : `${railWidth}px`)
      panel.current?.style.setProperty('--tour-bar', bar ? `${bounds.height}px` : '0px')
      const { left, top, width, height } = target.getBoundingClientRect()
      Object.assign(element.style, {
        left: `${left}px`,
        top: `${top}px`,
        width: `${width}px`,
        height: `${height}px`,
      })
    }
    target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    place()
    const observer = new ResizeObserver(place)
    observer.observe(target)
    observer.observe(nav)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [target, panel])
  return <div ref={ring} className="tour-spotlight" />
}

export function Walkthrough({ audience: role, userId }: { audience: TourRole; userId: string }) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const key = `ashbal:tour:${role}:${userId}`
  const [invited, setInvited] = useState(() => {
    try {
      return localStorage.getItem(key) !== 'seen'
    } catch {
      return false
    }
  })
  const [steps, setSteps] = useState<ReturnType<typeof availableSteps>>([])
  const [index, setIndex] = useState(0)
  const step = steps[index]
  const panel = useRef<HTMLDivElement>(null)
  // Course flags and homework can arrive while a tour is open.
  useLayoutEffect(() => {
    const nav = step?.target.closest('nav')
    if (!nav) return
    const observer = new MutationObserver(() => {
      const updated = availableSteps(role)
      setSteps(updated)
      setIndex(
        Math.max(
          0,
          updated.findIndex(({ id }) => id === step.id),
        ),
      )
    })
    observer.observe(nav, {
      subtree: true,
      childList: true,
      attributeFilter: ['disabled', 'hidden', 'aria-disabled'],
    })
    return () => observer.disconnect()
  }, [role, step])
  const last = index === steps.length - 1
  const label = ar ? 'جولة سريعة' : 'Quick tour'
  const skip = ar ? 'تخطّي الجولة' : 'Skip tour'
  const number = new Intl.NumberFormat(language)
  function dismiss() {
    setSteps([])
    setInvited(false)
    try {
      localStorage.setItem(key, 'seen')
    } catch {
      // The replay control still works when storage is blocked.
    }
  }
  return (
    <Dialog.Root
      open={!!step}
      onOpenChange={(open) => {
        if (!open) return dismiss()
        setIndex(0)
        setSteps(availableSteps(role))
      }}
    >
      <div className="tour-invite">
        <Dialog.Trigger aria-label={label} title={label}>
          <Compass size={20} aria-hidden="true" />
          {invited && label}
        </Dialog.Trigger>
        {invited && (
          <button type="button" aria-label={skip} title={skip} onClick={dismiss}>
            <X size={18} aria-hidden="true" />
          </button>
        )}
      </div>
      {step && (
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-[1002] overflow-hidden">
            <Spotlight target={step.target} panel={panel} />
          </Dialog.Backdrop>
          <Dialog.Popup ref={panel} className="panel tour-panel" dir={ar ? 'rtl' : 'ltr'}>
            <div aria-live="polite" aria-atomic="true">
              <div className="tour-progress">
                <Compass size={20} aria-hidden="true" />
                {label}
                <bdi className="ms-auto" dir="ltr">
                  {number.format(index + 1)} / {number.format(steps.length)}
                </bdi>
              </div>
              <progress
                className="workspace-progress w-full"
                aria-label={label}
                value={index + 1}
                max={steps.length}
              />
              <Dialog.Title className="mt-3 text-xl font-bold">{step.title}</Dialog.Title>
              <Dialog.Description className="mt-1">{step.copy[language]}</Dialog.Description>
            </div>
            <div className="mt-5 flex flex-wrap items-center gap-2">
              <Dialog.Close className="me-auto min-h-11 text-sm font-semibold underline">
                {skip}
              </Dialog.Close>
              {index > 0 && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={ar ? 'رجوع' : 'Back'}
                  title={ar ? 'رجوع' : 'Back'}
                  onClick={() => setIndex(index - 1)}
                >
                  <ArrowLeft className="icon-directional" size={20} aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                className="primary inline-flex min-h-11 items-center gap-2"
                onClick={() => (last ? dismiss() : setIndex(index + 1))}
              >
                {last ? (ar ? 'إنهاء' : 'Finish') : ar ? 'التالي' : 'Next'}
                {last ? (
                  <Check size={18} aria-hidden="true" />
                ) : (
                  <ArrowRight className="icon-directional" size={18} aria-hidden="true" />
                )}
              </button>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      )}
    </Dialog.Root>
  )
}
