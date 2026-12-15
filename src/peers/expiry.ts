import { noExpiry } from './identity'

// Browser timeouts use signed 32-bit delays. Very distant grant dates would
// otherwise fire immediately. Recheck the wall clock on every wake.
export function scheduleExpiry(deadline: number, expire: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  function arm() {
    const remaining = deadline - Date.now()
    timer = setTimeout(
      () => {
        if (Date.now() >= deadline) expire()
        else arm()
      },
      Math.min(2_147_483_647, Math.max(0, remaining)),
    )
  }
  if (deadline !== noExpiry) arm()
  return () => clearTimeout(timer)
}
