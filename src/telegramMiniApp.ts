import { z } from 'zod'

const contactEventSchema = z.object({
  eventType: z.literal('phone_requested'),
  eventData: z.object({ status: z.enum(['sent', 'cancelled']) }),
})
const launchSchema = z.object({
  initData: z.string().min(1).max(8192),
  version: z.string().regex(/^\d+\.\d+(?:\.\d+)?$/),
})

const nativeProxySchema = z.object({
  postEvent: z.custom<(event: string, json: string) => void>(
    (value) => typeof value === 'function',
  ),
})
const externalProxySchema = z.object({
  notify: z.custom<(json: string) => void>((value) => typeof value === 'function'),
})

type BridgeEvent = 'web_app_ready' | 'web_app_request_phone'

function nativeTransport() {
  const proxy: unknown = Reflect.get(window, 'TelegramWebviewProxy')
  const native = nativeProxySchema.safeParse(proxy)
  if (native.success)
    return (eventType: BridgeEvent) => native.data.postEvent.call(proxy, eventType, '""')
  const external = externalProxySchema.safeParse(window.external)
  if (external.success)
    return (eventType: BridgeEvent) =>
      external.data.notify.call(window.external, JSON.stringify({ eventType, eventData: '' }))
  return null
}

function connectTelegram(post: (event: BridgeEvent) => void) {
  let onContact: ((shared: boolean) => void) | undefined
  const receiveEvent = (eventType: unknown, eventData: unknown) => {
    const event = contactEventSchema.safeParse({ eventType, eventData })
    if (!event.success) return
    const callback = onContact
    onContact = undefined
    callback?.(event.data.eventData.status === 'sent')
  }
  // Telegram clients use these callback entry points across native platforms.
  Object.assign(window, {
    Telegram: { WebView: { receiveEvent } },
    TelegramGameProxy: { receiveEvent },
    TelegramGameProxy_receiveEvent: receiveEvent,
  })
  return {
    ready: () => post('web_app_ready'),
    requestContact(signal: AbortSignal) {
      return new Promise<boolean>((resolve, reject) => {
        signal.throwIfAborted()
        if (onContact) {
          reject(new Error('Waiting for a previous Telegram prompt'))
          return
        }
        const abort = () => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
        onContact = (shared) => {
          signal.removeEventListener('abort', abort)
          resolve(shared)
        }
        try {
          post('web_app_request_phone')
        } catch (error) {
          onContact = undefined
          signal.removeEventListener('abort', abort)
          reject(error)
        }
      })
    },
  }
}

export type TelegramLaunch = { initData: string; bridge: ReturnType<typeof connectTelegram> }
let launch: TelegramLaunch | 'unavailable' | undefined

// Keep Telegram's signed launch payload in memory. The hosted SDK caches it and
// requests a second copy of the contact. This flow only needs the prompt status.
export function captureTelegramLaunch(hash: string) {
  const fragment = hash.slice(1).split('?').at(-1)
  const query = new URLSearchParams(fragment)
  const isLaunch = query.has('tgWebAppData') || query.has('tgWebAppPlatform')
  const native = nativeTransport()
  if (!isLaunch && !native) return false

  launch = 'unavailable'
  const parsed = launchSchema.safeParse({
    initData: query.get('tgWebAppData'),
    version: query.get('tgWebAppVersion'),
  })
  if (!parsed.success || !native) return isLaunch
  const [major = 0, minor = 0] = parsed.data.version.split('.').map(Number)
  try {
    const bridge = connectTelegram(native)
    bridge.ready()
    if (major > 6 || (major === 6 && minor >= 9))
      launch = { initData: parsed.data.initData, bridge }
  } catch {
    /* A client with a broken bridge can still sign in with a password. */
  }
  return isLaunch
}

export function telegramLaunch() {
  return launch
}
