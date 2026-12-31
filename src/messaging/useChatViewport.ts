import { chatViewport } from '@nasooholabi/sanad-core/messaging'
import { type RefObject, useLayoutEffect } from 'react'

// Keep chat controls inside the visible area when a phone keyboard overlays the page.
export function useChatViewport(container: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const element = container.current
    if (!element) return
    const viewport = window.visualViewport
    const viewportChanged = () => {
      if (!viewport) return
      const keyboard = chatViewport(window.innerHeight, viewport)
      element.toggleAttribute('data-keyboard', !!keyboard)
      if (keyboard) {
        element.style.setProperty('--chat-keyboard-height', keyboard.height)
        element.style.setProperty('--chat-keyboard-top', keyboard.top)
      } else {
        element.style.removeProperty('--chat-keyboard-height')
        element.style.removeProperty('--chat-keyboard-top')
      }
    }
    viewport?.addEventListener('resize', viewportChanged)
    viewport?.addEventListener('scroll', viewportChanged)
    viewportChanged()
    return () => {
      viewport?.removeEventListener('resize', viewportChanged)
      viewport?.removeEventListener('scroll', viewportChanged)
    }
  }, [container])
}
