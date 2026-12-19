import { Maximize2, X } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { Language } from './useLanguage'

const widgetLabels = {
  en: {
    title: 'Interactive assistant view',
    expand: 'Expand view',
    close: 'Close expanded view',
  },
  ar: {
    title: 'عرض تفاعلي من المساعد',
    expand: 'توسيع العرض',
    close: 'إغلاق العرض الموسّع',
  },
}

const widgetSrc = '/api/assistant/widget'

function readThemeVariables(source: Element): Record<string, string> {
  const styles = getComputedStyle(source)
  const pick = (names: string[], fallback: string) => {
    for (const name of names) {
      const value = styles.getPropertyValue(name).trim()
      if (value) return value
    }
    return fallback
  }
  const dark = document.documentElement.dataset.theme === 'dark'
  return {
    '--bg': pick(['--assistant-bg', '--bg', '--surface-bg'], dark ? '#181a14' : '#f6f4ee'),
    '--surface': pick(
      ['--assistant-surface', '--panel-bg', '--surface'],
      dark ? '#22261c' : '#ffffff',
    ),
    '--surface-2': pick(['--assistant-chip-bg', '--surface-muted'], dark ? '#2c3124' : '#efece3'),
    '--text': pick(['--assistant-text', '--ink', '--text'], dark ? '#eef0e6' : '#1f2318'),
    '--muted': pick(['--assistant-muted', '--muted'], dark ? '#b2b8a3' : '#5a604d'),
    '--accent': pick(['--assistant-accent', '--accent'], dark ? '#c2cc9b' : '#4c5332'),
    '--border': pick(
      ['--assistant-border', '--border'],
      dark ? 'rgba(238, 240, 230, 0.16)' : 'rgba(57, 61, 40, 0.16)',
    ),
    '--present': pick(['--dark-present'], dark ? '#6cd49c' : '#246847'),
    '--absent': pick(['--assistant-error'], dark ? '#f28b82' : '#b43c32'),
    '--excused': pick(['--dark-excused'], dark ? '#e9b95a' : '#8a5c10'),
  }
}

function SandboxedWidgetFrame({
  html,
  language,
  title,
  minHeight,
  maxHeight,
}: {
  html: string
  language: Language
  title: string
  minHeight: number
  maxHeight: number
}) {
  const widgetId = useId()
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(minHeight)

  const pushRender = useCallback(() => {
    const iframe = iframeRef.current
    const target = iframe?.contentWindow
    if (!iframe || !target) return
    const themeSource = iframe.closest('.site-assistant-dialog') ?? document.documentElement
    target.postMessage(
      {
        type: 'ashbal-widget-render',
        id: widgetId,
        html,
        dir: language === 'ar' ? 'rtl' : 'ltr',
        lang: language,
        theme: readThemeVariables(themeSource),
      },
      '*',
    )
  }, [html, language, widgetId])

  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>) => {
      if (event.source !== iframeRef.current?.contentWindow) return
      const payload = event.data as { type?: unknown; id?: unknown; height?: unknown } | null
      if (!payload || typeof payload !== 'object') return
      if (payload.type === 'ashbal-widget-ready') {
        pushRender()
      } else if (
        payload.type === 'ashbal-widget-height' &&
        payload.id === widgetId &&
        typeof payload.height === 'number' &&
        Number.isFinite(payload.height)
      ) {
        const clamped = Math.min(Math.max(Math.ceil(payload.height) + 4, minHeight), maxHeight)
        setHeight(clamped)
      }
    }
    window.addEventListener('message', onMessage)
    pushRender()
    return () => window.removeEventListener('message', onMessage)
  }, [maxHeight, minHeight, pushRender, widgetId])

  useEffect(() => {
    const observer = new MutationObserver(() => pushRender())
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'dir', 'lang'],
    })
    return () => observer.disconnect()
  }, [pushRender])

  return (
    <iframe
      ref={iframeRef}
      src={widgetSrc}
      sandbox="allow-scripts"
      className="assistant-html-frame"
      title={title}
      height={height}
      onLoad={pushRender}
    />
  )
}

export function AssistantHtmlWidget({ html, language }: { html: string; language: Language }) {
  const labels = widgetLabels[language]
  const [expanded, setExpanded] = useState(false)
  const modalRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = modalRef.current
    if (!dialog) return
    if (expanded && !dialog.open) dialog.showModal()
    else if (!expanded && dialog.open) dialog.close()
  }, [expanded])

  return (
    <div className="assistant-html-widget">
      <div className="assistant-html-toolbar">
        <button
          type="button"
          className="assistant-html-expand"
          aria-label={labels.expand}
          title={labels.expand}
          onClick={() => setExpanded(true)}
        >
          <Maximize2 size={16} aria-hidden="true" />
        </button>
      </div>
      <SandboxedWidgetFrame
        html={html}
        language={language}
        title={labels.title}
        minHeight={72}
        maxHeight={1600}
      />
      {expanded && (
        <dialog
          ref={modalRef}
          className="assistant-html-modal"
          aria-label={labels.title}
          onClose={() => setExpanded(false)}
          onCancel={(event) => {
            event.preventDefault()
            setExpanded(false)
          }}
        >
          <header className="assistant-html-modal-header">
            <h3>{labels.title}</h3>
            <button
              type="button"
              className="site-assistant-icon"
              aria-label={labels.close}
              title={labels.close}
              onClick={() => setExpanded(false)}
            >
              <X size={20} aria-hidden="true" />
            </button>
          </header>
          <div className="assistant-html-modal-body">
            <SandboxedWidgetFrame
              html={html}
              language={language}
              title={labels.title}
              minHeight={240}
              maxHeight={3200}
            />
          </div>
        </dialog>
      )}
    </div>
  )
}
